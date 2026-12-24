#!/usr/bin/env tsx
/**
 * Protected payments on testnet, end to end, against a running API (issue 7.46 / #733).
 *
 *   pnpm demo:protected          set up a seller, a buyer with USDC and one open link
 *   pnpm demo:protected --run    also drive every outcome and check what the contract did:
 *                                  ignored   pay, wait out the accept window, reclaim
 *                                  accepted  pay, accept, confirm
 *                                  refunded  pay, accept, refund part, release the rest
 *
 * The API needs PROTECTED_PAYMENTS_ENABLED=true and PROTECT_CONTRACT_ID (deployments/testnet.json).
 * Every key is generated here, used once and holds test money only. This file is a client: it lives
 * outside the server trees that `scripts/check-no-server-signing.mjs` scans.
 */
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { loginAsSeller } from "./lib/sep10-login";

const API_URL = (process.env.QUAY_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
const WEB_URL = (process.env.QUAY_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");
const USDC = new Asset(
  "USDC",
  process.env.USDC_ISSUER_TESTNET ?? "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
);
const horizon = new Horizon.Server(process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org");
/** The shortest windows the testnet contract allows. */
const WINDOWS = { acceptSecs: 60, releaseSecs: 60 };

type State = "held" | "accepted" | "refunded" | "reclaimed" | "released";
interface Order {
  orderId: string;
  state: State;
  remaining: string;
  acceptDeadline: number;
  releaseAt: number | null;
}
interface Prepared {
  preparedId: string;
  xdr: string;
  networkPassphrase: string;
}

const log = (message: string) => console.log(`[demo:protected] ${message}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function call<T>(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function submitClassic(kp: Keypair, ...ops: ReturnType<typeof Operation.changeTrust>[]): Promise<void> {
  const builder = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), {
    fee: "10000",
    networkPassphrase: Networks.TESTNET,
  });
  for (const op of ops) builder.addOperation(op);
  const tx = builder.setTimeout(60).build();
  tx.sign(kp);
  await horizon.submitTransaction(tx);
}

async function newAccount(): Promise<Keypair> {
  const kp = Keypair.random();
  const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot answered ${res.status}`);
  await submitClassic(kp, Operation.changeTrust({ asset: USDC }));
  return kp;
}

/** Buys test USDC with Friendbot's XLM on the testnet exchange: there is no faucet a script can call. */
async function buyUsdc(kp: Keypair, amount: string): Promise<void> {
  await submitClassic(
    kp,
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: "2000",
      destination: kp.publicKey(),
      destAsset: USDC,
      destAmount: amount,
    }),
  );
}

async function usdcBalance(address: string): Promise<number> {
  const account = await horizon.loadAccount(address);
  const line = account.balances.find(
    (b) => "asset_issuer" in b && b.asset_code === "USDC" && b.asset_issuer === USDC.getIssuer(),
  );
  return Number(line?.balance ?? 0);
}

async function ordersOf(linkId: string): Promise<Order[]> {
  const { link } = await call<{ link: { protection: { orders: Order[] } | null } }>(`/links/${linkId}`);
  return link.protection?.orders ?? [];
}

async function waitFor(linkId: string, what: string, done: (order: Order) => boolean): Promise<Order> {
  for (const until = Date.now() + 120_000; Date.now() < until; await sleep(3000)) {
    const order = (await ordersOf(linkId))[0];
    if (order && done(order)) return order;
  }
  throw new Error(`Timed out waiting for the order to be ${what}`);
}

/** Waits past a contract deadline, with room for the ledger's clock to catch up. */
async function waitUntil(epochMs: number, what: string): Promise<void> {
  log(`  waiting for ${what}`);
  await sleep(Math.max(0, epochMs - Date.now()) + 12_000);
}

async function main(): Promise<void> {
  if ((process.env.STELLAR_NETWORK ?? "testnet") !== "testnet") throw new Error("This script is testnet only.");
  const config = await call<{ contractId: string }>("/protected/config").catch((err: Error) => {
    throw new Error(`The API at ${API_URL} is not serving protected payments (${err.message})`);
  });
  log(`contract ${config.contractId}`);

  const [seller, buyer] = [await newAccount(), await newAccount()];
  await buyUsdc(buyer, "20");
  const { token } = await loginAsSeller(API_URL, seller.secret());
  const asSeller = { authorization: `Bearer ${token}` };
  log(`seller ${seller.publicKey()}`);
  log(`buyer  ${buyer.publicKey()} holds ${await usdcBalance(buyer.publicKey())} USDC`);

  const createLink = async (title: string, amount: string) => {
    const { link } = await call<{ link: { id: string } }>(
      "/links",
      { title, amount, assetCode: "USDC", protection: WINDOWS },
      asSeller,
    );
    return link.id;
  };
  const act = async (linkId: string, action: string, signer: Keypair, body: object, headers = {}) => {
    const prepared = await call<Prepared>(`/links/${linkId}/protected/${action}`, body, headers);
    const tx = TransactionBuilder.fromXDR(prepared.xdr, prepared.networkPassphrase);
    tx.sign(signer);
    const { txHash } = await call<{ txHash: string }>(`/links/${linkId}/protected/submit`, {
      preparedId: prepared.preparedId,
      signedXdr: tx.toXDR(),
    });
    log(`  ${action.padEnd(8)} https://stellar.expert/explorer/testnet/tx/${txHash}`);
  };
  const pay = async (linkId: string) => {
    await act(linkId, "pay", buyer, { buyer: buyer.publicKey() });
    return waitFor(linkId, "held", (o) => o.state === "held");
  };
  const expectBalance = async (who: string, address: string, expected: number) => {
    const actual = await usdcBalance(address);
    if (Math.abs(actual - expected) > 1e-7) throw new Error(`${who} holds ${actual} USDC, expected ${expected}`);
    log(`  ${who} holds ${actual} USDC, as expected`);
  };

  const open = await createLink("Hand-dyed adire, two yards", "4.00");
  log(`open link  ${WEB_URL}/pay/${open}`);
  log(`record     ${WEB_URL}/s/${seller.publicKey()}`);
  if (!process.argv.includes("--run")) {
    log(`buyer key  ${buyer.secret()} (import into a testnet wallet to pay the link)`);
    return;
  }

  log("ignored: the seller never accepts");
  const ignored = await createLink("Leather sandals, size 42", "5.00");
  const held = await pay(ignored);
  await expectBalance("buyer", buyer.publicKey(), 15);
  await waitUntil(held.acceptDeadline, "the accept window to close");
  await act(ignored, "reclaim", buyer, { orderId: held.orderId, source: buyer.publicKey() });
  await waitFor(ignored, "reclaimed", (o) => o.state === "reclaimed");
  await expectBalance("buyer", buyer.publicKey(), 20);
  await expectBalance("seller", seller.publicKey(), 0);

  log("accepted: the seller accepts and the buyer confirms");
  const accepted = await createLink("Aso oke headwrap", "6.00");
  const first = await pay(accepted);
  await act(accepted, "accept", seller, { orderId: first.orderId }, asSeller);
  await waitFor(accepted, "accepted", (o) => o.state === "accepted");
  await act(accepted, "confirm", buyer, { orderId: first.orderId, buyer: buyer.publicKey() });
  await waitFor(accepted, "released", (o) => o.state === "released");
  await expectBalance("seller", seller.publicKey(), 6);

  log("refunded: part goes back, the rest is released on time");
  const refunded = await createLink("Beaded necklace, set of three", "3.00");
  const second = await pay(refunded);
  await act(refunded, "accept", seller, { orderId: second.orderId }, asSeller);
  const running = await waitFor(refunded, "accepted", (o) => o.state === "accepted");
  await act(refunded, "refund", seller, { orderId: second.orderId, amount: "1.00" }, asSeller);
  await waitFor(refunded, "part refunded", (o) => Number(o.remaining) === 2);
  await waitUntil(running.releaseAt!, "the release time");
  await act(refunded, "release", seller, { orderId: second.orderId }, asSeller);
  await waitFor(refunded, "released", (o) => o.state === "released");
  await expectBalance("seller", seller.publicKey(), 8);
  await expectBalance("buyer", buyer.publicKey(), 12);

  const record = await call<{ counts: Record<string, number> }>(`/sellers/${seller.publicKey()}/record`);
  log(`seller record ${JSON.stringify(record.counts)}`);
  log("all three outcomes checked");
}

main().catch((err) => {
  console.error("[demo:protected]", err instanceof Error ? err.message : err);
  process.exit(1);
});
