import { fromStroops, toStroops } from "./money";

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

export type ProtectOrderEvent =
  | (EventBase & { kind: "paid"; acceptDeadline: number })
  | (EventBase & { kind: "accepted"; releaseAt: number })
  | (EventBase & { kind: "refunded" | "reclaimed" | "confirmed" | "released" });

export interface FoldedOrder {
  orderId: string;
  contractId: string;
  linkId: string | null;
  seller: string;
  buyer: string;
  amount: string;
  remaining: string;
  state: "held" | "accepted" | "refunded" | "reclaimed" | "released";
  acceptDeadline: number;
  releaseAt: number | null;
  acceptedAt: number | null;
  lastEventId: string | null;
}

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
  | { kind: "applied"; order: FoldedOrder }
  | { kind: "ignored"; reason: "replay" }
  | { kind: "rejected"; reason: ProtectRejection };

const reject = (reason: ProtectRejection): ApplyResult => ({ kind: "rejected", reason });

export function applyProtectEvent(
  order: Readonly<FoldedOrder> | null,
  event: ProtectOrderEvent,
): ApplyResult {
  if (order?.lastEventId && event.id <= order.lastEventId) {
    return { kind: "ignored", reason: "replay" };
  }
  const amount = toStroops(event.amount);
  const remaining = toStroops(event.remaining);
  const at = Math.floor(event.closedAt / 1000);

  if (event.kind === "paid") {
    if (order) return reject("duplicate_order");
    if (amount === 0n || remaining !== amount) return reject("amount_mismatch");
    const { orderId, contractId, seller, buyer, acceptDeadline, id } = event;
    return {
      kind: "applied",
      order: {
        orderId,
        contractId,
        seller,
        buyer,
        acceptDeadline,
        linkId: null,
        amount: event.amount,
        remaining: event.remaining,
        state: "held",
        releaseAt: null,
        acceptedAt: null,
        lastEventId: id,
      },
    };
  }

  if (!order) return reject("unknown_order");
  if (order.contractId !== event.contractId) return reject("contract_mismatch");
  if (order.seller !== event.seller) return reject("seller_mismatch");
  if (order.buyer !== event.buyer) return reject("buyer_mismatch");

  const held = toStroops(order.remaining);
  const next = (patch: Partial<FoldedOrder>): ApplyResult => ({
    kind: "applied",
    order: { ...order, ...patch, remaining: fromStroops(remaining), lastEventId: event.id },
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
      return next({ state: remaining === 0n ? "refunded" : order.state });
    case "reclaimed":
      if (order.state !== "held") return reject("illegal_transition");
      if (at <= order.acceptDeadline) return reject("outside_window");
      if (amount !== held || remaining !== 0n) return reject("amount_mismatch");
      return next({ state: "reclaimed" });
    case "confirmed":
    case "released":
      if (order.state !== "accepted") return reject("illegal_transition");
      if (event.kind === "released" && (order.releaseAt === null || at < order.releaseAt)) {
        return reject("outside_window");
      }
      if (amount !== held || remaining !== 0n) return reject("amount_mismatch");
      return next({ state: "released" });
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
  event: ProtectOrderEvent,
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

export function reduceProtectEvents(events: readonly ProtectOrderEvent[]) {
  const orders = new Map<string, FoldedOrder>();
  const rejections: Array<{ eventId: string; reason: ProtectRejection }> = [];
  const byId = new Map(events.map((event) => [event.id, event]));
  for (const event of [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const result = applyProtectEvent(orders.get(event.orderId) ?? null, event);
    if (result.kind === "applied") orders.set(event.orderId, result.order);
    if (result.kind === "rejected") rejections.push({ eventId: event.id, reason: result.reason });
  }
  return { orders, rejections };
}
