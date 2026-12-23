import { fromStroops, toStroops } from "./money";
import { validateRefundAmount } from "./refund";

// Refunds of protected orders, tied into the existing refund model (1.20).
//
// Reservation rule for the API (4.78): call `claim(refund, order.amount)` over ALL refund rows
// of the order, confirmed and pending. That only works if every `refunded` event, including
// external ones, gets a confirmed row. The watcher (4.73) must write one for external refunds.

/** The order fields these rules read. */
export interface RefundableOrder {
  state: "held" | "accepted" | "refunded" | "reclaimed" | "released";
  remaining: string;
  refundedTotal: string;
}

export interface PendingRefund {
  amount: string;
  status: string;
  unsignedTxHash: string | null;
}

const isPending = (refund: PendingRefund) =>
  refund.status === "prepared" || refund.status === "submitted";

/**
 * Which refund flow applies. While the contract holds the money a refund goes only through the
 * contract: a classic refund would pay the buyer from the seller's wallet while the order still
 * holds the buyer's money. After release the classic flow applies, capped at the released amount.
 */
export function protectedRefundRoute(order: RefundableOrder): "contract" | "classic" | "none" {
  if (order.state === "held" || order.state === "accepted") return "contract";
  return order.state === "released" ? "classic" : "none";
}

function pendingStroops(pending: readonly PendingRefund[]): bigint {
  return pending.filter(isPending).reduce((sum, r) => sum + toStroops(r.amount), 0n);
}

/** `pending` holds this order's refunds only. */
export function protectedRefundable(
  order: RefundableOrder,
  pending: readonly PendingRefund[],
): string {
  if (protectedRefundRoute(order) !== "contract") return "0";
  const left = toStroops(order.remaining) - pendingStroops(pending);
  return left > 0n ? fromStroops(left) : "0";
}

export function validateProtectedRefundAmount(
  requested: string,
  order: RefundableOrder,
  pending: readonly PendingRefund[],
) {
  return validateRefundAmount(requested, protectedRefundable(order, pending));
}

/**
 * Money the buyer reclaimed is deliberately not counted: it is not a refund the seller made, and
 * the seller's refund totals would overstate what they chose to give back.
 */
export function protectedRefundSummary(
  order: RefundableOrder,
  pending: readonly PendingRefund[],
) {
  return {
    refundedAmount: order.refundedTotal,
    pendingAmount: fromStroops(pendingStroops(pending)),
    fullyRefunded: order.state === "refunded",
  };
}

/**
 * The Quay-prepared refund a `refunded` event confirms, matched by hash (signing does not change
 * it). "external": the seller called the contract directly. The event still counts.
 */
export function matchRefundEvent<R extends PendingRefund>(
  pending: readonly R[],
  event: { txHash: string },
): R | "external" {
  return pending.find((r) => isPending(r) && r.unsignedTxHash === event.txHash) ?? "external";
}
