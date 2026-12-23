import { describe, expect, it } from "vitest";
import {
  matchRefundEvent,
  protectedRefundable,
  protectedRefundRoute,
  protectedRefundSummary,
  type RefundableOrder,
  validateProtectedRefundAmount,
} from "../src/domain/protected-refund";

const order: RefundableOrder = { state: "held", remaining: "10", refundedTotal: "2" };
const refund = { amount: "4", status: "prepared", unsignedTxHash: "h1" };

describe("protected refunds", () => {
  it.each([
    ["held", "contract"],
    ["accepted", "contract"],
    ["released", "classic"],
    ["refunded", "none"],
    ["reclaimed", "none"],
  ] as const)("routes %s to %s", (state, route) => {
    expect(protectedRefundRoute({ ...order, state })).toBe(route);
  });

  it("subtracts pending refunds only, never below zero", () => {
    expect(protectedRefundable(order, [refund, { ...refund, status: "failed" }])).toBe("6");
    expect(protectedRefundable(order, [refund, refund, refund])).toBe("0");
    expect(protectedRefundable({ ...order, state: "released" }, [])).toBe("0");
  });

  it("caps a request at what is refundable", () => {
    expect(validateProtectedRefundAmount("6", order, [refund]).ok).toBe(true);
    expect(validateProtectedRefundAmount("6.0000001", order, [refund]).ok).toBe(false);
  });

  it("summarises", () => {
    expect(protectedRefundSummary(order, [refund])).toEqual({
      refundedAmount: "2",
      pendingAmount: "4",
      fullyRefunded: false,
    });
  });

  it("matches a refund event by hash, else calls it external", () => {
    expect(matchRefundEvent([refund], { txHash: "h1" })).toBe(refund);
    expect(matchRefundEvent([refund], { txHash: "other" })).toBe("external");
  });
});
