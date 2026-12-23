import { describe, expect, it } from "vitest";
import {
  EventCursorExpiredError,
  ledgerOfCursor,
  ProtectEventPoller,
  type ProtectCursor,
  type ProtectReaderPage,
} from "../src/protect-event-watcher";

const cursorAt = (ledger: number) => `${BigInt(ledger) << 32n}-0`;

function setup(pages: Array<Partial<ProtectReaderPage<string>> | Error>, options: { pageLimit?: number } = {}) {
  const reads: unknown[] = [];
  let saved: ProtectCursor | null = null;
  const store = {
    get: async () => saved,
    set: async (cursor: string, ledger: number) => {
      saved = { cursor, ledger };
    },
  };
  let index = 0;
  const make = (cursorStore = store) =>
    new ProtectEventPoller<string>({
      startLedger: 100,
      cursorStore,
      pageLimit: options.pageLimit ?? 2,
      maxPagesPerTick: 3,
      readPage: async (from) => {
        reads.push(from);
        const next = pages[Math.min(index++, pages.length - 1)]!;
        if (next instanceof Error) throw next;
        return { events: [], cursor: cursorAt(101), latestLedger: 200, oldestLedger: 1, skipped: 0, ...next };
      },
    });
  return { reads, store, make, saved: () => saved };
}

describe("ProtectEventPoller (issue 664)", () => {
  it("starts at startLedger, then resumes from the stored cursor", async () => {
    const t = setup([{ cursor: cursorAt(101) }, { cursor: cursorAt(105) }]);
    await t.make().pollOnce(async () => {});
    await t.make().pollOnce(async () => {});
    expect(t.reads).toEqual([{ startLedger: 100 }, { cursor: cursorAt(101) }]);
    expect(t.saved()).toEqual({ cursor: cursorAt(105), ledger: 105 });
  });

  it("redelivers a page when the process dies before the cursor is saved", async () => {
    const t = setup([{ events: ["a"] }]);
    const seen: string[][] = [];
    const dying = t.make({ get: t.store.get, set: async () => Promise.reject(new Error("died")) });
    await expect(dying.pollOnce(async (e) => void seen.push(e))).rejects.toThrow("died");
    await t.make().pollOnce(async (e) => void seen.push(e));
    expect(seen).toEqual([["a"], ["a"]]);
    expect(t.reads).toEqual([{ startLedger: 100 }, { startLedger: 100 }]);
  });

  it("leaves the cursor alone when handle or the reader throws", async () => {
    const t = setup([{ events: ["a"] }, new Error("cannot decode")]);
    await expect(t.make().pollOnce(async () => Promise.reject(new Error("db down")))).rejects.toThrow("db down");
    await expect(t.make().pollOnce(async () => {})).rejects.toThrow("cannot decode");
    expect(t.saved()).toBeNull();
  });

  it("pages while pages are full, up to the limit per tick, counting skipped events", async () => {
    const t = setup([{ events: ["a"], skipped: 1 }]);
    const summary = await t.make().pollOnce(async () => {});
    expect(summary).toEqual({ handled: 3, skipped: 3, cursor: cursorAt(101), caughtUp: false });
  });

  it("reports the stored ledger when RPC refuses the cursor", async () => {
    const t = setup([{}, new Error("startLedger must be within the ledger range: 5 - 9")]);
    await t.make().pollOnce(async () => {});
    const error = await t.make().pollOnce(async () => {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EventCursorExpiredError);
    expect((error as EventCursorExpiredError).ledger).toBe(101);
  });

  it("reads the ledger out of a real testnet cursor", () => {
    expect(ledgerOfCursor("0027503192447123455-4294967295")).toBe(6403585);
  });
});
