// Pure webhook event mapping and payload builder for `quay-protect` order events
// (issue 4.80 / #686).
//
// Once 4.71 (`protected_order_events`), 4.73 (`ProtectWatcher`), and 4.85
// (`PROTECTED_PAYMENTS_ENABLED`) land, the worker calls `protectedOrderPayload`
// after claiming each row with:
//   UPDATE protected_order_events SET notified_at = :now
//   WHERE event_id = :id AND notified_at IS NULL

export type ProtectContractEventKind =
  | "paid"
  | "accepted"
  | "refunded"
  | "reclaimed"
  | "confirmed"
  | "released";

export type ProtectedWebhookEventName =
  | "order.held"
  | "order.accepted"
  | "order.refunded"
  | "order.reclaimed"
  | "order.released";

export const PROTECTED_WEBHOOK_EVENT_MAP: Record<ProtectContractEventKind, ProtectedWebhookEventName> = {
  paid: "order.held",
  accepted: "order.accepted",
  refunded: "order.refunded",
  reclaimed: "order.reclaimed",
  confirmed: "order.released",
  released: "order.released",
};

export interface ProtectedWebhookLinkInput {
  id: string;
  reference: string;
}

export interface ProtectedWebhookOrderInput {
  orderId: string;
  contractId: string;
  state: "held" | "accepted" | "refunded" | "reclaimed" | "released";
  amount: string;
  asset: { code: string; issuer?: string };
  buyer: string;
  /** Ledger time in unix seconds. */
  acceptDeadline: number;
  /** Ledger time in unix seconds, or null if not yet accepted. */
  releaseAt: number | null;
  duplicate?: boolean;
}

export interface ProtectedWebhookEventInput {
  kind: ProtectContractEventKind;
  /** Taken directly from contract event data — never recomputed. */
  remaining: string;
  txHash: string;
  /** Ledger close time in unix seconds. */
  ledgerClosedAt: number;
  refundAmount?: string;
}

export interface ProtectedOrderWebhookData {
  linkId: string;
  reference: string;
  orderId: string;
  contractId: string;
  state: ProtectedWebhookOrderInput["state"];
  amount: string;
  remaining: string;
  asset: { code: string; issuer?: string };
  buyer: string;
  txHash: string;
  ledgerClosedAt: string;
  acceptDeadline: string;
  releaseAt: string | null;
  refundAmount?: string;
  releasedBy?: "buyer" | "window";
  duplicate?: boolean;
}

export interface ProtectedOrderWebhookPayload {
  event: ProtectedWebhookEventName;
  data: ProtectedOrderWebhookData;
}

function toIso(unixSecs: number): string {
  return new Date(unixSecs * 1000).toISOString();
}

/**
 * Builds the frozen webhook payload for a matched protected-order event.
 * Intentionally omits seller name, link title, and any personal data other
 * than the buyer's on-chain address needed to recognise the payer.
 */
export function protectedOrderPayload(
  link: ProtectedWebhookLinkInput,
  order: ProtectedWebhookOrderInput,
  event: ProtectedWebhookEventInput,
): ProtectedOrderWebhookPayload {
  const name = PROTECTED_WEBHOOK_EVENT_MAP[event.kind];

  const data: ProtectedOrderWebhookData = {
    linkId: link.id,
    reference: link.reference,
    orderId: order.orderId,
    contractId: order.contractId,
    state: order.state,
    amount: order.amount,
    remaining: event.remaining,
    asset: order.asset,
    buyer: order.buyer,
    txHash: event.txHash,
    ledgerClosedAt: toIso(event.ledgerClosedAt),
    acceptDeadline: toIso(order.acceptDeadline),
    releaseAt: order.releaseAt === null ? null : toIso(order.releaseAt),
  };

  if (event.kind === "refunded" && event.refundAmount !== undefined) {
    data.refundAmount = event.refundAmount;
  }
  if (event.kind === "confirmed") {
    data.releasedBy = "buyer";
  } else if (event.kind === "released") {
    data.releasedBy = "window";
  }
  if (event.kind === "paid" && order.duplicate) {
    data.duplicate = true;
  }

  return { event: name, data };
}
