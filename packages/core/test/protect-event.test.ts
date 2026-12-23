import { describe, expect, it } from "vitest";
import {
  applyProtectEvent,
  matchPaidEvent,
  type ProtectEvent,
  reduceProtectEvents,
} from "../src/domain/protect-event";

const asset = { code: "USDC", issuer: "GISSUER" };
const base = {
  contractId: "C",
  ledger: 1,
  txHash: "t",
  orderId: "o",
  seller: "S",
  buyer: "B",
};
const paid: ProtectEvent = {
  ...base,
  id: "1",
  kind: "paid",
  closedAt: 100_000,
  amount: "10",
  remaining: "10",
  acceptDeadline: 200,
};
const accepted: ProtectEvent = {
  ...base,
  id: "2",
  kind: "accepted",
  closedAt: 200_000,
  amount: "0",
  remaining: "10",
  releaseAt: 500,
};
const event = (
  kind: "refunded" | "reclaimed" | "confirmed" | "released",
  id: string,
  seconds: number,
  amount: string,
  remaining: string,
): ProtectEvent => ({ ...base, id, kind, closedAt: seconds * 1000, amount, remaining });

const fold = (...events: ProtectEvent[]) => reduceProtectEvents(events, asset);
const state = (...events: ProtectEvent[]) => fold(...events).orders.get("o")?.state;

describe("applyProtectEvent", () => {
  it("walks an order to release, in any input order and with repeats", () => {
    const released = event("released", "3", 500, "10", "0");
    expect(state(released, accepted, paid, paid)).toBe("released");
  });

  it("handles partial then full refunds", () => {
    const partial = event("refunded", "2", 150, "4", "6");
    expect(state(paid, partial)).toBe("held");
    expect(state(paid, partial, event("refunded", "3", 160, "6", "0"))).toBe("refunded");
  });

  it("ignores a replay without mutating", () => {
    const first = applyProtectEvent(null, paid, asset);
    if (first.kind !== "applied") throw new Error("not applied");
    const copy = { ...first.order };
    expect(applyProtectEvent(first.order, paid, asset)).toEqual({ kind: "ignored", reason: "replay" });
    expect(first.order).toEqual(copy);
  });

  it.each([
    ["unknown_order", [accepted]],
    ["duplicate_order", [paid, { ...paid, id: "2" }]],
    ["seller_mismatch", [paid, { ...accepted, seller: "X" }]],
    ["buyer_mismatch", [paid, { ...accepted, buyer: "X" }]],
    ["contract_mismatch", [paid, { ...accepted, contractId: "X" }]],
    ["outside_window", [paid, { ...accepted, closedAt: 201_000 }]],
    ["outside_window", [paid, event("reclaimed", "2", 200, "10", "0")]],
    ["outside_window", [paid, accepted, event("released", "3", 499, "10", "0")]],
    ["illegal_transition", [paid, event("confirmed", "2", 150, "10", "0")]],
    ["amount_mismatch", [paid, event("refunded", "2", 150, "4", "7")]],
  ])("rejects with %s", (reason, events) => {
    expect(fold(...(events as ProtectEvent[])).rejections.at(-1)?.reason).toBe(reason);
  });
});

describe("applied orders", () => {
  it("tracks each money bucket so the totals still add up", () => {
    const orders = fold(
      paid,
      event("refunded", "2", 150, "4", "6"),
      { ...accepted, id: "3", remaining: "6" },
      event("confirmed", "4", 300, "6", "0"),
    ).orders;
    expect(orders.get("o")).toMatchObject({
      state: "released",
      refundedTotal: "4",
      releasedAmount: "6",
      reclaimedAmount: "0",
      closedAt: 300,
    });
  });

  it("records a reclaim", () => {
    const orders = fold(paid, event("reclaimed", "2", 201, "10", "0")).orders;
    expect(orders.get("o")).toMatchObject({ state: "reclaimed", reclaimedAmount: "10" });
  });

  it.each(["refunded", "reclaimed", "confirmed", "released"] as const)(
    "rejects %s on a finished order",
    (kind) => {
      const done = event("reclaimed", "2", 201, "10", "0");
      const late = event(kind, "3", 600, "10", "0");
      expect(fold(paid, done, late).rejections.at(-1)?.reason).toBe("illegal_transition");
    },
  );
});

describe("matchPaidEvent", () => {
  const candidate = {
    orderId: "o",
    linkId: "L",
    contractId: "C",
    seller: "S",
    amount: "10.0",
    assetCode: "USDC",
  };
  it("links only an exact match", () => {
    expect(matchPaidEvent(paid, candidate)).toBe("L");
    expect(matchPaidEvent(paid, { ...candidate, amount: "9" })).toBeNull();
    expect(matchPaidEvent(paid, { ...candidate, assetCode: "XLM" })).toBeNull();
    expect(matchPaidEvent(paid, null)).toBeNull();
  });
});

describe("applyProtectEvent amount and state checks", () => {
  it.each([
    ["amount_mismatch", [{ ...paid, amount: "0", remaining: "0" }]],
    ["amount_mismatch", [{ ...paid, remaining: "9" }]],
    ["amount_mismatch", [paid, { ...accepted, amount: "1" }]],
    ["amount_mismatch", [paid, event("reclaimed", "2", 201, "9", "0")]],
    ["amount_mismatch", [paid, accepted, event("confirmed", "3", 300, "10", "1")]],
    ["amount_mismatch", [paid, event("refunded", "2", 150, "0", "10")]],
    ["amount_mismatch", [paid, event("refunded", "2", 150, "11", "0")]],
    ["illegal_transition", [paid, accepted, { ...accepted, id: "3" }]],
    ["illegal_transition", [paid, accepted, event("reclaimed", "3", 300, "10", "0")]],
    ["illegal_transition", [paid, event("reclaimed", "2", 201, "10", "0"), event("refunded", "3", 300, "1", "9")]],
  ])("rejects with %s", (reason, events) => {
    expect(fold(...(events as ProtectEvent[])).rejections.at(-1)?.reason).toBe(reason);
  });
});
