import { describe, expect, it } from "vitest";
import {
  applyProtectEvent,
  matchPaidEvent,
  reduceProtectEvents,
  type ProtectEvent,
} from "../src/domain/protect-event";
import type { ProtectedOrder } from "../src/domain/protected-order";

const asset = { code: "USDC", issuer: "GISSUER" };

function paid(overrides: Partial<Extract<ProtectEvent, { kind: "paid" }>> = {}):
  Extract<ProtectEvent, { kind: "paid" }> {
  return {
    kind: "paid",
    id: "00000000000000000001",
    contractId: "CPROTECT",
    ledger: 100,
    closedAt: 1700000000000,
    txHash: "TX1",
    orderId: "a".repeat(64),
    seller: "GSELLER",
    buyer: "GBUYER",
    amount: "10",
    remaining: "10",
    acceptDeadline: 1700003600,
    asset,
    ...overrides,
  };
}

function order(): ProtectedOrder {
  return {
    orderId: "a".repeat(64),
    contractId: "CPROTECT",
    linkId: null,
    seller: "GSELLER",
    buyer: "GBUYER",
    asset,
    amount: "10",
    remaining: "10",
    refundedTotal: "0",
    releasedAmount: "0",
    reclaimedAmount: "0",
    state: "held",
    paidAt: 1700000000,
    acceptDeadline: 1700003600,
    releaseSecs: null,
    acceptedAt: null,
    releaseAt: null,
    closedAt: null,
    lastEventId: "00000000000000000001",
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
  };
}

function event(kind: "accepted" | "refunded" | "reclaimed" | "confirmed" | "released",
  overrides: Record<string, unknown> = {}): ProtectEvent {
  return {
    kind,
    id: "00000000000000000002",
    contractId: "CPROTECT",
    ledger: 101,
    closedAt: 1700000100000,
    txHash: "TX2",
    orderId: "a".repeat(64),
    seller: "GSELLER",
    buyer: "GBUYER",
    amount: kind === "refunded" ? "2" : kind === "accepted" ? "0" : "10",
    remaining: kind === "accepted" ? "10" : kind === "refunded" ? "8" : "0",
    ...(kind === "accepted" ? { releaseAt: 1700007300 } : {}),
    ...overrides,
  } as ProtectEvent;
}

describe("protect event reducer", () => {
  it("creates and replays paid events", () => {
    const paidEvent = paid();
    expect(applyProtectEvent(null, paidEvent).kind).toBe("applied");
    expect(applyProtectEvent({
      ...order(),
      lastEventId: "00000000000000000000",
    }, paidEvent)).toEqual({
      kind: "rejected",
      reason: "duplicate_order",
    });
    const existing = { ...order(), lastEventId: "00000000000000000003" };
    expect(applyProtectEvent(existing, paidEvent)).toEqual({
      kind: "ignored",
      reason: "replay",
    });
  });

  it("rejects paid event amounts and unknown orders", () => {
    expect(applyProtectEvent(null, paid({ remaining: "9" }))).toEqual({
      kind: "rejected",
      reason: "amount_mismatch",
    });
    expect(applyProtectEvent(null, paid({ amount: "bad" }))).toEqual({
      kind: "rejected",
      reason: "amount_mismatch",
    });
    expect(applyProtectEvent(null, event("confirmed"))).toEqual({
      kind: "rejected",
      reason: "unknown_order",
    });
  });

  it("validates contract, seller and buyer mismatches", () => {
    expect(applyProtectEvent(order(), event("accepted", { contractId: "COTHER" }))).toEqual({
      kind: "rejected",
      reason: "contract_mismatch",
    });
    expect(applyProtectEvent(order(), event("accepted", { seller: "OTHER" }))).toEqual({
      kind: "rejected",
      reason: "seller_mismatch",
    });
    expect(applyProtectEvent(order(), event("accepted", { buyer: "OTHER" }))).toEqual({
      kind: "rejected",
      reason: "buyer_mismatch",
    });
  });

  it("applies accepted and rejects deadlines and illegal states", () => {
    const accepted = applyProtectEvent(order(), event("accepted"));
    expect(accepted.kind).toBe("applied");
    if (accepted.kind === "applied") {
      expect(accepted.order.state).toBe("accepted");
      expect(accepted.order.acceptedAt).toBe(1700000100);
    }
    expect(applyProtectEvent(order(), event("accepted", {
      closedAt: (1700003601) * 1000,
    }))).toEqual({ kind: "rejected", reason: "outside_window" });
    expect(applyProtectEvent({ ...order(), state: "accepted" }, event("accepted"))).toEqual({
      kind: "rejected",
      reason: "illegal_transition",
    });
  });

  it("applies partial refund and rejects mismatches", () => {
    const result = applyProtectEvent(order(), event("refunded"));
    expect(result.kind).toBe("applied");
    if (result.kind === "applied") {
      expect(result.order.remaining).toBe("8");
      expect(result.order.refundedTotal).toBe("2");
    }
    expect(applyProtectEvent(order(), event("refunded", { amount: "11" }))).toEqual({
      kind: "rejected",
      reason: "amount_mismatch",
    });
    expect(applyProtectEvent(order(), event("refunded", { remaining: "7" }))).toEqual({
      kind: "rejected",
      reason: "amount_mismatch",
    });
  });

  it("handles reclaim and release boundaries", () => {
    expect(applyProtectEvent(order(), event("reclaimed", {
      closedAt: 1700003600000,
    }))).toEqual({ kind: "rejected", reason: "outside_window" });
    const reclaimed = applyProtectEvent(order(), event("reclaimed", {
      closedAt: 1700003601000,
      amount: "10",
      remaining: "0",
    }));
    expect(reclaimed.kind).toBe("applied");

    const accepted = { ...order(), state: "accepted" as const, releaseAt: 1700007200 };
    expect(applyProtectEvent(accepted, event("released", {
      closedAt: 1700007199000,
    }))).toEqual({ kind: "rejected", reason: "outside_window" });
    expect(applyProtectEvent(accepted, event("released", {
      closedAt: 1700007200000,
    })).kind).toBe("applied");
  });

  it("rejects illegal terminal transitions and applies confirmation", () => {
    expect(applyProtectEvent(order(), event("confirmed"))).toEqual({
      kind: "rejected",
      reason: "illegal_transition",
    });
    expect(applyProtectEvent(order(), event("refunded", { amount: "bad" }))).toEqual({
      kind: "rejected",
      reason: "amount_mismatch",
    });
    const accepted = { ...order(), state: "accepted" as const, releaseAt: 1700007200 };
    expect(applyProtectEvent(accepted, event("confirmed")).kind).toBe("applied");
  });

  it("matches paid events exactly and reduces sorted events", () => {
    const paidEvent = paid();
    const candidate = {
      orderId: paidEvent.orderId,
      contractId: paidEvent.contractId,
      seller: paidEvent.seller,
      amount: paidEvent.amount,
      asset,
      linkId: "link-1",
    };
    expect(matchPaidEvent(paidEvent, candidate)).toBe("link-1");
    expect(matchPaidEvent(paidEvent, { ...candidate, amount: "9" })).toBeNull();
    expect(matchPaidEvent(paidEvent, { ...candidate, asset: { code: "XLM", issuer: null } })).toBeNull();
    expect(matchPaidEvent(paidEvent, null)).toBeNull();

    const reduced = reduceProtectEvents([paidEvent]);
    expect(reduced.orders.get(paidEvent.orderId)?.state).toBe("held");
    expect(reduceProtectEvents([paidEvent, paidEvent]).rejections).toEqual([]);
  });

  it("covers remaining event and reducer branches", () => {
    const paidWithoutAsset = paid();
    delete (paidWithoutAsset as Partial<typeof paidWithoutAsset>).asset;
    const created = applyProtectEvent(null, paidWithoutAsset);
    expect(created.kind).toBe("applied");

    expect(applyProtectEvent(order(), event("accepted", {
      remaining: "9",
    }))).toEqual({ kind: "rejected", reason: "amount_mismatch" });
    expect(applyProtectEvent(order(), event("accepted", {
      amount: "1",
    }))).toEqual({ kind: "rejected", reason: "amount_mismatch" });

    expect(applyProtectEvent({ ...order(), state: "refunded" }, event("refunded"))).toEqual({
      kind: "rejected",
      reason: "illegal_transition",
    });
    expect(applyProtectEvent({ ...order(), state: "refunded" }, event("reclaimed"))).toEqual({
      kind: "rejected",
      reason: "illegal_transition",
    });

    expect(applyProtectEvent(order(), event("reclaimed", {
      closedAt: 1700003601000,
      remaining: "1",
      amount: "10",
    }))).toEqual({ kind: "rejected", reason: "amount_mismatch" });

    const accepted = { ...order(), state: "accepted" as const, releaseAt: 1700007200 };
    expect(applyProtectEvent(accepted, event("confirmed", {
      remaining: "1",
    }))).toEqual({ kind: "rejected", reason: "amount_mismatch" });
    expect(applyProtectEvent(accepted, event("released", {
      remaining: "1",
      closedAt: 1700007200000,
    }))).toEqual({ kind: "rejected", reason: "amount_mismatch" });

    const reduced = reduceProtectEvents([event("confirmed")]);
    expect(reduced.orders.size).toBe(0);
    expect(reduced.rejections).toHaveLength(1);
  });
});
