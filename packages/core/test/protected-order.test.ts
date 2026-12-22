import { describe, expect, it } from "vitest";
import {
  PROTECTED_ORDER_STATES,
  assertProtectedTransition,
  canTransitionProtected,
  isProtectedTerminal,
  protectedOrderViolations,
  type ProtectedOrder,
} from "../src/domain/protected-order";

function order(state: ProtectedOrder["state"] = "held"): ProtectedOrder {
  return {
    orderId: "a".repeat(64),
    contractId: "CPROTECT",
    linkId: null,
    seller: "GSELLER",
    buyer: "GBUYER",
    asset: { code: "USDC", issuer: "GISSUER" },
    amount: "10",
    remaining: state === "held" || state === "accepted" ? "10" : "0",
    refundedTotal: state === "refunded" ? "10" : "0",
    releasedAmount: state === "released" ? "10" : "0",
    reclaimedAmount: state === "reclaimed" ? "10" : "0",
    state,
    paidAt: 1700000000,
    acceptDeadline: 1700003600,
    releaseSecs: state === "accepted" || state === "released" ? 7200 : null,
    acceptedAt: state === "accepted" || state === "released" ? 1700003600 : null,
    releaseAt: state === "accepted" || state === "released" ? 1700010800 : null,
    closedAt: state === "held" ? null : 1700010800,
    lastEventId: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
  };
}

describe("protected order domain", () => {
  it("has the expected states and terminal states", () => {
    expect(PROTECTED_ORDER_STATES).toEqual(["held", "accepted", "refunded", "reclaimed", "released"]);
    expect(isProtectedTerminal("refunded")).toBe(true);
    expect(isProtectedTerminal("reclaimed")).toBe(true);
    expect(isProtectedTerminal("released")).toBe(true);
  });

  it("allows and rejects transitions", () => {
    expect(canTransitionProtected("held", "accepted")).toBe(true);
    expect(canTransitionProtected("held", "held")).toBe(true);
    expect(canTransitionProtected("held", "released")).toBe(false);
    expect(canTransitionProtected("accepted", "released")).toBe(true);
    expect(canTransitionProtected("accepted", "reclaimed")).toBe(false);
    expect(canTransitionProtected("released", "accepted")).toBe(false);
    expect(() => assertProtectedTransition("held", "accepted")).not.toThrow();
    expect(() => assertProtectedTransition("released", "accepted")).toThrow(
      "Illegal protected order transition: released -> accepted",
    );
  });

  it("accepts valid orders in every state", () => {
    for (const state of PROTECTED_ORDER_STATES) {
      expect(protectedOrderViolations(order(state))).toEqual([]);
    }
  });

  it("reports invariant violations", () => {
    expect(protectedOrderViolations({ ...order("held"), remaining: "9" })).toContain("amount_conservation");
    expect(protectedOrderViolations({ ...order("held"), remaining: "0" })).toContain("terminal_remaining");
    expect(protectedOrderViolations({ ...order("refunded"), refundedTotal: "9" })).toContain("refunded_total");
    expect(protectedOrderViolations({ ...order("released"), releasedAmount: "0" })).toContain("released_amount");
    expect(protectedOrderViolations({ ...order("reclaimed"), acceptedAt: 1700003600 })).toContain("reclaimed_amount");
    expect(protectedOrderViolations({ ...order("accepted"), releaseAt: null })).toContain("accepted_release_times");
    expect(protectedOrderViolations({ ...order("accepted"), releaseAt: 1700003600 })).toContain("release_window");
    expect(protectedOrderViolations({ ...order("held"), amount: "bad" })).toContain("invalid_amount");
  });
});
