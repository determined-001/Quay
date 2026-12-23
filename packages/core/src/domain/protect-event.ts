import { fromStroops, toStroops } from "./money";
import type { AssetRef } from "./payment-link";
import { protectedOrderViolations, type ProtectedOrder } from "./protected-order";

// Folds `quay-protect` events into orders (1.16). `remaining` is always SET from the event, so a
// replay cannot double-count, but it must still equal what the order and `amount` imply.

interface EventBase {
  id: string;
  contractId: string;
  ledger: number;
  /** Ledger close time, epoch ms. */
  closedAt: number;
  txHash: string;
  orderId: string;
  seller: string;
  buyer: string;
  /** Moved by this action. */
  amount: string;
  /** Held afterwards. */
  remaining: string;
}

export type ProtectEvent =
  | (EventBase & { kind: "paid"; acceptDeadline: number })
  | (EventBase & { kind: "accepted"; releaseAt: number })
  | (EventBase & { kind: "refunded" | "reclaimed" | "confirmed" | "released" });

export type ProtectRejection =
  | "unknown_order"
  | "duplicate_order"
  | "contract_mismatch"
  | "seller_mismatch"
  | "buyer_mismatch"
  | "illegal_transition"
  | "amount_mismatch"
  | "outside_window";

export type ApplyResult =
  | { kind: "applied"; order: ProtectedOrder }
  | { kind: "ignored"; reason: "replay" }
  | { kind: "rejected"; reason: ProtectRejection };

const reject = (reason: ProtectRejection): ApplyResult => ({ kind: "rejected", reason });

/**
 * Applies one contract event. The input order is never changed. `asset` is the
 * contract's configured token, which the events themselves do not carry.
 */
export function applyProtectEvent(
  order: Readonly<ProtectedOrder> | null,
  event: ProtectEvent,
  asset: AssetRef,
): ApplyResult {
  if (order?.lastEventId && event.id <= order.lastEventId) {
    return { kind: "ignored", reason: "replay" };
  }
  const amount = toStroops(event.amount);
  const remaining = toStroops(event.remaining);
  const at = Math.floor(event.closedAt / 1000);
  const applied = (next: ProtectedOrder): ApplyResult =>
    protectedOrderViolations(next).length
      ? reject("amount_mismatch")
      : { kind: "applied", order: next };

  if (event.kind === "paid") {
    if (order) return reject("duplicate_order");
    if (amount === 0n || remaining !== amount) return reject("amount_mismatch");
    return applied({
      orderId: event.orderId,
      contractId: event.contractId,
      linkId: null,
      seller: event.seller,
      buyer: event.buyer,
      asset,
      amount: event.amount,
      remaining: event.remaining,
      refundedTotal: "0",
      releasedAmount: "0",
      reclaimedAmount: "0",
      state: "held",
      paidAt: at,
      acceptDeadline: event.acceptDeadline,
      releaseSecs: null,
      acceptedAt: null,
      releaseAt: null,
      closedAt: null,
      lastEventId: event.id,
      createdAt: event.closedAt,
      updatedAt: event.closedAt,
    });
  }

  if (!order) return reject("unknown_order");
  if (order.contractId !== event.contractId) return reject("contract_mismatch");
  if (order.seller !== event.seller) return reject("seller_mismatch");
  if (order.buyer !== event.buyer) return reject("buyer_mismatch");

  const held = toStroops(order.remaining);
  const next = (patch: Partial<ProtectedOrder>): ApplyResult =>
    applied({
      ...order,
      ...patch,
      remaining: fromStroops(remaining),
      closedAt: remaining === 0n ? at : order.closedAt,
      lastEventId: event.id,
      updatedAt: event.closedAt,
    });

  switch (event.kind) {
    case "accepted":
      if (order.state !== "held") return reject("illegal_transition");
      if (at > order.acceptDeadline) return reject("outside_window");
      if (amount !== 0n || remaining !== held) return reject("amount_mismatch");
      return next({ state: "accepted", acceptedAt: at, releaseAt: event.releaseAt });
    case "refunded":
      if (order.state !== "held" && order.state !== "accepted") return reject("illegal_transition");
      if (amount === 0n || amount > held || remaining !== held - amount) {
        return reject("amount_mismatch");
      }
      return next({
        state: remaining === 0n ? "refunded" : order.state,
        refundedTotal: fromStroops(toStroops(order.refundedTotal) + amount),
      });
    case "reclaimed":
      if (order.state !== "held") return reject("illegal_transition");
      if (at <= order.acceptDeadline) return reject("outside_window");
      if (amount !== held || remaining !== 0n) return reject("amount_mismatch");
      return next({ state: "reclaimed", reclaimedAmount: event.amount });
    case "confirmed":
    case "released":
      if (order.state !== "accepted") return reject("illegal_transition");
      if (event.kind === "released" && (order.releaseAt === null || at < order.releaseAt)) {
        return reject("outside_window");
      }
      if (amount !== held || remaining !== 0n) return reject("amount_mismatch");
      return next({ state: "released", releasedAmount: event.amount });
  }
}

/** A prepared pay call for an order id, stored with the link it was made for (4.76). */
export interface PreparedPayCandidate {
  orderId: string;
  linkId: string;
  contractId: string;
  seller: string;
  amount: string;
  assetCode: string;
}

/** The link a `paid` event belongs to, only on an exact match. The contract holds USDC only. */
export function matchPaidEvent(
  event: ProtectEvent,
  candidate: PreparedPayCandidate | null,
): string | null {
  const matches =
    event.kind === "paid" &&
    candidate !== null &&
    candidate.orderId === event.orderId &&
    candidate.contractId === event.contractId &&
    candidate.seller === event.seller &&
    candidate.assetCode === "USDC" &&
    toStroops(candidate.amount) === toStroops(event.amount);
  return matches ? candidate.linkId : null;
}

export function reduceProtectEvents(events: readonly ProtectEvent[], asset: AssetRef) {
  const orders = new Map<string, ProtectedOrder>();
  const rejections: Array<{ eventId: string; reason: ProtectRejection }> = [];
  const byId = new Map(events.map((event) => [event.id, event]));
  for (const event of [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const result = applyProtectEvent(orders.get(event.orderId) ?? null, event, asset);
    if (result.kind === "applied") orders.set(event.orderId, result.order);
    if (result.kind === "rejected") rejections.push({ eventId: event.id, reason: result.reason });
  }
  return { orders, rejections };
}
