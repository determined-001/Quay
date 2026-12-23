// How a protected link maps onto the existing link status model without
// adding new entries to `LINK_STATUSES` or `TRANSITIONS` (status.ts).
//
// Rules:
//  - While a matched order is `held` or `accepted`, the link stays `active`.
//    Held money is never shown as paid or settled.
//  - Release (`confirmed` or `released`) of a matched order moves the link
//    `active -> paid` (done by the watcher/worker, issue 4.73 / #679), with
//    `paidAmount` equal to the order's `releasedAmount`.
//  - A full refund or a reclaim leaves the link as it was: `active` until it
//    expires or is paid by another order.
//  - A protected link is never `underpaid`.
//  - A prepared but unsubmitted pay transaction cannot land after the link
//    expires, because its `maxTime` never passes the link's expiry (#676).
//  - `LINK_STATUSES` and `TRANSITIONS` remain unchanged.

import { isValidAmount, toStroops } from "./money";
import type { PaymentLink } from "./payment-link";

export type ProtectedLinkProtectionState =
  | "awaiting_payment"
  | "held"
  | "accepted"
  | "released"
  | "part_refunded"
  | "refunded"
  | "reclaimed";

export type ProtectedLinkTone = "ok" | "wait" | "bad" | "idle";

export interface ProtectedLinkView {
  protection: ProtectedLinkProtectionState;
  label: string;
  tone: ProtectedLinkTone;
  /** Number of other matched orders still `held` or `accepted`. */
  duplicates: number;
}

/**
 * Minimal link fields read by `protectedLinkView` and `canCashOut`.
 */
export type ProtectedLinkInput = Pick<PaymentLink, "status" | "protection">;

/**
 * Minimal order fields read by `protectedLinkView`, `hasOpenProtectedOrder`,
 * and `canCashOut`. Compatible with `ProtectedOrder` (issue 1.15 / #649).
 */
export interface ProtectedOrderStatusInput {
  state: "held" | "accepted" | "refunded" | "reclaimed" | "released";
  refundedTotal: string;
  paidAt: number;
}

export function hasOpenProtectedOrder(orders: readonly Pick<ProtectedOrderStatusInput, "state">[]): boolean {
  return orders.some((o) => o.state === "held" || o.state === "accepted");
}

function hasPartialRefund(order: ProtectedOrderStatusInput): boolean {
  return isValidAmount(order.refundedTotal) && toStroops(order.refundedTotal) > 0n;
}

/**
 * Returns `true` for unprotected links. A protected link can cash out only once
 * released, which is the only way it becomes `paid`; `offramp_failed` follows
 * `paid`, so a failed cash-out can be retried.
 */
export function canCashOut(link: ProtectedLinkInput): boolean {
  if (!link.protection) return true;
  return link.status === "paid" || link.status === "offramp_failed";
}

function labelFor(
  protection: ProtectedLinkProtectionState,
  audience: "seller" | "buyer",
): { label: string; tone: ProtectedLinkTone } {
  if (audience === "seller") {
    switch (protection) {
      case "awaiting_payment":
        return { label: "Waiting for payment", tone: "idle" };
      case "held":
        return { label: "Held by the contract: accept it to get paid", tone: "wait" };
      case "accepted":
        return { label: "Accepted: paid out to you after the release date", tone: "wait" };
      case "released":
        return { label: "Paid out to you", tone: "ok" };
      case "part_refunded":
        return { label: "Partly refunded", tone: "wait" };
      case "refunded":
        return { label: "Refunded", tone: "bad" };
      case "reclaimed":
        return { label: "Buyer took the money back", tone: "bad" };
    }
  }

  switch (protection) {
    case "awaiting_payment":
      return { label: "Waiting for payment", tone: "idle" };
    case "held":
      return { label: "Held safely: waiting for the seller to accept", tone: "wait" };
    case "accepted":
      return { label: "Seller accepted", tone: "wait" };
    case "released":
      return { label: "Paid to the seller", tone: "ok" };
    case "part_refunded":
      return { label: "Partly refunded to you", tone: "wait" };
    case "refunded":
      return { label: "Refunded to you", tone: "bad" };
    case "reclaimed":
      return { label: "You took your money back", tone: "bad" };
  }
}

/**
 * Computes the buyer- or seller-facing badge/label for a protected link.
 * Returns `null` for unprotected links.
 */
export function protectedLinkView(
  link: ProtectedLinkInput,
  orders: readonly ProtectedOrderStatusInput[],
  audience: "seller" | "buyer",
): ProtectedLinkView | null {
  if (!link.protection) return null;

  if (orders.length === 0) {
    const { label, tone } = labelFor("awaiting_payment", audience);
    return { protection: "awaiting_payment", label, tone, duplicates: 0 };
  }

  // Use the most recent matched order by `paidAt`.
  const sorted = [...orders].sort((a, b) => b.paidAt - a.paidAt);
  const latest = sorted[0]!;
  const duplicates = sorted
    .slice(1)
    .filter((o) => o.state === "held" || o.state === "accepted").length;

  let protection: ProtectedLinkProtectionState;
  if (latest.state === "held" || latest.state === "accepted") {
    protection = hasPartialRefund(latest) ? "part_refunded" : latest.state;
  } else {
    protection = latest.state;
  }

  const { label, tone } = labelFor(protection, audience);
  return { protection, label, tone, duplicates };
}
