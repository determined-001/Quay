import type {
  QueryEventsClient,
  QueryEventsPage,
} from "./rpc-query-events";
import { createRpcQueryEventsClient } from "./rpc-query-events";

export interface RetainedEvent {
  id?: string;
  ledger?: number;
  cursor?: string;
  [key: string]: unknown;
}

export interface ProtectEventHealth {
  oldestLedger: number;
  latestLedger: number;
  ledgerRetentionWindow?: number;
}

export interface ProtectEventPage<Event extends RetainedEvent = RetainedEvent> {
  events: Event[];
  cursor?: string;
}

export interface ProtectEventRpc<Event extends RetainedEvent = RetainedEvent> {
  getHealth(): Promise<ProtectEventHealth>;
  getEvents(
    input: { contractId: string } & (
      | { startLedger: number; cursor?: never }
      | { cursor: string; startLedger?: never }
    ),
  ): Promise<ProtectEventPage<Event>>;
}

export interface ProtectEventGap {
  fromLedger: number;
  toLedger: number;
}

export interface ProtectEventGapStore {
  record(gap: ProtectEventGap & { detectedAt: Date }): Promise<void>;
}

export interface ProtectEventWatcherOptions<
  RpcEvent extends RetainedEvent,
  DecodedEvent,
> {
  rpc: ProtectEventRpc<RpcEvent>;
  contractId: string;
  /** Extracts the ledger portion of the persisted TOID cursor. */
  ledgerOf: (cursor: string) => number;
  decodeProtectEvent: (event: RpcEvent) => DecodedEvent | null;
  handle: (event: DecodedEvent) => void | Promise<void>;
  gapStore: ProtectEventGapStore;
  onGap: (gap: ProtectEventGap) => void | Promise<void>;
  logError: (message: string) => void;
  archive?: QueryEventsClient<RpcEvent>;
  archiveUrl?: string;
  now?: () => Date;
  waitForLedgers?: (retryAfterMs: number) => Promise<void>;
  archiveRetryMs?: number;
  archivePageSize?: number;
}

export type ProtectEventPollResult<
  RpcEvent extends RetainedEvent,
  DecodedEvent,
> =
  | {
      kind: "events";
      events: DecodedEvent[];
      cursor: string;
    }
  | ({ kind: "gap" } & ProtectEventGap);

const DEFAULT_ARCHIVE_RETRY_MS = 1_000;
const DEFAULT_ARCHIVE_PAGE_SIZE = 1_000;

/**
 * Polls protected-payment events without silently moving a stale cursor to
 * the latest ledger. Gap recording is injected so the caller owns persistence
 * and order reconciliation.
 */
export class ProtectEventWatcher<
  RpcEvent extends RetainedEvent,
  DecodedEvent,
> {
  private readonly options: ProtectEventWatcherOptions<RpcEvent, DecodedEvent>;
  private readonly archive?: QueryEventsClient<RpcEvent>;
  private recoveryStartLedger: number | null = null;
  private readonly reportedGaps = new Set<string>();

  constructor(
    options: ProtectEventWatcherOptions<RpcEvent, DecodedEvent>,
  ) {
    this.options = options;
    this.archive =
      options.archive ??
      (options.archiveUrl
        ? createRpcQueryEventsClient<RpcEvent>(options.archiveUrl)
        : undefined);
  }

  async pollOnce(
    cursor: string,
  ): Promise<ProtectEventPollResult<RpcEvent, DecodedEvent>> {
    const { rpc, ledgerOf } = this.options;
    const archive = this.archive;
    const cursorLedger = ledgerOf(cursor);
    const health = await rpc.getHealth();
    validateHealth(health);

    if (
      this.recoveryStartLedger !== null &&
      cursorLedger >= this.recoveryStartLedger
    ) {
      this.recoveryStartLedger = null;
    }

    let startLedger = cursorLedger + 1;
    let archiveDuplicateIds = new Set<string>();
    if (cursorLedger < health.oldestLedger) {
      if (archive) {
        archiveDuplicateIds = await this.backfill(
          cursorLedger + 1,
          health.oldestLedger,
        );
        startLedger = health.oldestLedger;
      } else if (this.recoveryStartLedger === null) {
        const gap = {
          fromLedger: cursorLedger + 1,
          toLedger: health.oldestLedger - 1,
        };
        await this.recordGap(gap);
        this.recoveryStartLedger = health.oldestLedger;
        return { kind: "gap", ...gap };
      } else {
        startLedger = this.recoveryStartLedger;
      }
    } else if (this.recoveryStartLedger !== null) {
      startLedger = this.recoveryStartLedger;
    }

    try {
      const page = await rpc.getEvents({
        ...(startLedger === cursorLedger + 1 ? { cursor } : { startLedger }),
        contractId: this.options.contractId,
      });
      const events = await this.handlePage(page.events, archiveDuplicateIds);
      const nextCursor =
        page.cursor ??
        page.events.at(-1)?.cursor ??
        page.events.at(-1)?.id ??
        cursor;
      return { kind: "events", events, cursor: nextCursor };
    } catch (error) {
      if (!isCursorExpired(error)) throw error;

      const latestHealth = await rpc.getHealth();
      validateHealth(latestHealth);
      if (archive) {
        const duplicates = await this.backfill(
          cursorLedger + 1,
          latestHealth.oldestLedger,
        );
        const page = await rpc.getEvents({
          startLedger: latestHealth.oldestLedger,
          contractId: this.options.contractId,
        });
        const events = await this.handlePage(page.events, duplicates);
        return {
          kind: "events",
          events,
          cursor:
            page.cursor ??
            page.events.at(-1)?.cursor ??
            page.events.at(-1)?.id ??
            cursor,
        };
      }

      const gap = {
        fromLedger: cursorLedger + 1,
        toLedger: latestHealth.oldestLedger - 1,
      };
      await this.recordGap(gap);
      this.recoveryStartLedger = latestHealth.oldestLedger;
      return { kind: "gap", ...gap };
    }
  }

  private async backfill(
    minLedger: number,
    maxLedger: number,
  ): Promise<Set<string>> {
    const archive = this.archive;
    if (!archive) return new Set();

    const duplicateIds = new Set<string>();
    let page: QueryEventsPage<RpcEvent>;
    let cursor: string | undefined;
    let firstPage = true;
    do {
      page = await archive.queryEvents({
        ...(firstPage
          ? {
              minLedger,
              maxLedger,
              order: "asc",
              filters: [{ type: "contract", contractId: this.options.contractId }],
            }
          : { cursor }),
        limit: this.options.archivePageSize ?? DEFAULT_ARCHIVE_PAGE_SIZE,
      });
      for (const rawEvent of page.events) {
        if (rawEvent.ledger === maxLedger && rawEvent.id) {
          duplicateIds.add(rawEvent.id);
        }
        const decoded = this.options.decodeProtectEvent(rawEvent);
        if (decoded !== null) await this.options.handle(decoded);
      }

      if (page.scanStatus === "COMPLETE") return duplicateIds;
      if (!page.cursor) {
        throw new Error(
          `queryEvents scan ${page.scanStatus} did not return a continuation cursor`,
        );
      }
      if (page.scanStatus === "OLDEST_REACHED") {
        throw new Error("queryEvents reached the oldest ledger during an ascending scan");
      }
      if (page.scanStatus === "WAITING_FOR_LEDGERS") {
        await (this.options.waitForLedgers ?? wait)(
          this.options.archiveRetryMs ?? DEFAULT_ARCHIVE_RETRY_MS,
        );
      }
      cursor = page.cursor;
      firstPage = false;
    } while (true);
  }

  private async handlePage(
    rawEvents: RpcEvent[],
    duplicateIds: ReadonlySet<string>,
  ): Promise<DecodedEvent[]> {
    const decodedEvents: DecodedEvent[] = [];
    for (const rawEvent of rawEvents) {
      if (rawEvent.id && duplicateIds.has(rawEvent.id)) continue;
      const decoded = this.options.decodeProtectEvent(rawEvent);
      if (decoded === null) continue;
      await this.options.handle(decoded);
      decodedEvents.push(decoded);
    }
    return decodedEvents;
  }

  private async recordGap(gap: ProtectEventGap): Promise<void> {
    const key = `${gap.fromLedger}:${gap.toLedger}`;
    if (this.reportedGaps.has(key)) return;

    await this.options.gapStore.record({
      ...gap,
      detectedAt: (this.options.now ?? (() => new Date()))(),
    });
    this.options.logError(
      `protect_events_gap fromLedger=${gap.fromLedger} toLedger=${gap.toLedger}`,
    );
    await this.options.onGap(gap);
    this.reportedGaps.add(key);
  }
}

export interface ProtectCursor {
  cursor: string;
  ledger: number;
}

export interface ProtectCursorStore {
  get(): Promise<ProtectCursor | null>;
  set(cursor: string, ledger: number): Promise<void>;
}

export interface ProtectReaderPage<Event> {
  events: Event[];
  cursor: string;
  latestLedger: number;
  oldestLedger: number;
  /** Events with a name the reader does not know. */
  skipped: number;
}

export interface ProtectEventPollerOptions<Event> {
  /** Fetches and decodes one page. Must throw on an event of our contract it cannot decode. */
  readPage: (
    from: { cursor: string } | { startLedger: number },
    limit: number,
  ) => Promise<ProtectReaderPage<Event>>;
  /** Where to start when nothing is stored: the deployment ledger. */
  startLedger: number;
  cursorStore: ProtectCursorStore;
  pageLimit?: number;
  maxPagesPerTick?: number;
}

export interface ProtectPollSummary {
  handled: number;
  skipped: number;
  cursor: string;
  caughtUp: boolean;
}

/** RPC no longer has the stored position. `ledger` is where reading had got to. */
export class EventCursorExpiredError extends Error {
  constructor(
    readonly ledger: number,
    options?: { cause?: unknown },
  ) {
    super(`Event cursor at ledger ${ledger} is outside what RPC retains`, options);
    this.name = "EventCursorExpiredError";
  }
}

/** Ledger of an RPC event cursor, from its TOID part (SEP-35). */
export function ledgerOfCursor(cursor: string): number {
  return Number(BigInt(cursor.split("-")[0]!) >> 32n);
}

/**
 * The long-running read loop over contract events (issue 664): where to start,
 * when to save the cursor, how to resume.
 *
 * Delivery is at least once. The cursor is saved only after `handle` succeeds,
 * so a crash between the two redelivers the page: `handle` must be idempotent.
 * An empty page saves the cursor too, so a quiet contract never falls behind
 * RPC retention.
 */
export class ProtectEventPoller<Event> {
  constructor(private readonly options: ProtectEventPollerOptions<Event>) {}

  async pollOnce(handle: (events: Event[]) => Promise<void>): Promise<ProtectPollSummary> {
    const { readPage, cursorStore, startLedger, pageLimit = 200, maxPagesPerTick = 10 } = this.options;
    let stored = await cursorStore.get();
    let handled = 0;
    let skipped = 0;
    let caughtUp = false;
    let cursor = stored?.cursor ?? "";

    for (let page = 0; page < maxPagesPerTick && !caughtUp; page += 1) {
      let response: ProtectReaderPage<Event>;
      try {
        response = await readPage(stored ? { cursor: stored.cursor } : { startLedger }, pageLimit);
      } catch (error) {
        if (!isCursorExpired(error)) throw error;
        throw new EventCursorExpiredError(stored?.ledger ?? startLedger, { cause: error });
      }
      await handle(response.events);
      stored = { cursor: response.cursor, ledger: ledgerOfCursor(response.cursor) };
      await cursorStore.set(stored.cursor, stored.ledger);
      cursor = stored.cursor;
      handled += response.events.length;
      skipped += response.skipped;
      caughtUp = response.events.length + response.skipped < pageLimit;
    }

    return { handled, skipped, cursor, caughtUp };
  }
}

function isCursorExpired(error: unknown): boolean {
  if (error instanceof Error && error.name === "EventCursorExpiredError") {
    return true;
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : String(error);
  return /startLedger must be within the ledger range|cursor.{0,20}expired|out of range/i.test(
    message,
  );
}

function validateHealth(health: ProtectEventHealth): void {
  if (
    !Number.isSafeInteger(health.oldestLedger) ||
    health.oldestLedger < 0 ||
    !Number.isSafeInteger(health.latestLedger) ||
    health.latestLedger < health.oldestLedger
  ) {
    throw new Error("Soroban RPC returned invalid ledger health");
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
