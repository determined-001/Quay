import { describe, expect, it } from "vitest";
import {
  acceptDeadlineNearPayload,
  computeProtectionWarning,
  effectiveWarningLeadSecs,
  shouldWarnAcceptDeadline,
  type AcceptDeadlineOrderInput,
} from "../src/services/protected-deadline-warning";

const TWO_HOUR_ORDER: AcceptDeadlineOrderInput = {
  orderId: "b".repeat(64),
  linkId: "lnk_1",
  reference: "REF-1",
  amount: "40.00",
  state: "held",
  paidAt: 1_700_000_000,
  acceptDeadline: 1_700_007_200, // +2 hours
  acceptWarnedAt: null,
};

describe("protected-deadline-warning", () => {
  it("caps warning lead at half of a 2-hour accept window (warns at 1 hour, not creation)", () => {
    expect(effectiveWarningLeadSecs(TWO_HOUR_ORDER.paidAt, TWO_HOUR_ORDER.acceptDeadline)).toBe(3_600);
    // At creation: do not warn
    expect(shouldWarnAcceptDeadline(TWO_HOUR_ORDER, 1_700_000_000)).toBe(false);
    // 1 second before 1-hour mark: do not warn
    expect(shouldWarnAcceptDeadline(TWO_HOUR_ORDER, 1_700_003_599)).toBe(false);
    // Exactly at 1-hour mark: warn
    expect(shouldWarnAcceptDeadline(TWO_HOUR_ORDER, 1_700_003_600)).toBe(true);
  });

  it("never warns orders that are already warned, accepted, refunded, or reclaimed", () => {
    expect(shouldWarnAcceptDeadline({ ...TWO_HOUR_ORDER, acceptWarnedAt: 1_700_003_600 }, 1_700_005_000)).toBe(false);
    for (const state of ["accepted", "refunded", "reclaimed", "released"] as const) {
      expect(shouldWarnAcceptDeadline({ ...TWO_HOUR_ORDER, state }, 1_700_005_000)).toBe(false);
      expect(computeProtectionWarning({ ...TWO_HOUR_ORDER, state }, 1_700_005_000)).toBeNull();
    }
  });

  it("computes acceptDeadlineNear and reclaimable flags strictly around acceptDeadline", () => {
    expect(computeProtectionWarning(TWO_HOUR_ORDER, 1_700_003_000)).toEqual({
      orderId: TWO_HOUR_ORDER.orderId,
      acceptDeadlineNear: false,
      reclaimable: false,
    });
    expect(computeProtectionWarning(TWO_HOUR_ORDER, 1_700_007_200)).toEqual({
      orderId: TWO_HOUR_ORDER.orderId,
      acceptDeadlineNear: true,
      reclaimable: false,
    });
    expect(computeProtectionWarning(TWO_HOUR_ORDER, 1_700_007_201)).toEqual({
      orderId: TWO_HOUR_ORDER.orderId,
      acceptDeadlineNear: true,
      reclaimable: true,
    });
  });

  it("builds the order.accept_deadline_near webhook payload", () => {
    const payload = acceptDeadlineNearPayload(TWO_HOUR_ORDER, 1_700_003_600);
    expect(payload).toEqual({
      event: "order.accept_deadline_near",
      data: {
        linkId: "lnk_1",
        reference: "REF-1",
        orderId: TWO_HOUR_ORDER.orderId,
        amount: "40.00",
        acceptDeadline: new Date(1_700_007_200 * 1000).toISOString(),
        secondsLeft: 3_600,
      },
    });
  });
});
