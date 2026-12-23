import type { SellerRecord, SellerRecordSource } from "@checkout/core";
import { rpc } from "@stellar/stellar-sdk";
import { fileURLToPath } from "node:url";
import { verifyProvenance } from "../src/event-provenance";

// pnpm --filter @checkout/stellar exec tsx scripts/verify-seller-record.ts <api-base> <seller>
// PROTECT_CONTRACT_ID and SOROBAN_RPC_URL come from the environment.

export async function verifySellerRecord(options: {
  apiBase: string;
  seller: string;
  contractId: string;
  server: Pick<rpc.Server, "getTransaction">;
  fetcher?: typeof fetch;
  log?: (line: string) => void;
}): Promise<number> {
  const { apiBase, seller, contractId, server, fetcher = fetch, log = console.log } = options;
  const url = `${apiBase.replace(/\/$/, "")}/sellers/${encodeURIComponent(seller)}/record`;
  const response = await fetcher(url);
  if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`);
  const record = (await response.json()) as SellerRecord;
  // Each count carries its own sources; one event can back more than one count.
  const sources = new Map<string, SellerRecordSource>();
  for (const key of ["paid", "accepted", "released", "refunded", "refundedInFull", "reclaimed"] as const) {
    for (const source of record[key]?.sources ?? []) {
      sources.set(source.eventId ?? source.orderId, source);
    }
  }

  let mismatches = 0;
  for (const source of sources.values()) {
    if (source.txHash === null) {
      log(`${source.orderId}  transaction not available (${source.reason})`);
      continue;
    }
    const result = await verifyProvenance(server, source, { contractId, seller });
    if (result === "mismatch") mismatches++;
    log(`${source.orderId}  ${source.txHash}  ${result}`);
  }
  return mismatches > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [apiBase, seller] = process.argv.slice(2);
  const contractId = process.env.PROTECT_CONTRACT_ID;
  if (!apiBase || !seller || !contractId) {
    console.error("usage: PROTECT_CONTRACT_ID=C... verify-seller-record.ts <api-base> <seller>");
    process.exit(2);
  }
  const server = new rpc.Server(
    process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org",
  );
  process.exit(await verifySellerRecord({ apiBase, seller, contractId, server }));
}
