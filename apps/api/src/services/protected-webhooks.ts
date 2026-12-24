// Protected-order webhooks (4.80): the payload, and the queueing of events the
// worker has stored. `notified_at` is claimed before queueing, so two instances
// never both send one event and a replay is never re-notified.
import {
  NOOP_LOGGER,
  type LinkRepository,
  type Logger,
  type PaymentLink,
  type ProtectedOrder,
  type ProtectedOrderRepository,
  type ProtectEvent,
} from "@checkout/core";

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
  asset: { code: string; issuer?: string | null };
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
  asset: { code: string; issuer?: string | null };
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

/** The order's state right after `event`, which may be older than its state now. */
function stateAfter(order: ProtectedOrder, event: ProtectEvent): ProtectedWebhookOrderInput["state"] {
  if (event.kind === "paid") return "held";
  if (event.kind === "accepted") return "accepted";
  if (event.kind === "reclaimed") return "reclaimed";
  if (event.kind === "confirmed" || event.kind === "released") return "released";
  if (event.remaining === "0") return "refunded";
  const acceptedByThen = order.acceptedAt !== null && order.acceptedAt <= Math.floor(event.closedAt / 1000);
  return acceptedByThen ? "accepted" : "held";
}

export interface ProtectedNotifierDeps {
  orders: ProtectedOrderRepository;
  links: Pick<LinkRepository, "findById">;
  /** Queues one payload for the link's seller. */
  send(link: PaymentLink, payload: ProtectedOrderWebhookPayload): Promise<void>;
  /** Told once the webhook is queued. Not awaited, so it must handle its own failures. */
  alert?(link: PaymentLink, order: ProtectedOrder, event: ProtectEvent, duplicate: boolean): Promise<void>;
  logger?: Logger;
}

export async function sendPendingOrderWebhooks(deps: ProtectedNotifierDeps, limit = 100): Promise<void> {
  const { orders, links, send, logger = NOOP_LOGGER } = deps;
  for (const event of await orders.listPendingNotifications(limit)) {
    if (!(await orders.claimNotification(event.id))) continue;
    try {
      const order = await orders.findByOrderId(event.orderId);
      const link = order?.linkId ? await links.findById(order.linkId) : null;
      if (!order || !link) continue;
      const state = stateAfter(order, event);
      const acceptedByThen = state === "accepted" || state === "released";
      const duplicate = await orders.isDuplicate(order.orderId);
      await send(
        link,
        protectedOrderPayload(
          link,
          {
            ...order,
            state,
            releaseAt: acceptedByThen ? order.releaseAt : null,
            duplicate,
          },
          {
            kind: event.kind,
            remaining: event.remaining,
            txHash: event.txHash,
            ledgerClosedAt: Math.floor(event.closedAt / 1000),
            ...(event.kind === "refunded" ? { refundAmount: event.amount } : {}),
          },
        ),
      );
      void deps.alert?.(link, order, event, duplicate);
    } catch (err) {
      await orders.releaseNotification(event.id);
      logger.error({ err, eventId: event.id }, "protect.webhook.failed");
    }
  }
}
