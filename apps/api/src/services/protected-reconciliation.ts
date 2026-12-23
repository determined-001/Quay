// Compares the protected orders Quay has stored with the contract's own state (4.83).
// Read-only: it reports drift and a person decides what to do.
import type { ProtectedOrderRepository } from "@checkout/core";

export interface OrderSnapshot {
  orderId: string;
  state: string;
  buyer: string;
  seller: string;
  amount: string;
  remaining: string;
  acceptDeadline: number;
  releaseAt: number | null;
}

/** `get_order` as a simulation. `null`: no such order. "archived": the entry's TTL expired. */
export type ReadOrder = (orderId: string) => Promise<OrderSnapshot | "archived" | null>;

export type DriftStatus =
  | "matched"
  | "state_drift"
  | "amount_drift"
  | "party_drift"
  | "missing_on_chain"
  | "archived"
  | "unverified";

const DRIFT: ReadonlySet<DriftStatus> = new Set([
  "state_drift",
  "amount_drift",
  "party_drift",
  "missing_on_chain",
]);

export interface ReconciliationRow {
  orderId: string;
  status: DriftStatus;
  fields: string[];
}

export function compareOrder(stored: OrderSnapshot, chain: OrderSnapshot): ReconciliationRow {
  const names = [
    "buyer",
    "seller",
    "state",
    "amount",
    "remaining",
    "acceptDeadline",
    "releaseAt",
  ] as const;
  const fields: string[] = names.filter((name) => stored[name] !== chain[name]);
  // Most serious first: a different party, then state, then money or deadlines.
  const status: DriftStatus = fields.some((f) => f === "buyer" || f === "seller")
    ? "party_drift"
    : fields.includes("state")
      ? "state_drift"
      : fields.length > 0
        ? "amount_drift"
        : "matched";
  return { orderId: stored.orderId, status, fields };
}

export async function reconcileProtected(
  stored: readonly OrderSnapshot[],
  readOrder: ReadOrder,
): Promise<{ rows: ReconciliationRow[]; drift: number }> {
  const rows: ReconciliationRow[] = [];
  for (const order of stored) {
    let row: ReconciliationRow;
    try {
      const chain = await readOrder(order.orderId);
      if (chain === null) row = { orderId: order.orderId, status: "missing_on_chain", fields: [] };
      else if (chain === "archived") row = { orderId: order.orderId, status: "archived", fields: [] };
      else row = compareOrder(order, chain);
    } catch {
      row = { orderId: order.orderId, status: "unverified", fields: [] };
    }
    rows.push(row);
  }
  return { rows, drift: rows.filter((row) => DRIFT.has(row.status)).length };
}

/** The stored open orders (or, with `all`, every order) against the contract (4.83). */
export async function generateProtectedReport(
  orders: Pick<ProtectedOrderRepository, "listOpen" | "listAll">,
  readOrder: ReadOrder,
  { all = false, limit = 10_000 }: { all?: boolean; limit?: number } = {},
): Promise<{ rows: ReconciliationRow[]; drift: number }> {
  const stored = all ? await orders.listAll(limit) : (await orders.listOpen()).slice(0, limit);
  return reconcileProtected(stored, readOrder);
}
