// Ingests `quay-protect` events and moves each order exactly once (4.73). The contract decides
// state; every value is copied from the event, never computed, which is what makes a replay
// harmless. The repository, cursor, event source and transition rules are passed in.

export interface WatcherEvent {
  id: string;
  kind: "paid" | "accepted" | "refunded" | "reclaimed" | "confirmed" | "released";
  orderId: string;
  seller: string;
  amount: string;
}

export interface PreparedPay {
  linkId: string;
}

export interface WatcherLink {
  id: string;
  destination: string;
  amount: string;
  assetCode: string;
}

export interface ProtectWatcherDeps<E extends WatcherEvent, O extends { linkId: string | null }> {
  loadCursor(): Promise<string>;
  /** One page from the cursor. */
  fetchPage(cursor: string): Promise<{ events: E[]; cursor: string }>;
  /** Never past an event that was not stored. */
  advanceCursor(cursor: string): Promise<void>;
  loadOrder(orderId: string): Promise<O | null>;
  /** The 1.16 rules. */
  apply(
    order: O | null,
    event: E,
  ): { kind: "applied"; order: O } | { kind: "ignored" } | { kind: "rejected"; reason: string };
  applyEvent(order: O, event: E): Promise<void>;
  findPreparedPay(orderId: string): Promise<PreparedPay | null>;
  findLink(linkId: string): Promise<WatcherLink | null>;
  hasPaidOrder(linkId: string, exceptOrderId: string): Promise<boolean>;
  setLink(orderId: string, linkId: string, duplicate: boolean): Promise<void>;
  /** Link status changes for a matched, non-duplicate order (1.27). Must be idempotent. */
  applyToLink(order: O, event: E): Promise<void>;
  logger: { warn(message: string, fields: object): void };
}

/** Decimal strings compared without trailing zeros, so "10" equals "10.0000000". */
const canonical = (amount: string) =>
  amount.includes(".") ? amount.replace(/0+$/, "").replace(/\.$/, "") : amount;

export class ProtectWatcher<E extends WatcherEvent, O extends { linkId: string | null }> {
  private running = false;

  constructor(private readonly deps: ProtectWatcherDeps<E, O>) {}

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const page = await this.deps.fetchPage(await this.deps.loadCursor());
      for (const event of page.events) {
        if (!(await this.ingest(event))) return; // the cursor stays, so the page is read again
      }
      await this.deps.advanceCursor(page.cursor);
    } finally {
      this.running = false;
    }
  }

  private async ingest(event: E): Promise<boolean> {
    const { deps } = this;
    const current = await deps.loadOrder(event.orderId);
    const result = deps.apply(current, event);
    if (result.kind === "rejected") {
      deps.logger.warn("protect.event.rejected", { eventId: event.id, reason: result.reason });
      return false;
    }
    const order = result.kind === "applied" ? result.order : current;
    if (result.kind === "applied") await deps.applyEvent(result.order, event);
    if (!order) return true;

    // Linking is retried on replay too: a crash after storing a `paid` event must not leave
    // its order unlinked for good.
    let linkId = order.linkId;
    if (event.kind === "paid" && linkId === null) linkId = await this.link(event);
    if (linkId !== null && !(await deps.hasPaidOrder(linkId, event.orderId))) {
      await deps.applyToLink(order, event);
    }
    return true;
  }

  /** Returns the link id when this order became the link's first matched order. */
  private async link(event: E): Promise<string | null> {
    const { deps } = this;
    const prepared = await deps.findPreparedPay(event.orderId);
    if (!prepared) return null; // made outside Quay
    const link = await deps.findLink(prepared.linkId);
    if (
      !link ||
      link.destination !== event.seller ||
      canonical(link.amount) !== canonical(event.amount) ||
      link.assetCode !== "USDC"
    ) {
      deps.logger.warn("protect.order.mismatch", { eventId: event.id, linkId: prepared.linkId });
      return null;
    }
    const duplicate = await deps.hasPaidOrder(link.id, event.orderId);
    await deps.setLink(event.orderId, link.id, duplicate);
    return duplicate ? null : link.id;
  }
}

/** No timer when disabled, and ticks never overlap (`runOnce` guards itself). */
export function startProtectWatcher(
  watcher: { runOnce(): Promise<void> },
  intervalMs: number,
  { enabled, logger }: { enabled: boolean; logger: { error(message: string, fields: object): void } },
): { stop(): void } {
  if (!enabled) return { stop: () => {} };
  const timer = setInterval(() => {
    watcher.runOnce().catch((error) => logger.error("protect.watcher.failed", { error: String(error) }));
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
