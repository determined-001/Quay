import { toStroops, fromStroops } from "./money";
import { assetEquals, type AssetRef } from "./payment-link";
import type { ProtectedOrder } from "./protected-order";

interface ProtectEventBase {
  id: string;
  contractId: string;
  ledger: number;
  closedAt: number;
  txHash: string;
  orderId: string;
  seller: string;
  buyer: string;
  amount: string;
  remaining: string;
  asset?: AssetRef;
}

export type ProtectEvent =
  | (ProtectEventBase & { kind: "paid"; acceptDeadline: number })
  | (ProtectEventBase & { kind: "accepted"; releaseAt: number })
  | (ProtectEventBase & { kind: "refunded" })
  | (ProtectEventBase & { kind: "reclaimed" })
  | (ProtectEventBase & { kind: "confirmed" })
  | (ProtectEventBase & { kind: "released" });

export type ProtectEventApplyResult =
  | { kind: "applied"; order: ProtectedOrder }
  | { kind: "ignored"; reason: "replay" }
  | { kind: "rejected"; reason:
      | "unknown_order"
      | "duplicate_order"
      | "contract_mismatch"
      | "seller_mismatch"
      | "buyer_mismatch"
      | "illegal_transition"
      | "amount_mismatch"
      | "outside_window" };

export interface PreparedPaidEventCandidate {
  orderId: string;
  contractId: string;
  seller: string;
  amount: string;
  asset: import("./payment-link").AssetRef;
  linkId: string;
}

export function matchPaidEvent(
  event: ProtectEvent,
  candidate: PreparedPaidEventCandidate | null,
): string | null {
  if (event.kind !== "paid" || candidate === null) return null;
  if (candidate.orderId !== event.orderId ||
      candidate.contractId !== event.contractId ||
      candidate.seller !== event.seller ||
      candidate.amount !== event.amount) return null;
  if (event.asset && !assetEquals(event.asset, candidate.asset)) return null;
  return candidate.linkId;
}

function eventTimeSec(event: ProtectEvent): number {
  return Math.floor(event.closedAt / 1000);
}

export function applyProtectEvent(
  order: ProtectedOrder | null,
  event: ProtectEvent,
): ProtectEventApplyResult {
  if (order !== null && order.lastEventId !== null && event.id <= order.lastEventId) {
    return { kind: "ignored", reason: "replay" };
  }

  if (event.kind === "paid") {
    if (order !== null) return { kind: "rejected", reason: "duplicate_order" };
    let amount: bigint;
    try {
      amount = toStroops(event.amount);
      if (fromStroops(amount) !== event.remaining) {
        return { kind: "rejected", reason: "amount_mismatch" };
      }
    } catch {
      return { kind: "rejected", reason: "amount_mismatch" };
    }
    const paidAt = eventTimeSec(event);
    const created: ProtectedOrder = {
      orderId: event.orderId,
      contractId: event.contractId,
      linkId: null,
      seller: event.seller,
      buyer: event.buyer,
      asset: event.asset ?? { code: "USDC", issuer: null },
      amount: event.amount,
      remaining: event.remaining,
      refundedTotal: "0",
      releasedAmount: "0",
      reclaimedAmount: "0",
      state: "held",
      paidAt,
      acceptDeadline: event.acceptDeadline,
      releaseSecs: null,
      acceptedAt: null,
      releaseAt: null,
      closedAt: null,
      lastEventId: event.id,
      createdAt: event.closedAt,
      updatedAt: event.closedAt,
    };
    return { kind: "applied", order: created };
  }

  if (order === null) return { kind: "rejected", reason: "unknown_order" };
  if (event.contractId !== order.contractId) return { kind: "rejected", reason: "contract_mismatch" };
  if (event.seller !== order.seller) return { kind: "rejected", reason: "seller_mismatch" };
  if (event.buyer !== order.buyer) return { kind: "rejected", reason: "buyer_mismatch" };

  let next = { ...order, lastEventId: event.id, updatedAt: event.closedAt };

  if (event.kind === "accepted") {
    if (order.state !== "held") return { kind: "rejected", reason: "illegal_transition" };
    if (eventTimeSec(event) > order.acceptDeadline) return { kind: "rejected", reason: "outside_window" };
    if (event.remaining !== order.remaining || event.amount !== "0") {
      return { kind: "rejected", reason: "amount_mismatch" };
    }
    const acceptedAt = eventTimeSec(event);
    const releaseSecs = event.releaseAt - acceptedAt;
    next = { ...next, state: "accepted", acceptedAt, releaseAt: event.releaseAt, releaseSecs };
  } else if (event.kind === "refunded") {
    if (order.state !== "held" && order.state !== "accepted") {
      return { kind: "rejected", reason: "illegal_transition" };
    }
    let remaining: bigint;
    let eventRemaining: bigint;
    let amount: bigint;
    try {
      remaining = toStroops(order.remaining);
      eventRemaining = toStroops(event.remaining);
      amount = toStroops(event.amount);
    } catch {
      return { kind: "rejected", reason: "amount_mismatch" };
    }
    if (amount > remaining || eventRemaining !== remaining - amount) {
      return { kind: "rejected", reason: "amount_mismatch" };
    }
    const refunded = toStroops(order.refundedTotal) + amount;
    const state = eventRemaining === 0n ? "refunded" as const : order.state;
    next = {
      ...next,
      state,
      remaining: event.remaining,
      refundedTotal: fromStroops(refunded),
      closedAt: eventRemaining === 0n ? eventTimeSec(event) : order.closedAt,
    };
  } else if (event.kind === "reclaimed") {
    if (order.state !== "held") return { kind: "rejected", reason: "illegal_transition" };
    if (eventTimeSec(event) <= order.acceptDeadline) return { kind: "rejected", reason: "outside_window" };
    if (event.remaining !== "0" || event.amount !== order.remaining) {
      return { kind: "rejected", reason: "amount_mismatch" };
    }
    next = {
      ...next,
      state: "reclaimed",
      remaining: "0",
      reclaimedAmount: order.remaining,
      closedAt: eventTimeSec(event),
    };
  } else if (event.kind === "confirmed" || event.kind === "released") {
    if (order.state !== "accepted") return { kind: "rejected", reason: "illegal_transition" };
    if (event.kind === "released" &&
        (order.releaseAt === null || eventTimeSec(event) < order.releaseAt)) {
      return { kind: "rejected", reason: "outside_window" };
    }
    if (event.remaining !== "0" || event.amount !== order.remaining) {
      return { kind: "rejected", reason: "amount_mismatch" };
    }
    next = {
      ...next,
      state: "released",
      remaining: "0",
      releasedAmount: order.remaining,
      closedAt: eventTimeSec(event),
    };
  }

  return { kind: "applied", order: next };
}

export function reduceProtectEvents(events: readonly ProtectEvent[]): {
  orders: Map<string, ProtectedOrder>;
  rejections: Array<{ id: string; reason: string }>;
} {
  const orders = new Map<string, ProtectedOrder>();
  const rejections: Array<{ id: string; reason: string }> = [];
  const unique = new Map<string, ProtectEvent>();
  for (const event of [...events].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!unique.has(event.id)) unique.set(event.id, event);
  }
  for (const event of unique.values()) {
    const order = orders.get(event.orderId) ?? null;
    const result = applyProtectEvent(order, event);
    if (result.kind === "applied") {
      orders.set(event.orderId, result.order);
    } else if (result.kind === "rejected") {
      rejections.push({ id: event.id, reason: result.reason });
    }
  }
  return { orders, rejections };
}
