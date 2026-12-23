/**
 * A short in-process cache for the public seller record (`GET /sellers/:address/record`, 4.81).
 *
 * The record is loaded on every pay page that shows the record card, and only
 * changes when the protected-order worker (4.73) stores a new contract event for
 * that seller. So a record is kept for up to 30 seconds, and the worker calls
 * `invalidate(seller)` after `applyEvent` reports a new event, so the next read
 * rebuilds it.
 *
 * Each API instance has its own cache. With several instances, the worker's
 * `invalidate` reaches only its own process, so another instance can serve a
 * stale record for at most the TTL (30 s). That is acceptable for a public
 * summary, so there is no Redis for it.
 *
 * Responses also carry `Cache-Control: public, max-age=15`
 * (`SELLER_RECORD_CACHE_CONTROL`), shorter than the TTL on purpose: a browser or
 * CDN copy cannot be invalidated by the worker. Paged `/record/:kind` responses
 * are not kept in this map (they are rarer and vary by cursor) but send the same
 * header.
 */

/** How long a built record is served before it is rebuilt. */
export const SELLER_RECORD_TTL_MS = 30_000;

/** The most sellers held at once. */
export const SELLER_RECORD_MAX_ENTRIES = 5_000;

/** For every record response, paged or not. Kept under the TTL: a CDN cannot be invalidated. */
export const SELLER_RECORD_CACHE_CONTROL = "public, max-age=15";

export interface SellerRecordCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  /** Milliseconds since the epoch; injected in tests. */
  now?: () => number;
}

interface Entry<R> {
  record: R;
  expiresAt: number;
}

interface PendingBuild<R> {
  promise: Promise<R>;
  /** Set when the seller was invalidated while this build ran: its result may predate the event. */
  stale: boolean;
}

export class SellerRecordCache<R> {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  /** Insertion order is age order: `set` re-inserts, so the first key is the oldest. */
  private readonly entries = new Map<string, Entry<R>>();
  private readonly pending = new Map<string, PendingBuild<R>>();

  constructor(options: SellerRecordCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? SELLER_RECORD_TTL_MS;
    this.maxEntries = options.maxEntries ?? SELLER_RECORD_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  /** The cached record, or undefined when there is none or it has expired. */
  get(address: string): R | undefined {
    const entry = this.entries.get(address);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(address);
      return undefined;
    }
    return entry.record;
  }

  /**
   * Stores a record for the TTL. When the map is full it drops expired entries
   * first, then the oldest, so it never holds more than `maxEntries`.
   */
  set(address: string, record: R): void {
    this.entries.delete(address);
    if (this.entries.size >= this.maxEntries) this.evict();
    this.entries.set(address, { record, expiresAt: this.now() + this.ttlMs });
  }

  /**
   * Drops the seller's record, and stops a build already running for it from
   * being cached: it may have read the event log before the new event.
   */
  invalidate(address: string): void {
    this.entries.delete(address);
    const building = this.pending.get(address);
    if (building) building.stale = true;
  }

  /**
   * The cached record when fresh; otherwise builds it, caches it and returns
   * it. Concurrent reads of the same seller share one build. A failed build
   * caches nothing, so the next read tries again.
   */
  async getOrBuild(address: string, build: () => Promise<R>): Promise<R> {
    const cached = this.get(address);
    if (cached !== undefined) return cached;

    const running = this.pending.get(address);
    if (running && !running.stale) return running.promise;

    const entry: PendingBuild<R> = { promise: build(), stale: false };
    this.pending.set(address, entry);
    try {
      const record = await entry.promise;
      if (!entry.stale) this.set(address, record);
      return record;
    } finally {
      if (this.pending.get(address) === entry) this.pending.delete(address);
    }
  }

  /** Entries held, expired ones included until they are read or evicted. */
  get size(): number {
    return this.entries.size;
  }

  private evict(): void {
    const now = this.now();
    for (const [address, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(address);
    }
    for (const address of this.entries.keys()) {
      if (this.entries.size < this.maxEntries) break;
      this.entries.delete(address);
    }
  }
}
