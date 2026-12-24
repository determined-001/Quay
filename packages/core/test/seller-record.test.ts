import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  buildSellerRecord,
  type SellerRecordEventInput,
  type SellerRecordOrderInput,
} from "../src/domain/seller-record";

const SELLER = "GSELLER1";
const OTHER_SELLER = "GSELLER2";
const CONTRACT = "CCONTRACT1";
const OTHER_CONTRACT = "CCONTRACT2";

function ev(
  eventId: string,
  orderId: string,
  type: SellerRecordEventInput["type"],
  closedAt: number,
  overrides: Partial<SellerRecordEventInput> = {},
): SellerRecordEventInput {
  return {
    eventId,
    contractId: CONTRACT,
    orderId,
    seller: SELLER,
    type,
    txHash: `tx_${eventId}`,
    ledger: closedAt,
    closedAt,
    ...overrides,
  };
}

const FIXTURE_ORDERS: SellerRecordOrderInput[] = [
  // o1: confirmed -> released
  { orderId: "o1", contractId: CONTRACT, linkId: "lnk_1", seller: SELLER, state: "released" },
  // o2: released
  { orderId: "o2", contractId: CONTRACT, linkId: "lnk_2", seller: SELLER, state: "released" },
  // o3: refunded in two parts, ended released
  { orderId: "o3", contractId: CONTRACT, linkId: "lnk_3", seller: SELLER, state: "released" },
  // o4: fully refunded before accept
  { orderId: "o4", contractId: CONTRACT, linkId: "lnk_4", seller: SELLER, state: "refunded" },
  // o5: reclaimed
  { orderId: "o5", contractId: CONTRACT, linkId: "lnk_5", seller: SELLER, state: "reclaimed" },
];

const FIXTURE_EVENTS: SellerRecordEventInput[] = [
  ev("e01", "o1", "paid", 100),
  ev("e02", "o1", "accepted", 110),
  ev("e03", "o1", "confirmed", 120),

  ev("e04", "o2", "paid", 200),
  ev("e05", "o2", "accepted", 210),
  ev("e06", "o2", "released", 220),

  ev("e07", "o3", "paid", 300),
  ev("e08", "o3", "accepted", 310),
  ev("e09", "o3", "refunded", 320),
  ev("e10", "o3", "refunded", 330),
  ev("e11", "o3", "released", 340),

  ev("e12", "o4", "paid", 400),
  ev("e13", "o4", "refunded", 410),

  ev("e14", "o5", "paid", 500),
  ev("e15", "o5", "accepted", 510), // fixture has 4 accepted total
  ev("e16", "o5", "reclaimed", 520),
];

function collectAllKeys(obj: unknown, out = new Set<string>()): Set<string> {
  if (obj && typeof obj === "object") {
    if (Array.isArray(obj)) {
      for (const item of obj) collectAllKeys(item, out);
    } else {
      for (const [k, v] of Object.entries(obj)) {
        out.add(k);
        collectAllKeys(v, out);
      }
    }
  }
  return out;
}

describe("buildSellerRecord", () => {
  it("throws when contractIds is empty", () => {
    expect(() => buildSellerRecord(SELLER, [], [], { contractIds: [] })).toThrow(
      "at least one contractId",
    );
  });

  it("computes exact counts and source lists for the fixture history", () => {
    const rec = buildSellerRecord(SELLER, FIXTURE_ORDERS, FIXTURE_EVENTS, {
      contractIds: [CONTRACT],
    });

    expect(rec.paid.count).toBe(5);
    expect(rec.accepted.count).toBe(4);
    expect(rec.released.count).toBe(3);
    expect(rec.refunded.count).toBe(2);
    expect(rec.refunded.sources).toHaveLength(3); // o3 has 2 partial refunds + o4 has 1
    expect(rec.refundedInFull.count).toBe(1);
    // o1 was confirmed by its buyer; o2 and o3 were released by the window.
    expect(rec.confirmedByBuyer.sources.map((s) => s.orderId)).toEqual(["o1"]);
    expect(rec.reclaimed.count).toBe(1);
    expect(rec.open).toBe(0);
    expect(rec.firstAt).toBe(100);
    expect(rec.lastAt).toBe(520);
    expect(rec.complete).toBe(true);
  });

  it("ignores events from another seller or another contract", () => {
    const extraEvents = [
      ev("e90", "o1", "paid", 900, { seller: OTHER_SELLER }),
      ev("e91", "o1", "refunded", 910, { contractId: OTHER_CONTRACT }),
    ];
    const baseline = buildSellerRecord(SELLER, FIXTURE_ORDERS, FIXTURE_EVENTS, {
      contractIds: [CONTRACT],
    });
    const withNoise = buildSellerRecord(
      SELLER,
      FIXTURE_ORDERS,
      [...FIXTURE_EVENTS, ...extraEvents],
      { contractIds: [CONTRACT] },
    );
    expect(withNoise).toEqual(baseline);
  });

  it("ignores direct-on-contract orders where linkId is null", () => {
    const orders: SellerRecordOrderInput[] = [
      ...FIXTURE_ORDERS,
      { orderId: "direct_1", contractId: CONTRACT, linkId: null, seller: SELLER, state: "reclaimed" },
    ];
    const events: SellerRecordEventInput[] = [
      ...FIXTURE_EVENTS,
      ev("e99", "direct_1", "paid", 600),
      ev("e100", "direct_1", "reclaimed", 610),
    ];
    const baseline = buildSellerRecord(SELLER, FIXTURE_ORDERS, FIXTURE_EVENTS, {
      contractIds: [CONTRACT],
    });
    const withDirect = buildSellerRecord(SELLER, orders, events, { contractIds: [CONTRACT] });
    expect(withDirect).toEqual(baseline);
  });

  it("marks complete=false when gaps are non-empty", () => {
    const rec = buildSellerRecord(SELLER, FIXTURE_ORDERS, FIXTURE_EVENTS, {
      contractIds: [CONTRACT],
      gaps: [{ fromLedger: 250, toLedger: 280 }],
    });
    expect(rec.complete).toBe(false);
    expect(rec.gaps).toEqual([{ fromLedger: 250, toLedger: 280 }]);
  });

  it("never contains buyer, amount, score, or rating keys", () => {
    const rec = buildSellerRecord(SELLER, FIXTURE_ORDERS, FIXTURE_EVENTS, {
      contractIds: [CONTRACT],
    });
    const keys = collectAllKeys(rec);
    for (const forbidden of ["buyer", "amount", "score", "rating"]) {
      expect(keys.has(forbidden)).toBe(false);
    }
  });

  it("is invariant to input shuffling and duplicate events", () => {
    const baseline = buildSellerRecord(SELLER, FIXTURE_ORDERS, FIXTURE_EVENTS, {
      contractIds: [CONTRACT],
    });

    fc.assert(
      fc.property(
        fc.shuffledSubarray(FIXTURE_EVENTS, { minLength: FIXTURE_EVENTS.length }),
        fc.array(fc.constantFrom(...FIXTURE_EVENTS), { maxLength: 10 }),
        (shuffled, duplicates) => {
          const rec = buildSellerRecord(SELLER, FIXTURE_ORDERS, [...shuffled, ...duplicates], {
            contractIds: [CONTRACT],
          });
          expect(rec).toEqual(baseline);
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe("buildSellerRecord filtering", () => {
  it("ignores orders of another seller or contract, and endings the order did not reach", () => {
    const orders: SellerRecordOrderInput[] = [
      { orderId: "a", contractId: CONTRACT, linkId: "l", seller: OTHER_SELLER, state: "held" },
      { orderId: "b", contractId: OTHER_CONTRACT, linkId: "l", seller: SELLER, state: "held" },
      { orderId: "c", contractId: CONTRACT, linkId: "l", seller: SELLER, state: "held" },
    ];
    const events = [
      ev("2", "c", "released", 20),
      ev("1", "c", "paid", 30),
      ev("3", "c", "reclaimed", 10),
      ev("4", "c", "refunded", 40),
      ev("1", "a", "paid", 1),
    ];
    const rec = buildSellerRecord(SELLER, orders, events, { contractIds: [CONTRACT] });
    expect([rec.paid.count, rec.released.count, rec.reclaimed.count]).toEqual([1, 0, 0]);
    expect([rec.refunded.count, rec.refundedInFull.count, rec.open]).toEqual([1, 0, 1]);
    expect([rec.firstAt, rec.lastAt]).toEqual([10, 40]);
  });

  it("is empty with no history", () => {
    const rec = buildSellerRecord(SELLER, [], [], { contractIds: [CONTRACT] });
    expect([rec.firstAt, rec.lastAt, rec.complete]).toEqual([null, null, true]);
  });
});
