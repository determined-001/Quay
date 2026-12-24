#!/usr/bin/env tsx
/**
 * One-command testnet demo for protected payments (issue 7.46 / #733).
 *
 * Lives under `apps/api/scripts/` so it can resolve `@stellar/stellar-sdk` and
 * stays outside the server trees scanned by `scripts/check-no-server-signing.mjs`.
 *
 *   pnpm demo:protected [--fresh] [--pay]
 *
 * Drafted ahead of 9.23 (`deployments/testnet.json` deploy script), 4.74
 * (`POST /links` protected flag), 4.76–4.78 (prepare pay/accept, submit relay),
 * and 4.86 (`/health` protected payments payload).
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  Horizon,
} from "@stellar/stellar-sdk";
import { loginAsSeller } from "./lib/sep10-login.js";

const TESTNET_USDC_ISSUER =
  process.env.USDC_ISSUER_TESTNET ??
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const API_URL = (process.env.QUAY_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
const WEB_URL = (process.env.QUAY_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");
const HORIZON_URL = process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const DEPLOYMENT_FILE = resolve(process.cwd(), "deployments/testnet.json");

const args = new Set(process.argv.slice(2));
const FRESH = args.has("--fresh");
const PAY = args.has("--pay");

// 1. Refuse to run unless STELLAR_NETWORK is testnet or unset.
const network = (process.env.STELLAR_NETWORK ?? "testnet").toLowerCase();
if (network !== "testnet") {
  console.error(
    `[demo:protected] Refusing to run with STELLAR_NETWORK="${network}". This script is testnet-only.`,
  );
  process.exit(1);
}

// 2. Check Stellar CLI availability.
function checkStellarCli(): void {
  try {
    const out = execFileSync("stellar", ["--version"], { encoding: "utf8" }).trim();
    console.log(`[demo:protected] ${out.split("\n")[0]}`);
  } catch {
    console.error(
      "[demo:protected] Stellar CLI not found. Install it from: https://developers.stellar.org/docs/tools/cli/install-cli",
    );
    process.exit(1);
  }
}

async function fundWithFriendbot(pubKey: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(pubKey)}`);
  if (!res.ok) {
    throw new Error(`Friendbot failed for ${pubKey}: HTTP ${res.status}`);
  }
}

async function addUsdcTrustline(kp: Keypair, server: Horizon.Server): Promise<void> {
  const account = await server.loadAccount(kp.publicKey());
  const usdc = new Asset("USDC", TESTNET_USDC_ISSUER);
  const tx = new TransactionBuilder(account, {
    fee: "1000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  await server.submitTransaction(tx);
}

async function waitForUsdcBalance(server: Horizon.Server, pubKey: string): Promise<void> {
  const deadline = Date.now() + 5 * 60_000;
  console.log(`[demo:protected] Fund buyer ${pubKey} at https://faucet.circle.com (Stellar testnet USDC).`);
  console.log("[demo:protected] Polling for USDC balance for up to 5 minutes...");
  while (Date.now() < deadline) {
    const acct = await server.loadAccount(pubKey);
    const line = acct.balances.find(
      (b) => b.asset_type !== "native" && b.asset_code === "USDC" && b.asset_issuer === TESTNET_USDC_ISSUER,
    );
    if (line && Number(line.balance) > 0) {
      console.log(`[demo:protected] Buyer USDC balance detected: ${line.balance}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 5_000));
  }
  throw new Error("Timed out waiting for testnet USDC balance on buyer account.");
}

async function main(): Promise<void> {
  checkStellarCli();

  // 3. Load contract ID from deployments/testnet.json (9.23), deploying if needed.
  if (FRESH || !existsSync(DEPLOYMENT_FILE)) {
    const deployScript = resolve(process.cwd(), "scripts/deploy-protect.mjs");
    if (!existsSync(deployScript)) {
      console.error(
        "[demo:protected] deployments/testnet.json is missing and scripts/deploy-protect.mjs was not found.",
      );
      process.exit(1);
    }
    console.log("[demo:protected] Deploying protect contract to testnet...");
    execFileSync(process.execPath, [deployScript], { stdio: "inherit" });
  }
  const deployment = JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8")) as { contractId?: string };
  const contractId = deployment.contractId;
  if (!contractId) {
    throw new Error("deployments/testnet.json does not contain a contractId.");
  }

  // 4. Verify API /health reports protected payments enabled with the same contract ID.
  const healthRes = await fetch(`${API_URL}/health`);
  const health = (await healthRes.json()) as {
    protectedPayments?: { enabled?: boolean; contractId?: string };
  };
  if (!health.protectedPayments?.enabled || health.protectedPayments.contractId !== contractId) {
    console.error("[demo:protected] API is not configured for this contract. Restart with:");
    console.error("  PROTECTED_PAYMENTS_ENABLED=true");
    console.error("  SOROBAN_RPC_URL=https://soroban-testnet.stellar.org");
    console.error(`  PROTECT_CONTRACT_ID=${contractId}`);
    process.exit(1);
  }

  // 5. Generate & fund throwaway seller and buyer accounts.
  const server = new Horizon.Server(HORIZON_URL);
  const seller = Keypair.random();
  const buyer = Keypair.random();
  await fundWithFriendbot(seller.publicKey());
  await fundWithFriendbot(buyer.publicKey());
  await addUsdcTrustline(seller, server);
  await addUsdcTrustline(buyer, server);

  // 6. Fund buyer with testnet USDC.
  if (process.env.DEMO_USDC_FUNDER_SECRET) {
    const funder = Keypair.fromSecret(process.env.DEMO_USDC_FUNDER_SECRET);
    const funderAcct = await server.loadAccount(funder.publicKey());
    const usdc = new Asset("USDC", TESTNET_USDC_ISSUER);
    const tx = new TransactionBuilder(funderAcct, {
      fee: "1000",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: buyer.publicKey(),
          asset: usdc,
          amount: "5.0000000",
        }),
      )
      .setTimeout(60)
      .build();
    tx.sign(funder);
    await server.submitTransaction(tx);
  } else {
    await waitForUsdcBalance(server, buyer.publicKey());
  }

  // 7. Log in as seller and create a protected link (60s accept / 60s release).
  const { token } = await loginAsSeller(API_URL, seller);
  const createRes = await fetch(`${API_URL}/links`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      title: "Protected Demo Order",
      amount: "1.00",
      asset: { code: "USDC", issuer: TESTNET_USDC_ISSUER },
      protection: { acceptSecs: 60, releaseSecs: 60 },
    }),
  });
  if (!createRes.ok) {
    throw new Error(`POST /links failed: HTTP ${createRes.status} ${await createRes.text()}`);
  }
  const { link } = (await createRes.json()) as { link: { id: string; reference: string } };

  console.log("\n=== Protected Payment Demo Ready ===");
  console.log(`Checkout URL : ${WEB_URL}/pay/${link.id}`);
  console.log(`Receipt URL  : ${WEB_URL}/r/${link.reference}`);
  console.log(`Dashboard URL: ${WEB_URL}/dashboard`);
  console.log(`Contract     : https://stellar.expert/explorer/testnet/contract/${contractId}`);
  console.log(`Buyer secret : ${buyer.secret()}  (import into a testnet wallet)`);

  if (PAY) {
    console.log("\n[demo:protected] --pay: preparing buyer payment...");
    const prepPayRes = await fetch(`${API_URL}/links/${link.id}/protected/pay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ buyer: buyer.publicKey() }),
    });
    if (!prepPayRes.ok) {
      throw new Error(`POST /links/${link.id}/protected/pay failed: HTTP ${prepPayRes.status} ${await prepPayRes.text()}`);
    }
    const prepPay = (await prepPayRes.json()) as {
      preparedId: string;
      xdr: string;
      networkPassphrase: string;
    };
    const payTx = TransactionBuilder.fromXDR(prepPay.xdr, prepPay.networkPassphrase);
    payTx.sign(buyer);
    const submitPayRes = await fetch(`${API_URL}/links/${link.id}/protected/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ preparedId: prepPay.preparedId, signedXdr: payTx.toXDR() }),
    });
    if (!submitPayRes.ok) {
      throw new Error(`POST /links/${link.id}/protected/submit (pay) failed: HTTP ${submitPayRes.status} ${await submitPayRes.text()}`);
    }
    console.log("[demo:protected] Buyer payment submitted. Waiting for held order...");

    let orderId: string | undefined;
    const pollUntil = Date.now() + 60_000;
    while (Date.now() < pollUntil) {
      const linkRes = await fetch(`${API_URL}/links/${link.id}`);
      if (linkRes.ok) {
        const body = (await linkRes.json()) as {
          link?: { protection?: { orders?: Array<{ orderId: string; state: string }> } | null };
        };
        const held = body.link?.protection?.orders?.find((o) => o.state === "held");
        if (held) {
          orderId = held.orderId;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 2_000));
    }
    if (!orderId) {
      throw new Error("Timed out waiting for protected order to appear in held state.");
    }

    console.log(`[demo:protected] Order ${orderId} is held. Preparing seller accept...`);
    const prepAcceptRes = await fetch(`${API_URL}/links/${link.id}/protected/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "idempotency-key": `demo-accept-${orderId}`,
      },
      body: JSON.stringify({ orderId }),
    });
    if (!prepAcceptRes.ok) {
      throw new Error(`POST /links/${link.id}/protected/accept failed: HTTP ${prepAcceptRes.status} ${await prepAcceptRes.text()}`);
    }
    const prepAccept = (await prepAcceptRes.json()) as {
      preparedId: string;
      xdr: string;
      networkPassphrase: string;
    };
    const acceptTx = TransactionBuilder.fromXDR(prepAccept.xdr, prepAccept.networkPassphrase);
    acceptTx.sign(seller);
    const submitAcceptRes = await fetch(`${API_URL}/links/${link.id}/protected/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ preparedId: prepAccept.preparedId, signedXdr: acceptTx.toXDR() }),
    });
    if (!submitAcceptRes.ok) {
      throw new Error(`POST /links/${link.id}/protected/submit (accept) failed: HTTP ${submitAcceptRes.status} ${await submitAcceptRes.text()}`);
    }
    console.log(`[demo:protected] Seller accept submitted for order ${orderId}.`);
  }
}

main().catch((err) => {
  console.error("[demo:protected]", err instanceof Error ? err.message : err);
  process.exit(1);
});
