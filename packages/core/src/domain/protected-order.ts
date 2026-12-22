import { toStroops } from "./money";
import type { AssetRef } from "./payment-link";

// Held, accepted and terminal states mirror the Soroban contract. This is
// separate from link status because a protected order is contract-owned money,
// while a link can remain usable for later payments.
export const PROTECTED_ORDER_STATES = [
  "held",
  "accepted",
  "refunded",
  "reclaimed",
  "released",
] as const;

export type ProtectedOrderState = (typeof PROTECTED_ORDER_STATES)[number];

export const PROTECTED_ORDER_TRANSITIONS: Record<
  ProtectedOrderState,
  readonly ProtectedOrderState[]
> = {
  held: ["held", "accepted", "refunded", "reclaimed"],
  accepted: ["accepted", "refunded", "released"],
  refunded: [],
  reclaimed: [],
  released: [],
};

export function canTransitionProtected(from: ProtectedOrderState, to: ProtectedOrderState): boolean {
  return PROTECTED_ORDER_TRANSITIONS[from].includes(to);
}

export function assertProtectedTransition(from: ProtectedOrderState, to: ProtectedOrderState): void {
  if (!canTransitionProtected(from, to)) {
    throw new Error(`Illegal protected order transition: ${from} -> ${to}`);
  }
}

export function isProtectedTerminal(status: ProtectedOrderState): boolean {
  return PROTECTED_ORDER_TRANSITIONS[status].length === 0;
}

export interface ProtectedOrder {
  orderId: string;
  contractId: string;
  linkId: string | null;
  seller: string;
  buyer: string;
  asset: AssetRef;
  amount: string;
  remaining: string;
  refundedTotal: string;
  releasedAmount: string;
  reclaimedAmount: string;
  state: ProtectedOrderState;
  /** Unix seconds read from the ledger. */
  paidAt: number;
  /** Unix seconds. */
  acceptDeadline: number;
  releaseSecs: number | null;
  /** Unix seconds. */
  acceptedAt: number | null;
  /** Unix seconds. */
  releaseAt: number | null;
  /** Unix seconds. */
  closedAt: number | null;
  lastEventId: string | null;
  /** Epoch milliseconds. */
  createdAt: number;
  /** Epoch milliseconds. */
  updatedAt: number;
}

export function protectedOrderViolations(order: ProtectedOrder): string[] {
  const violations: string[] = [];
  let amount: bigint;
  let remaining: bigint;
  let refunded: bigint;
  let released: bigint;
  let reclaimed: bigint;
  try {
    amount = toStroops(order.amount);
    remaining = toStroops(order.remaining);
    refunded = toStroops(order.refundedTotal);
    released = toStroops(order.releasedAmount);
    reclaimed = toStroops(order.reclaimedAmount);
  } catch {
    return ["invalid_amount"];
  }

  if (remaining + refunded + released + reclaimed !== amount) {
    violations.push("amount_conservation");
  }

  const terminal = isProtectedTerminal(order.state);
  if (terminal !== (remaining === 0n)) {
    violations.push("terminal_remaining");
  }

  if (order.state === "refunded" && refunded !== amount) {
    violations.push("refunded_total");
  }
  if (order.state === "released" && (released <= 0n || reclaimed !== 0n)) {
    violations.push("released_amount");
  }
  if (order.state === "reclaimed" &&
      (order.acceptedAt !== null || released !== 0n)) {
    violations.push("reclaimed_amount");
  }
  if ((order.state === "accepted" || order.state === "released") &&
      (order.acceptedAt === null || order.releaseAt === null)) {
    violations.push("accepted_release_times");
  }
  if (order.releaseSecs !== null &&
      order.acceptedAt !== null &&
      order.releaseAt !== null &&
      order.releaseAt !== order.acceptedAt + order.releaseSecs) {
    violations.push("release_window");
  }
  return violations;
}
