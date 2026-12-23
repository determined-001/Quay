import { describe, expect, it, vi } from "vitest";
import {
  ProtectEventWatcher,
  type RetainedEvent,
  type ProtectEventGap,
  type ProtectEventRpc,
} from "../src/protect-event-watcher";
import {
  createRpcQueryEventsClient,
  type QueryEventsClient,
  type QueryEventsPage,
} from "../src/rpc-query-events";

interface TestEvent extends RetainedEvent {
  id: string;
  ledger: number;
  payload: string;
}

const event = (ledger: number, id = `${ledger}-event`): TestEvent => ({
  id,
  ledger,
  payload: `event-${ledger}`,
});

function queryPage(
  events: TestEvent[],
  scanStatus: QueryEventsPage<TestEvent>["scanStatus"],
  cursor?: string,
): QueryEventsPage<TestEvent> {
  return {
    events,
    scanStatus,
    ...(cursor ? { cursor } : {}),
    scannedLedger: events.at(-1)?.ledger ?? 0,
    oldestLedger: 1,
    latestLedger: 100,
  };
}

function makeWatcher({
  oldestLedger = 50,
  healthLedgers = [],
  rpcEvents = [],
  rpcError,
  archivePages = [],
  archive,
}: {
  oldestLedger?: number;
  healthLedgers?: number[];
  rpcEvents?: TestEvent[];
  rpcError?: Error;
  archivePages?: QueryEventsPage<TestEvent>[];
  archive?: QueryEventsClient<TestEvent>;
} = {}) {
  const getEvents = vi.fn(async () => {
    if (rpcError) throw rpcError;
    return { events: rpcEvents, cursor: "next-cursor" };
  });
  const rpc: ProtectEventRpc<TestEvent> = {
    getHealth: vi.fn(async () => ({
      oldestLedger: healthLedgers.shift() ?? oldestLedger,
      latestLedger: 100,
    })),
    getEvents,
  };
  const queryEvents = vi.fn(async () => {
    const page = archivePages.shift();
    if (!page) throw new Error("Unexpected archive page request");
    return page;
  });
  const archiveClient = archive ?? { queryEvents };
  const gapStore = { record: vi.fn(async () => {}) };
  const onGap = vi.fn();
  const logError = vi.fn();
  const handle = vi.fn(async (_decoded: TestEvent) => {});
  const watcher = new ProtectEventWatcher({
    rpc,
    contractId: "C-CONTRACT",
    ledgerOf: (cursor) => Number(cursor.split("-")[0]),
    decodeProtectEvent: (raw) => raw,
    handle,
    gapStore,
    onGap,
    logError,
    ...(archive ? { archive: archiveClient } : {}),
    now: () => new Date("2026-12-22T00:00:00.000Z"),
    archiveRetryMs: 0,
    waitForLedgers: async () => {},
  });

  return {
    watcher,
    getEvents,
    queryEvents,
    gapStore,
    onGap,
    logError,
    handle,
  };
}

describe("ProtectEventWatcher retention handling", () => {
  it("records a gap then resumes from oldestLedger, never latestLedger", async () => {
    const setup = makeWatcher({ oldestLedger: 50, rpcEvents: [event(50)] });

    const first = await setup.watcher.pollOnce("10-event");
    expect(first).toEqual({ kind: "gap", fromLedger: 11, toLedger: 49 });
    expect(setup.gapStore.record).toHaveBeenCalledWith({
      fromLedger: 11,
      toLedger: 49,
      detectedAt: new Date("2026-12-22T00:00:00.000Z"),
    });
    expect(setup.logError).toHaveBeenCalledWith(
      "protect_events_gap fromLedger=11 toLedger=49",
    );
    expect(setup.onGap).toHaveBeenCalledWith({ fromLedger: 11, toLedger: 49 });
    expect(setup.getEvents).not.toHaveBeenCalled();

    const second = await setup.watcher.pollOnce("10-event");
    expect(second).toMatchObject({ kind: "events", cursor: "next-cursor" });
    expect(setup.getEvents).toHaveBeenCalledWith({
      startLedger: 50,
      contractId: "C-CONTRACT",
    });
    expect(setup.gapStore.record).toHaveBeenCalledTimes(1);
  });

  it("backfills in order, follows scanStatus through empty pages, then resumes at oldestLedger", async () => {
    const queryEvents = vi
      .fn()
      .mockResolvedValueOnce(queryPage([event(11)], "HAS_MORE", "archive-page-2"))
      .mockResolvedValueOnce(queryPage([], "HAS_MORE", "archive-page-3"))
      .mockResolvedValueOnce(queryPage([event(50)], "COMPLETE"));
    const archive: QueryEventsClient<TestEvent> = { queryEvents };
    const setup = makeWatcher({
      oldestLedger: 50,
      rpcEvents: [event(50), event(51)],
      archive,
    });

    const result = await setup.watcher.pollOnce("10-event");

    expect(queryEvents).toHaveBeenNthCalledWith(1, {
      minLedger: 11,
      maxLedger: 50,
      order: "asc",
      filters: [{ type: "contract", contractId: "C-CONTRACT" }],
      limit: 1_000,
    });
    expect(queryEvents).toHaveBeenNthCalledWith(2, {
      cursor: "archive-page-2",
      limit: 1_000,
    });
    expect(queryEvents).toHaveBeenNthCalledWith(3, {
      cursor: "archive-page-3",
      limit: 1_000,
    });
    expect(setup.handle.mock.calls.map(([handled]) => handled.ledger)).toEqual([
      11, 50, 51,
    ]);
    expect(setup.getEvents).toHaveBeenCalledWith({
      startLedger: 50,
      contractId: "C-CONTRACT",
    });
    expect(setup.gapStore.record).not.toHaveBeenCalled();
    expect(result).toMatchObject({ kind: "events", cursor: "next-cursor" });
  });

  it("treats an out-of-range getEvents error as a gap", async () => {
    const setup = makeWatcher({
      oldestLedger: 40,
      healthLedgers: [40, 50],
      rpcEvents: [],
      rpcError: new Error("startLedger must be within the ledger range"),
    });

    await expect(setup.watcher.pollOnce("40-event")).resolves.toEqual({
      kind: "gap",
      fromLedger: 41,
      toLedger: 49,
    });
    expect(setup.gapStore.record).toHaveBeenCalledTimes(1);
  });

  it("does not continue an archive scan merely because a page is empty", async () => {
    const queryEvents = vi
      .fn()
      .mockResolvedValueOnce(queryPage([], "HAS_MORE", "archive-page-2"))
      .mockResolvedValueOnce(queryPage([], "COMPLETE"));
    const setup = makeWatcher({
      oldestLedger: 50,
      archive: { queryEvents },
    });

    await setup.watcher.pollOnce("10-event");
    expect(queryEvents).toHaveBeenCalledTimes(2);
  });

  it("sends raw JSON-RPC queryEvents requests and surfaces RPC errors", async () => {
    const fetcher = vi.fn(async (...args: Parameters<typeof fetch>) => {
      const init = args[1];
      expect(init?.method).toBe("POST");
      return new Response(
        JSON.stringify({
          result: {
            events: [],
            scanStatus: "COMPLETE",
            scannedLedger: 50,
            oldestLedger: 1,
            latestLedger: 100,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const client = createRpcQueryEventsClient("https://archive.example", fetcher);

    await expect(
      client.queryEvents({ minLedger: 11, maxLedger: 50, order: "asc" }),
    ).resolves.toMatchObject({ events: [], scanStatus: "COMPLETE" });
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      jsonrpc: "2.0",
      method: "queryEvents",
      params: { minLedger: 11, maxLedger: 50, order: "asc" },
    });

    const failedClient = createRpcQueryEventsClient(
      "https://archive.example",
      async () =>
        new Response(
          JSON.stringify({
            error: { code: -32600, message: "archive disabled" },
          }),
          { status: 200 },
        ),
    );
    await expect(failedClient.queryEvents({})).rejects.toThrow("archive disabled");
  });
});
