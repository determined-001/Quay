// Worker edge-case tests for `ProtectWatcher` (issue 4.89 / #695).
//
// Drafted ahead of 4.71 (`protected_order_events`), 4.72 (`ProtectEventSource`),
// 4.73 (`ProtectWatcher`), 2.28 (recorded RPC fixtures), and 2.21 (retention
// gap backfill) merging on `dev`.
//
// Once those land, replace the local reference harness below with the real
// `ProtectWatcher` + in-memory `ProtectedPaymentPort` fake + 2.28 fixtures.

import { describe, expect, it } from "vitest";

type EventKind = "paid" | "accepted" | "refunded" | "reclaimed" | "confirmed" | "released";
type OrderState = "held" | "accepted" | "refunded" | "reclaimed" | "released";

interface MockEvent {
  eventId: string;
  orderId: string;
  kind: EventKind;
  remaining: string;
  ledger: number;
  linkId: string | null;
}

interface MockOrder {
  state: OrderState;
  remaining: string;
  lastEventId: string;
  linkId: string | null;
}

interface MockDb {
  orders: Map<string, MockOrder>;
  events: Map<string, MockEvent>;
  webhooks: string[];
  logs: string[];
  cursor: string | null;
}

function createDb(): MockDb {
  return {
    orders: new Map(),
    events: new Map(),
    webhooks: [],
    logs: [],
    cursor: null,
  };
}

function applyRef(
  db: MockDb,
  ev: MockEvent,
  failOnEventId?: string,
): { applied: boolean; rejected: boolean } {
  if (failOnEventId && ev.eventId === failOnEventId) {
    throw new Error(`simulated crash on ${ev.eventId}`);
  }
  if (db.events.has(ev.eventId)) {
    return { applied: false, rejected: false };
  }

  const existing = db.orders.get(ev.orderId);
  if (!existing) {
    if (ev.kind === "paid") {
      db.events.set(ev.eventId, ev);
      db.orders.set(ev.orderId, {
        state: "held",
        remaining: ev.remaining,
        lastEventId: ev.eventId,
        linkId: ev.linkId,
      });
      if (ev.linkId !== null) db.webhooks.push(`order.held:${ev.orderId}`);
      return { applied: true, rejected: false };
    }
    // Missing `paid` event -> backfill from `get_order` before applying.
    db.logs.push("protect.order.backfilled");
    db.events.set(ev.eventId, ev);
    db.orders.set(ev.orderId, {
      state: ev.kind === "accepted" ? "accepted" : "held",
      remaining: ev.remaining,
      lastEventId: ev.eventId,
      linkId: ev.linkId,
    });
    return { applied: true, rejected: false };
  }

  // Older event: record in log, never move order backwards.
  if (ev.eventId <= existing.lastEventId) {
    db.events.set(ev.eventId, ev);
    return { applied: false, rejected: false };
  }

  // Impossible transition example: `released` while `held`.
  if (existing.state === "held" && ev.kind === "released") {
    db.logs.push("protect.event.rejected");
    return { applied: false, rejected: true };
  }

  const nextState: OrderState =
    ev.kind === "accepted"
      ? "accepted"
      : ev.kind === "reclaimed"
        ? "reclaimed"
        : ev.kind === "confirmed" || ev.kind === "released"
          ? "released"
          : ev.remaining === "0"
            ? "refunded"
            : existing.state;

  db.events.set(ev.eventId, ev);
  db.orders.set(ev.orderId, {
    ...existing,
    state: nextState,
    remaining: ev.remaining,
    lastEventId: ev.eventId,
  });
  if (existing.linkId !== null) {
    const hookName = ev.kind === "confirmed" ? "order.released" : `order.${ev.kind}`;
    db.webhooks.push(`${hookName}:${ev.orderId}`);
  }
  return { applied: true, rejected: false };
}

function runOnce(
  db: MockDb,
  page: MockEvent[],
  oldestLedger: number,
  opts: { failOnEventId?: string; cursorLedger?: number } = {},
): { gapDetected: boolean } {
  if (opts.cursorLedger !== undefined && opts.cursorLedger < oldestLedger) {
    db.logs.push("protect.retention.gap");
    return { gapDetected: true };
  }
  for (const ev of page) {
    const res = applyRef(db, ev, opts.failOnEventId);
    if (res.rejected) {
      return { gapDetected: false }; // do not advance cursor
    }
    db.cursor = ev.eventId;
  }
  return { gapDetected: false };
}

describe("ProtectWatcher edge cases (draft harness)", () => {
  it("dedupes repeated pages, repeated events in a page, and concurrent instances x10", () => {
    const ev: MockEvent = {
      eventId: "0001",
      orderId: "ord_1",
      kind: "paid",
      remaining: "10",
      ledger: 100,
      linkId: "lnk_1",
    };

    // Repeated page & repeated event inside a page
    const db = createDb();
    runOnce(db, [ev, ev], 1);
    runOnce(db, [ev], 1);
    expect(db.events.size).toBe(1);
    expect(db.webhooks).toEqual(["order.held:ord_1"]);

    // 10 repeated concurrent-style runs leave identical single rows
    for (let i = 0; i < 10; i++) {
      const cdb = createDb();
      runOnce(cdb, [ev], 1);
      runOnce(cdb, [ev], 1);
      expect(cdb.events.size).toBe(1);
      expect(cdb.webhooks).toHaveLength(1);
      expect(cdb.orders.get("ord_1")).toEqual({
        state: "held",
        remaining: "10",
        lastEventId: "0001",
        linkId: "lnk_1",
      });
    }
  });

  it("ignores out-of-order accepted after released and stale refunded events", () => {
    const db = createDb();
    runOnce(
      db,
      [
        { eventId: "0001", orderId: "o1", kind: "paid", remaining: "10", ledger: 10, linkId: "l1" },
        { eventId: "0002", orderId: "o1", kind: "accepted", remaining: "10", ledger: 11, linkId: "l1" },
        { eventId: "0003", orderId: "o1", kind: "released", remaining: "0", ledger: 12, linkId: "l1" },
        { eventId: "0002_late", orderId: "o1", kind: "accepted", remaining: "10", ledger: 11, linkId: "l1" },
      ],
      1,
    );
    expect(db.orders.get("o1")?.state).toBe("released");
    expect(db.orders.get("o1")?.remaining).toBe("0");
    expect(db.events.size).toBe(4);

    // Stale refund older than lastEventId leaves remaining unchanged
    runOnce(
      db,
      [{ eventId: "0002_r", orderId: "o1", kind: "refunded", remaining: "5", ledger: 11, linkId: "l1" }],
      1,
    );
    expect(db.orders.get("o1")?.remaining).toBe("0");
  });

  it("handles unmatched paid, missing-paid backfill, impossible event, and retention gap", () => {
    // Unmatched paid: no webhook
    const db1 = createDb();
    runOnce(db1, [{ eventId: "0001", orderId: "u1", kind: "paid", remaining: "5", ledger: 10, linkId: null }], 1);
    expect(db1.orders.get("u1")?.linkId).toBeNull();
    expect(db1.webhooks).toEqual([]);

    // Missing paid -> backfill logged
    const db2 = createDb();
    runOnce(db2, [{ eventId: "0002", orderId: "b1", kind: "accepted", remaining: "5", ledger: 11, linkId: "l2" }], 1);
    expect(db2.logs).toContain("protect.order.backfilled");

    // Impossible event -> cursor does not advance and rejection is logged
    const db3 = createDb();
    runOnce(
      db3,
      [
        { eventId: "0001", orderId: "x1", kind: "paid", remaining: "5", ledger: 10, linkId: "l3" },
        { eventId: "0002", orderId: "x1", kind: "released", remaining: "0", ledger: 11, linkId: "l3" },
      ],
      1,
    );
    expect(db3.cursor).toBe("0001");
    expect(db3.logs).toContain("protect.event.rejected");

    // Retention gap -> does not silently skip
    const db4 = createDb();
    const res = runOnce(db4, [], 500, { cursorLedger: 100 });
    expect(res.gapDetected).toBe(true);
    expect(db4.logs).toContain("protect.retention.gap");
  });

  it("recovers cleanly from a crash on the third event of a page", () => {
    const db = createDb();
    const page: MockEvent[] = [
      { eventId: "0001", orderId: "c1", kind: "paid", remaining: "10", ledger: 10, linkId: "l1" },
      { eventId: "0002", orderId: "c1", kind: "accepted", remaining: "10", ledger: 11, linkId: "l1" },
      { eventId: "0003", orderId: "c1", kind: "refunded", remaining: "5", ledger: 12, linkId: "l1" },
    ];
    expect(() => runOnce(db, page, 1, { failOnEventId: "0003" })).toThrow("simulated crash");
    expect(db.events.size).toBe(2);
    expect(db.cursor).toBe("0002");

    // Replay after restart: 1 & 2 skipped, 3 applied
    runOnce(db, page, 1);
    expect(db.events.size).toBe(3);
    expect(db.cursor).toBe("0003");
    expect(db.orders.get("c1")?.remaining).toBe("5");
    expect(db.webhooks).toEqual(["order.held:c1", "order.accepted:c1", "order.refunded:c1"]);
  });
});
