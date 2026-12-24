/** Throwaway testnet accounts for the demo script and the browser tests. Never for real money. */
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

const USDC = new Asset(
  "USDC",
  process.env.USDC_ISSUER_TESTNET ?? "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
);
const horizon = new Horizon.Server(process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org");

async function submit(kp: Keypair, op: ReturnType<typeof Operation.changeTrust>): Promise<void> {
  const tx = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), {
    fee: "10000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
  tx.sign(kp);
  await horizon.submitTransaction(tx);
}

/** An account funded with test XLM that can hold USDC. */
export async function newAccount(): Promise<Keypair> {
  const kp = Keypair.random();
  const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot answered ${res.status}`);
  await submit(kp, Operation.changeTrust({ asset: USDC }));
  return kp;
}

/** Buys test USDC with Friendbot's XLM on the testnet exchange: there is no faucet a script can call. */
export async function buyUsdc(kp: Keypair, amount: string): Promise<void> {
  await submit(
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

export async function usdcBalance(address: string): Promise<number> {
  const account = await horizon.loadAccount(address);
  const line = account.balances.find(
    (b) => "asset_issuer" in b && b.asset_code === "USDC" && b.asset_issuer === USDC.getIssuer(),
  );
  return Number(line?.balance ?? 0);
}
