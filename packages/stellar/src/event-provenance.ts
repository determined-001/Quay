import { Address, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

// Where each number on a seller record came from. Captured once, at ingest:
// RPC forgets events after its retention window, so nothing re-fetches them.

export type SellerRecordSource = { orderId: string; eventId: string | null } & (
  | { txHash: string; ledger: number; closedAt: number }
  | { txHash: null; reason: "recovered_after_gap" }
);

/** The event fields provenance needs; a decoded `ProtectEvent` satisfies it. */
export interface ProvenanceEvent {
  orderId: string;
  id: string;
  txHash: string;
  ledger: number;
  closedAt: number;
}

export function provenanceOf(event: ProvenanceEvent): SellerRecordSource {
  const { orderId, id, txHash, ledger, closedAt } = event;
  return { orderId, eventId: id, txHash, ledger, closedAt };
}

/** For an order rebuilt with `get_order`: there is no event, and no hash is guessed. */
export function recoveredProvenance(orderId: string): SellerRecordSource {
  return { orderId, eventId: null, txHash: null, reason: "recovered_after_gap" };
}

/** Close time (epoch ms) for events from a source that has no `ledgerClosedAt`. */
export async function closeTimeOfLedger(
  server: Pick<rpc.Server, "getLedgers">,
  ledger: number,
): Promise<number> {
  const page = await server.getLedgers({ startLedger: ledger, pagination: { limit: 1 } });
  const found = page.ledgers[0];
  if (!found || found.sequence !== ledger) throw new Error(`Ledger ${ledger} is not available`);
  return Number(found.ledgerCloseTime) * 1000;
}

export type ProvenanceResult = "verified" | "mismatch" | "outside_retention";

export async function verifyProvenance(
  server: Pick<rpc.Server, "getTransaction">,
  source: { orderId: string; txHash: string; ledger: number; closedAt: number },
  expected: { contractId: string; seller?: string; name?: string },
): Promise<ProvenanceResult> {
  const tx = await server.getTransaction(source.txHash);
  if (tx.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
    // Only a transaction older than what the RPC keeps may be missing.
    return source.closedAt < Number(tx.oldestLedgerCloseTime) * 1000
      ? "outside_retention"
      : "mismatch";
  }
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS || tx.ledger !== source.ledger) {
    return "mismatch";
  }
  const found = tx.events.contractEventsXdr.flat().some((event) => matches(event, source, expected));
  return found ? "verified" : "mismatch";
}

function matches(
  event: xdr.ContractEvent,
  source: { orderId: string },
  expected: { contractId: string; seller?: string; name?: string },
): boolean {
  const id = event.contractId();
  if (!id) return false;
  if (Address.contract(id as unknown as Buffer).toString() !== expected.contractId) return false;
  const [name, seller, order] = event.body().v0().topics();
  if (!name || !seller || !order) return false;
  if (order.switch() !== xdr.ScValType.scvBytes()) return false;
  if (order.bytes().toString("hex") !== source.orderId) return false;
  if (expected.name && String(scValToNative(name)) !== expected.name) return false;
  return !expected.seller || Address.fromScVal(seller).toString() === expected.seller;
}
