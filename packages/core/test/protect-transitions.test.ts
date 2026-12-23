import { describe, expect, it } from "vitest";
import {
  applyProtectEvent,
  matchPaidEvent,
  type ProtectOrderEvent,
  reduceProtectEvents,
} from "../src/domain/protect-transitions";

const base = {
  contractId: "C",
  ledger: 1,
  txHash: "t",
  orderId: "o",
  seller: "S",
  buyer: "B",
};
const paid: ProtectOrderEvent = {
  ...base,
  id: "1",
  kind: "paid",
  closedAt: 100_000,
  amount: "10",
  remaining: "10",
  acceptDeadline: 200,
};
const accepted: ProtectOrderEvent = {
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
): ProtectOrderEvent => ({ ...base, id, kind, closedAt: seconds * 1000, amount, remaining });

const fold = (...events: ProtectOrderEvent[]) => reduceProtectEvents(events);
const state = (...events: ProtectOrderEvent[]) => fold(...events).orders.get("o")?.state;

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
    const first = applyProtectEvent(null, paid);
    if (first.kind !== "applied") throw new Error("not applied");
    const copy = { ...first.order };
    expect(applyProtectEvent(first.order, paid)).toEqual({ kind: "ignored", reason: "replay" });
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
    expect(fold(...(events as ProtectOrderEvent[])).rejections.at(-1)?.reason).toBe(reason);
  });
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
