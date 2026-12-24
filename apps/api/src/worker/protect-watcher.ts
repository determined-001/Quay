// Ingests `quay-protect` events and moves each order exactly once (4.73). The
// contract decides state; values are copied from the event, never computed, which
// is what makes a replay harmless.
import {
  applyProtectEvent,
  NOOP_LOGGER,
  toStroops,
  type AssetRef,
  type LinkRepository,
  type Logger,
  type ProtectedOrder,
  type ProtectedOrderRepository,
  type ProtectedPreparedTxRepository,
  type ProtectEvent,
} from "@checkout/core";
import type { ProtectPollSummary } from "@checkout/stellar";

export interface ProtectWatcherDeps {
  /** `ProtectEventPoller` (2.20): saves the cursor only after `handle` succeeds. */
  poller: { pollOnce(handle: (events: ProtectEvent[]) => Promise<void>): Promise<ProtectPollSummary> };
  orders: ProtectedOrderRepository;
  prepared: Pick<ProtectedPreparedTxRepository, "findByOrderId">;
  links: Pick<LinkRepository, "findById">;
  linkService: { applyProtectedTransition(order: ProtectedOrder, event: ProtectEvent): Promise<void> };
  /** The contract's token; events do not carry it. */
  asset: AssetRef;
  /** Called when a new event is stored for a seller (the record cache, 4.82). */
  onNewEvent?: (seller: string, kind: ProtectEvent["kind"]) => void;
  /** Reads an order directly from the contract when its `paid` event fell outside retention (4.89). */
  getOrder?: (orderId: string) => Promise<ProtectedOrder | null>;
  /** Work done once per tick after the events are in, such as webhooks. */
  afterTick?: ReadonlyArray<() => Promise<void>>;
  logger?: Logger;
  now?: () => number;
}

/** Stops the page, so the cursor stays and the event is read again (gaps: 4.89). */
export class ProtectEventRejectedError extends Error {
  constructor(eventId: string, reason: string) {
    super(`protect event ${eventId} rejected: ${reason}`);
    this.name = "ProtectEventRejectedError";
  }
}

export class ProtectWatcher {
  private running = false;
  private caughtUpAt: number;
  private lastLedger: number | null = null;

  constructor(private readonly deps: ProtectWatcherDeps) {
    this.caughtUpAt = this.now();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Seconds since the watcher last reached the end of the event stream. */
  getLagSeconds(): number {
    return Math.max(0, Math.floor((this.now() - this.caughtUpAt) / 1000));
  }

  getLastLedger(): number | null {
    return this.lastLedger;
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const summary = await this.deps.poller.pollOnce(async (events) => {
        for (const event of events) await this.ingest(event);
      });
      this.lastLedger = Number(BigInt(summary.cursor.split("-")[0]!) >> 32n);
      if (summary.caughtUp) this.caughtUpAt = this.now();
    } finally {
      // Also after a failed page: the events before the failure are stored.
      for (const task of this.deps.afterTick ?? []) {
        await task().catch((err) => this.deps.logger?.error({ err }, "protect.after_tick.failed"));
      }
      this.running = false;
    }
  }

  private async ingest(event: ProtectEvent): Promise<void> {
    const { orders, asset, logger = NOOP_LOGGER } = this.deps;
    let stored = await orders.findByOrderId(event.orderId);
    if (!stored && event.kind !== "paid" && this.deps.getOrder) {
      const backfilled = await this.deps.getOrder(event.orderId);
      if (backfilled) {
        logger.info({ eventId: event.id, orderId: event.orderId, state: backfilled.state }, "protect.order.backfilled");
        stored = backfilled;
      }
    }
    const result = applyProtectEvent(stored, event, asset);
    if (result.kind === "rejected") {
      logger.warn({ eventId: event.id, orderId: event.orderId, reason: result.reason }, "protect.event.rejected");
      throw new ProtectEventRejectedError(event.id, result.reason);
    }
    // A stale event is logged too; `applyEvent` leaves the newer order as it is.
    const next = result.kind === "applied" ? result.order : stored;
    const isNew = next ? (await orders.applyEvent(event, next)).inserted : false;
    if (!next) return;

    // Both steps below run again on a replay, so a crash between storing an
    // event and acting on it cannot leave the order unlinked for good.
    const linkId = next.linkId ?? (event.kind === "paid" ? await this.match(event) : null);
    // After matching: the record counts only orders that belong to a link.
    if (isNew) this.deps.onNewEvent?.(event.seller, event.kind);
    if (!linkId || (await orders.isDuplicate(event.orderId))) return;
    await this.deps.linkService.applyProtectedTransition({ ...next, linkId }, event);
  }

  /** Links a `paid` order to the link Quay prepared it for, when the two agree. */
  private async match(event: ProtectEvent): Promise<string | null> {
    const { prepared, links, orders, asset, logger = NOOP_LOGGER } = this.deps;
    const pay = await prepared.findByOrderId(event.orderId, "pay");
    if (!pay) return null; // made directly on the contract
    const link = await links.findById(pay.linkId);
    if (
      !link ||
      link.destination !== event.seller ||
      toStroops(link.amount) !== toStroops(event.amount) ||
      link.asset.code !== asset.code ||
      link.asset.issuer !== asset.issuer
    ) {
      logger.warn({ eventId: event.id, orderId: event.orderId, linkId: pay.linkId }, "protect.order.mismatch");
      return null;
    }
    const duplicate = (await orders.listByLink(link.id)).some(
      (other) =>
        other.orderId !== event.orderId &&
        (other.state === "held" || other.state === "accepted" || other.state === "released"),
    );
    await orders.setLink(event.orderId, link.id, duplicate);
    return link.id;
  }
}

/** No timer when disabled; `runOnce` itself keeps ticks from overlapping. */
export function startProtectWatcher(
  watcher: Pick<ProtectWatcher, "runOnce">,
  intervalMs: number,
  { enabled, logger = NOOP_LOGGER }: { enabled: boolean; logger?: Logger },
): () => void {
  if (!enabled) return () => {};
  const timer = setInterval(() => {
    watcher.runOnce().catch((err) => logger.error({ err }, "protect.watcher.failed"));
  }, intervalMs);
  return () => clearInterval(timer);
}
