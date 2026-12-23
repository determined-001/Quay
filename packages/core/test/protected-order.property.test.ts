// Property tests for the ProtectedOrder state machine (issue 1.25 / #659).
//
// TODO(1.15 / #649, 1.16 / #650): Once `ProtectedOrder`, `protectedOrderViolations`,
// `applyProtectEvent`, and `reduceProtectEvents` merge on `dev`, delete the local
// reference helpers below and import them directly from `../src`.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { fromStroops, toStroops } from "../src/domain/money";

type State = "held" | "accepted" | "refunded" | "reclaimed" | "released";
type EventKind = "paid" | "accepted" | "refunded" | "reclaimed" | "confirmed" | "released";

interface RefOrder {
  readonly orderId: string;
  readonly seller: string;
  readonly amount: string;
  readonly remaining: string;
  readonly refundedTotal: string;
  readonly releasedAmount: string;
  readonly reclaimedAmount: string;
  readonly state: State;
  readonly acceptDeadline: number;
  readonly releaseAt: number | null;
  readonly lastEventId: string | null;
}

interface RefEvent {
  readonly eventId: string;
  readonly orderId: string;
  readonly seller: string;
  readonly kind: EventKind;
  readonly amount: string;
  readonly remaining: string;
  readonly closedAt: number;
  readonly acceptDeadline?: number;
  readonly releaseAt?: number;
}

interface ReduceResult {
  readonly orders: Record<string, RefOrder>;
  readonly rejected: number;
}

const TERMINAL = new Set<State>(["refunded", "reclaimed", "released"]);

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) {
      deepFreeze(v);
    }
  }
  return value;
}

function refViolations(o: RefOrder): string[] {
  const errs: string[] = [];
  const amt = toStroops(o.amount);
  const rem = toStroops(o.remaining);
  const ref = toStroops(o.refundedTotal);
  const rel = toStroops(o.releasedAmount);
  const rec = toStroops(o.reclaimedAmount);
  if (amt !== rem + ref + rel + rec) errs.push("conservation mismatch");
  if (TERMINAL.has(o.state) !== (rem === 0n)) errs.push("terminal remaining mismatch");
  return errs;
}

function applyRefEvent(
  order: RefOrder | null,
  ev: RefEvent,
): { ok: true; order: RefOrder } | { ok: false } {
  if (order && order.lastEventId !== null && ev.eventId <= order.lastEventId) {
    return { ok: true, order }; // replay / older event ignored idempotently
  }
  if (!order) {
    if (ev.kind !== "paid") return { ok: false };
    return {
      ok: true,
      order: {
        orderId: ev.orderId,
        seller: ev.seller,
        amount: ev.amount,
        remaining: ev.remaining,
        refundedTotal: "0",
        releasedAmount: "0",
        reclaimedAmount: "0",
        state: "held",
        acceptDeadline: ev.acceptDeadline ?? ev.closedAt + 3600,
        releaseAt: null,
        lastEventId: ev.eventId,
      },
    };
  }
  if (ev.seller !== order.seller || TERMINAL.has(order.state)) return { ok: false };

  const rem = toStroops(order.remaining);
  const amt = toStroops(ev.amount);

  switch (ev.kind) {
    case "paid":
      return { ok: false };
    case "accepted":
      if (order.state !== "held" || ev.closedAt > order.acceptDeadline) return { ok: false };
      return {
        ok: true,
        order: { ...order, state: "accepted", releaseAt: ev.releaseAt ?? ev.closedAt + 3600, lastEventId: ev.eventId },
      };
    case "refunded": {
      if (amt <= 0n || amt > rem) return { ok: false };
      const nextRem = rem - amt;
      return {
        ok: true,
        order: {
          ...order,
          remaining: fromStroops(nextRem),
          refundedTotal: fromStroops(toStroops(order.refundedTotal) + amt),
          state: nextRem === 0n ? "refunded" : order.state,
          lastEventId: ev.eventId,
        },
      };
    }
    case "reclaimed":
      if (order.state !== "held" || ev.closedAt <= order.acceptDeadline) return { ok: false };
      return {
        ok: true,
        order: {
          ...order,
          remaining: "0",
          reclaimedAmount: fromStroops(rem),
          state: "reclaimed",
          lastEventId: ev.eventId,
        },
      };
    case "confirmed":
      if (order.state !== "accepted") return { ok: false };
      return {
        ok: true,
        order: {
          ...order,
          remaining: "0",
          releasedAmount: fromStroops(rem),
          state: "released",
          lastEventId: ev.eventId,
        },
      };
    case "released":
      if (order.state !== "accepted" || order.releaseAt === null || ev.closedAt <= order.releaseAt) {
        return { ok: false };
      }
      return {
        ok: true,
        order: {
          ...order,
          remaining: "0",
          releasedAmount: fromStroops(rem),
          state: "released",
          lastEventId: ev.eventId,
        },
      };
  }
}

function reduceRefEvents(events: readonly RefEvent[]): ReduceResult {
  const unique = new Map<string, RefEvent>();
  for (const ev of events) {
    if (!unique.has(ev.eventId)) unique.set(ev.eventId, ev);
  }
  const ordered = [...unique.values()].sort((a, b) =>
    a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0,
  );
  const orders: Record<string, RefOrder> = {};
  let rejected = 0;
  for (const ev of ordered) {
    const res = applyRefEvent(orders[ev.orderId] ?? null, ev);
    if (res.ok) {
      orders[ev.orderId] = res.order;
    } else {
      rejected += 1;
    }
  }
  return { orders, rejected };
}

function validHistoryArb(): fc.Arbitrary<RefEvent[]> {
  return fc
    .array(
      fc.record({
        orderIdx: fc.integer({ min: 0, max: 2 }),
        amountStroops: fc.integer({ min: 100, max: 100_000 }),
        acceptSecs: fc.integer({ min: 60, max: 3600 }),
        releaseSecs: fc.integer({ min: 60, max: 3600 }),
        doAccept: fc.boolean(),
        partialCount: fc.integer({ min: 0, max: 2 }),
        ending: fc.constantFrom<"none" | "refund_full" | "reclaim" | "confirm" | "release">(
          "none",
          "refund_full",
          "reclaim",
          "confirm",
          "release",
        ),
      }),
      { minLength: 1, maxLength: 3 },
    )
    .map((specs) => {
      const events: RefEvent[] = [];
      let seq = 1;
      const nextId = () => `ev_${String(seq++).padStart(6, "0")}`;
      const seenOrders = new Set<string>();

      for (const spec of specs) {
        const orderId = `order_${spec.orderIdx}`;
        if (seenOrders.has(orderId)) continue;
        seenOrders.add(orderId);

        let now = 1_700_000_000 + seq * 10;
        let remaining = BigInt(spec.amountStroops);
        const acceptDeadline = now + spec.acceptSecs;
        let releaseAt = acceptDeadline + spec.releaseSecs;
        let state: State = "held";

        events.push({
          eventId: nextId(),
          orderId,
          seller: "GSELLER1",
          kind: "paid",
          amount: fromStroops(remaining),
          remaining: fromStroops(remaining),
          closedAt: now,
          acceptDeadline,
        });

        if (spec.doAccept) {
          now += Math.min(10, spec.acceptSecs);
          releaseAt = now + spec.releaseSecs;
          state = "accepted";
          events.push({
            eventId: nextId(),
            orderId,
            seller: "GSELLER1",
            kind: "accepted",
            amount: "0",
            remaining: fromStroops(remaining),
            closedAt: now,
            releaseAt,
          });
        }

        for (let i = 0; i < spec.partialCount && remaining > 2n; i++) {
          const part = remaining / 3n;
          if (part <= 0n) break;
          remaining -= part;
          now += 5;
          events.push({
            eventId: nextId(),
            orderId,
            seller: "GSELLER1",
            kind: "refunded",
            amount: fromStroops(part),
            remaining: fromStroops(remaining),
            closedAt: now,
          });
        }

        if (spec.ending === "refund_full") {
          now += 5;
          events.push({
            eventId: nextId(),
            orderId,
            seller: "GSELLER1",
            kind: "refunded",
            amount: fromStroops(remaining),
            remaining: "0",
            closedAt: now,
          });
        } else if (spec.ending === "reclaim" && state === "held") {
          now = acceptDeadline + 1;
          events.push({
            eventId: nextId(),
            orderId,
            seller: "GSELLER1",
            kind: "reclaimed",
            amount: fromStroops(remaining),
            remaining: "0",
            closedAt: now,
          });
        } else if (spec.ending === "confirm" && state === "accepted") {
          now += 5;
          events.push({
            eventId: nextId(),
            orderId,
            seller: "GSELLER1",
            kind: "confirmed",
            amount: fromStroops(remaining),
            remaining: "0",
            closedAt: now,
          });
        } else if (spec.ending === "release" && state === "accepted") {
          now = releaseAt + 1;
          events.push({
            eventId: nextId(),
            orderId,
            seller: "GSELLER1",
            kind: "released",
            amount: fromStroops(remaining),
            remaining: "0",
            closedAt: now,
          });
        }
      }
      return events;
    });
}

describe("ProtectedOrder reducer properties (draft)", () => {
  it("replay: reduce(h ++ h) equals reduce(h)", () => {
    fc.assert(
      fc.property(validHistoryArb(), (h) => {
        expect(reduceRefEvents([...h, ...h])).toEqual(reduceRefEvents(h));
      }),
      { numRuns: 500 },
    );
  });

  it("order independence: shuffled history with duplicates equals reduce(h)", () => {
    fc.assert(
      fc.property(
        validHistoryArb(),
        fc.array(fc.nat({ max: 100 }), { maxLength: 10 }),
        (h, dupIdx) => {
          const dups = dupIdx.map((i) => h[i % h.length]!);
          const mixed = [...h, ...dups].reverse();
          expect(reduceRefEvents(mixed)).toEqual(reduceRefEvents(h));
        },
      ),
      { numRuns: 500 },
    );
  });

  it("conservation: every order satisfies stroop conservation and invariants", () => {
    fc.assert(
      fc.property(validHistoryArb(), (h) => {
        const res = reduceRefEvents(h);
        expect(res.rejected).toBe(0);
        for (const order of Object.values(res.orders)) {
          expect(refViolations(order)).toEqual([]);
        }
      }),
      { numRuns: 500 },
    );
  });

  it("one ending: events after a terminal state are rejected without mutation", () => {
    fc.assert(
      fc.property(validHistoryArb(), (h) => {
        const res = reduceRefEvents(h);
        for (const order of Object.values(res.orders)) {
          if (!TERMINAL.has(order.state)) continue;
          const bad = applyRefEvent(order, {
            eventId: "ev_999999",
            orderId: order.orderId,
            seller: order.seller,
            kind: "accepted",
            amount: "0",
            remaining: "0",
            closedAt: order.acceptDeadline - 1,
          });
          expect(bad.ok).toBe(false);
        }
      }),
      { numRuns: 500 },
    );
  });

  it("rejection is clean: wrong-seller event leaves final orders unchanged", () => {
    fc.assert(
      fc.property(validHistoryArb(), (h) => {
        const first = h[0]!;
        const rogue: RefEvent = {
          eventId: "ev_999998",
          orderId: first.orderId,
          seller: "GWRONGSELLER",
          kind: "refunded",
          amount: "0.0000001",
          remaining: "0",
          closedAt: first.closedAt + 1,
        };
        const base = reduceRefEvents(h);
        const withRogue = reduceRefEvents([...h, rogue]);
        expect(withRogue.rejected).toBe(1);
        expect(withRogue.orders).toEqual(base.orders);
      }),
      { numRuns: 500 },
    );
  });

  it("no mutation: deep-frozen inputs do not throw", () => {
    fc.assert(
      fc.property(validHistoryArb(), (h) => {
        const frozen = deepFreeze(structuredClone(h));
        expect(() => reduceRefEvents(frozen)).not.toThrow();
      }),
      { numRuns: 500 },
    );
  });
});
