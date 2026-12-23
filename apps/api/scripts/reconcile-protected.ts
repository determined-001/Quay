#!/usr/bin/env tsx
/**
 * Read-only: compares stored protected orders with the contract's state (4.83).
 *
 *   pnpm --filter @checkout/api reconcile:protected            open orders
 *   ... --all                                                 every order
 *   ... --json | --csv out.csv
 *
 * Exits 1 when any order has drifted, so a scheduled job can alert. Needs
 * PROTECT_CONTRACT_ID; uses the API's database and network settings. See
 * docs/RUNBOOK.md, "Protected order reconciliation".
 */
import { writeFileSync } from "node:fs";
import { createContractOrderReader } from "@checkout/soroban";
import { resolveSorobanRpcUrl, resolveStellarConfig } from "@checkout/stellar";
import { loadEnvFile, envValue, envValueOptional } from "./lib/env";
import { createDb } from "../src/db/client";
import { DrizzleProtectedOrderRepository } from "../src/repos/index";
import { generateProtectedReport } from "../src/services/protected-reconciliation";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const csv = args.includes("--csv") ? args[args.indexOf("--csv") + 1] : undefined;
  const envFile = loadEnvFile();

  const network = envValue(envFile, "STELLAR_NETWORK", "testnet") as "testnet" | "public";
  const contractId = envValue(envFile, "PROTECT_CONTRACT_ID");
  const stellar = resolveStellarConfig({ network, usdcIssuer: envValue(envFile, "USDC_ISSUER", "") });
  const { db, client } = createDb(
    envValue(envFile, "DATABASE_URL", "file:./local.db"),
    envValueOptional(envFile, "DATABASE_AUTH_TOKEN"),
  );
  const readOrder = createContractOrderReader({
    contractId,
    networkPassphrase: stellar.networkPassphrase,
    rpcUrl: resolveSorobanRpcUrl(network, envValueOptional(envFile, "SOROBAN_RPC_URL")),
  });

  const report = await generateProtectedReport(new DrizzleProtectedOrderRepository(db), readOrder, {
    all: args.includes("--all"),
  });
  client.close();
  const lines = report.rows.map((r) => `${r.orderId},${r.status},${r.fields.join(" ")}`);
  if (csv) writeFileSync(csv, ["order_id,status,fields", ...lines].join("\n") + "\n");
  if (args.includes("--json")) console.log(JSON.stringify({ contractId, ...report }, null, 2));
  else console.log([`contract ${contractId}`, ...lines, `${report.rows.length} checked, ${report.drift} drifted`].join("\n"));
  process.exit(report.drift > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("[reconcile:protected]", err instanceof Error ? err.message : err);
  process.exit(2);
});
