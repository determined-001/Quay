// Warns the seller when a held protected order nears its accept deadline
// (4.92), and describes held orders for the dashboard.
import {
  NOOP_LOGGER,
  type LinkRepository,
  type Logger,
  type PaymentLink,
  type ProtectedOrder,
  type ProtectedOrderRepository,
} from "@checkout/core";

export const DEFAULT_PROTECT_ACCEPT_WARNING_SECS = 21_600; // 6 hours

export interface AcceptDeadlineOrderInput {
  orderId: string;
  linkId: string;
  reference: string;
  amount: string;
  state: "held" | "accepted" | "refunded" | "reclaimed" | "released";
  /** Ledger time in unix seconds when `paid` occurred. */
  paidAt: number;
  /** Ledger time in unix seconds when seller's accept window closes. */
  acceptDeadline: number;
  acceptWarnedAt?: number | null;
}

export interface ProtectionWarning {
  orderId: string;
  acceptDeadlineNear: boolean;
  reclaimable: boolean;
}

export interface AcceptDeadlineNearPayload {
  event: "order.accept_deadline_near";
  data: {
    linkId: string;
    reference: string;
    orderId: string;
    amount: string;
    acceptDeadline: string;
    secondsLeft: number;
  };
}

/**
 * Computes the effective warning lead for an order:
 * `min(configuredLeadSecs, floor(acceptWindow / 2))`.
 * This ensures short windows (e.g. 2 hours) warn halfway through (at 1 hour),
 * never immediately at creation.
 */
export function effectiveWarningLeadSecs(
  paidAt: number,
  acceptDeadline: number,
  configuredLeadSecs = DEFAULT_PROTECT_ACCEPT_WARNING_SECS,
): number {
  const windowSecs = Math.max(0, acceptDeadline - paidAt);
  const halfWindow = Math.floor(windowSecs / 2);
  return Math.min(Math.max(0, configuredLeadSecs), halfWindow);
}

/**
 * Returns `true` when a held order has entered its effective warning lead window
 * and has not already been warned.
 */
export function shouldWarnAcceptDeadline(
  order: AcceptDeadlineOrderInput,
  nowSecs: number,
  configuredLeadSecs = DEFAULT_PROTECT_ACCEPT_WARNING_SECS,
): boolean {
  if (order.state !== "held") return false;
  if (order.acceptWarnedAt !== null && order.acceptWarnedAt !== undefined) return false;
  const lead = effectiveWarningLeadSecs(order.paidAt, order.acceptDeadline, configuredLeadSecs);
  return order.acceptDeadline - nowSecs <= lead;
}

/**
 * Computes the dashboard `protectionWarnings` entry for one order.
 * Returns `null` for non-held orders.
 */
export function computeProtectionWarning(
  order: Pick<AcceptDeadlineOrderInput, "orderId" | "state" | "paidAt" | "acceptDeadline">,
  nowSecs: number,
  configuredLeadSecs = DEFAULT_PROTECT_ACCEPT_WARNING_SECS,
): ProtectionWarning | null {
  if (order.state !== "held") return null;
  const lead = effectiveWarningLeadSecs(order.paidAt, order.acceptDeadline, configuredLeadSecs);
  const secondsLeft = order.acceptDeadline - nowSecs;
  return {
    orderId: order.orderId,
    acceptDeadlineNear: secondsLeft <= lead,
    reclaimable: nowSecs > order.acceptDeadline,
  };
}

export function acceptDeadlineNearPayload(
  order: AcceptDeadlineOrderInput,
  nowSecs: number,
): AcceptDeadlineNearPayload {
  return {
    event: "order.accept_deadline_near",
    data: {
      linkId: order.linkId,
      reference: order.reference,
      orderId: order.orderId,
      amount: order.amount,
      acceptDeadline: new Date(order.acceptDeadline * 1000).toISOString(),
      secondsLeft: Math.max(0, order.acceptDeadline - nowSecs),
    },
  };
}

/** One entry per held order, for the seller's own link responses only. */
export function protectionWarningsFor(
  orders: readonly ProtectedOrder[],
  nowSecs: number,
  leadSecs: number,
): ProtectionWarning[] {
  return orders.flatMap((order) => computeProtectionWarning(order, nowSecs, leadSecs) ?? []);
}

export interface AcceptDeadlineSweepDeps {
  orders: ProtectedOrderRepository;
  links: Pick<LinkRepository, "findById">;
  send(link: PaymentLink, payload: AcceptDeadlineNearPayload): Promise<void>;
  leadSecs: number;
  now?: () => number;
  logger?: Logger;
}

export async function sweepAcceptDeadlines(deps: AcceptDeadlineSweepDeps): Promise<void> {
  const { orders, links, send, leadSecs, logger = NOOP_LOGGER } = deps;
  const nowSecs = Math.floor((deps.now?.() ?? Date.now()) / 1000);
  for (const order of await orders.listAcceptWarningDue(nowSecs, leadSecs, 100)) {
    if (!(await orders.claimAcceptWarning(order.orderId))) continue;
    try {
      const link = await links.findById(order.linkId!);
      if (!link) continue;
      await send(
        link,
        acceptDeadlineNearPayload({ ...order, linkId: link.id, reference: link.reference }, nowSecs),
      );
    } catch (err) {
      await orders.releaseAcceptWarning(order.orderId);
      logger.error({ err, orderId: order.orderId }, "protect.accept_warning.failed");
    }
  }
}
