import { describe, it, expect } from "vitest";
import {
  PROTECTED_ORDER_STATES,
  assertProtectedTransition,
  canTransitionProtected,
  isProtectedTerminal,
  protectedOrderViolations,
  type ProtectedOrder,
  type ProtectedOrderState,
} from "../src/domain/protected-order";
import { LINK_STATUSES } from "../src/domain/status";
import * as core from "../src/index";

const USDC = {
  code: "USDC",
  issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

function makeOrder(overrides: Partial<ProtectedOrder> = {}): ProtectedOrder {
  return {
    orderId: "a".repeat(64),
    contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    linkId: "lnk_123",
    seller: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    buyer: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB7T",
    asset: USDC,
    amount: "100",
    remaining: "100",
    refundedTotal: "0",
    releasedAmount: "0",
    reclaimedAmount: "0",
    state: "held",
    paidAt: 1_700_000_000,
    acceptDeadline: 1_700_086_400,
    releaseSecs: 604_800,
    acceptedAt: null,
    releaseAt: null,
    closedAt: null,
    lastEventId: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe("protected order state transitions", () => {
  const LEGAL: ReadonlyArray<readonly [ProtectedOrderState, ProtectedOrderState]> = [
    ["held", "held"],
    ["held", "accepted"],
    ["held", "refunded"],
    ["held", "reclaimed"],
    ["accepted", "accepted"],
    ["accepted", "refunded"],
    ["accepted", "released"],
  ];
  const isLegal = (from: ProtectedOrderState, to: ProtectedOrderState) =>
    LEGAL.some(([f, t]) => f === from && t === to);

  it("has exactly the five contract states in order", () => {
    expect([...PROTECTED_ORDER_STATES]).toEqual([
      "held",
      "accepted",
      "refunded",
      "reclaimed",
      "released",
    ]);
  });

  for (const from of PROTECTED_ORDER_STATES) {
    for (const to of PROTECTED_ORDER_STATES) {
      const legal = isLegal(from, to);
      it(`${legal ? "allows" : "forbids"} ${from} -> ${to}`, () => {
        expect(canTransitionProtected(from, to)).toBe(legal);
        if (legal) {
          expect(() => assertProtectedTransition(from, to)).not.toThrow();
        } else {
          expect(() => assertProtectedTransition(from, to)).toThrow(
            `Illegal protected order transition: ${from} -> ${to}`,
          );
        }
      });
    }
  }

  it("explicitly forbids key invalid transitions", () => {
    expect(canTransitionProtected("released", "accepted")).toBe(false);
    expect(canTransitionProtected("reclaimed", "refunded")).toBe(false);
    expect(canTransitionProtected("accepted", "reclaimed")).toBe(false);
    expect(canTransitionProtected("held", "released")).toBe(false);
  });

  it("marks refunded, reclaimed and released as the only terminal states", () => {
    expect(PROTECTED_ORDER_STATES.filter(isProtectedTerminal)).toEqual([
      "refunded",
      "reclaimed",
      "released",
    ]);
    for (const terminal of ["refunded", "reclaimed", "released"] as const) {
      expect(isProtectedTerminal(terminal)).toBe(true);
    }
    expect(isProtectedTerminal("held")).toBe(false);
    expect(isProtectedTerminal("accepted")).toBe(false);
  });

  it("is re-exported from @checkout/core index", () => {
    expect(core.PROTECTED_ORDER_STATES).toEqual(PROTECTED_ORDER_STATES);
    expect(core.canTransitionProtected).toBe(canTransitionProtected);
    expect(core.assertProtectedTransition).toBe(assertProtectedTransition);
    expect(core.isProtectedTerminal).toBe(isProtectedTerminal);
    expect(core.protectedOrderViolations).toBe(protectedOrderViolations);
  });

  it("leaves LINK_STATUSES unchanged", () => {
    expect([...LINK_STATUSES]).toEqual([
      "active",
      "paid",
      "underpaid",
      "expired",
      "cancelled",
      "offramp_pending",
      "offramp_settled",
      "offramp_failed",
    ]);
  });
});

describe("protectedOrderViolations", () => {
  it("returns [] for a valid order in each state", () => {
    const held = makeOrder({ state: "held" });
    const accepted = makeOrder({
      state: "accepted",
      remaining: "75.5",
      refundedTotal: "24.5",
      acceptedAt: 1_700_003_600,
      releaseAt: 1_700_003_600 + 604_800,
    });
    const refunded = makeOrder({
      state: "refunded",
      remaining: "0",
      refundedTotal: "100",
      closedAt: 1_700_010_000,
    });
    const reclaimed = makeOrder({
      state: "reclaimed",
      remaining: "0",
      refundedTotal: "10",
      reclaimedAmount: "90",
      acceptedAt: null,
      closedAt: 1_700_090_000,
    });
    const released = makeOrder({
      state: "released",
      remaining: "0",
      refundedTotal: "20",
      releasedAmount: "80",
      acceptedAt: 1_700_003_600,
      releaseAt: 1_700_003_600 + 604_800,
      closedAt: 1_700_700_000,
    });

    for (const order of [held, accepted, refunded, reclaimed, released]) {
      expect(protectedOrderViolations(order)).toEqual([]);
    }
  });

  it("flags conservation mismatch in stroops", () => {
    const order = makeOrder({
      amount: "10",
      remaining: "6.0000001",
      refundedTotal: "4",
    });
    expect(protectedOrderViolations(order)).toContain(
      "amount must equal remaining + refundedTotal + releasedAmount + reclaimedAmount",
    );
  });

  it("flags non-zero remaining on a terminal state", () => {
    const order = makeOrder({
      state: "refunded",
      remaining: "1",
      refundedTotal: "99",
    });
    expect(protectedOrderViolations(order)).toContain(
      "remaining must be 0 when state is terminal (refunded)",
    );
  });

  it("flags zero remaining on a non-terminal state", () => {
    const order = makeOrder({
      state: "held",
      remaining: "0",
      refundedTotal: "100",
    });
    expect(protectedOrderViolations(order)).toContain(
      "remaining must be greater than 0 when state is non-terminal (held)",
    );
  });

  it("flags refunded order where refundedTotal != amount", () => {
    const order = makeOrder({
      state: "refunded",
      remaining: "0",
      refundedTotal: "80",
      reclaimedAmount: "20",
    });
    expect(protectedOrderViolations(order)).toContain(
      "refunded state requires refundedTotal to equal amount",
    );
  });

  it("flags released order with releasedAmount == 0 or reclaimedAmount != 0", () => {
    const zeroReleased = makeOrder({
      state: "released",
      remaining: "0",
      refundedTotal: "100",
      releasedAmount: "0",
      acceptedAt: 1_700_003_600,
      releaseAt: 1_700_003_600 + 604_800,
    });
    expect(protectedOrderViolations(zeroReleased)).toContain(
      "released state requires releasedAmount > 0",
    );

    const withReclaimed = makeOrder({
      state: "released",
      remaining: "0",
      releasedAmount: "80",
      reclaimedAmount: "20",
      acceptedAt: 1_700_003_600,
      releaseAt: 1_700_003_600 + 604_800,
    });
    expect(protectedOrderViolations(withReclaimed)).toContain(
      "released state requires reclaimedAmount to be 0",
    );
  });

  it("flags reclaimed order with acceptedAt set or releasedAmount != 0", () => {
    const accepted = makeOrder({
      state: "reclaimed",
      remaining: "0",
      reclaimedAmount: "100",
      acceptedAt: 1_700_003_600,
    });
    expect(protectedOrderViolations(accepted)).toContain(
      "reclaimed state requires acceptedAt to be null",
    );

    const withReleased = makeOrder({
      state: "reclaimed",
      remaining: "0",
      reclaimedAmount: "50",
      releasedAmount: "50",
      acceptedAt: null,
    });
    expect(protectedOrderViolations(withReleased)).toContain(
      "reclaimed state requires releasedAmount to be 0",
    );
  });

  it("flags missing acceptedAt/releaseAt on accepted and released orders", () => {
    const acceptedMissing = makeOrder({
      state: "accepted",
      acceptedAt: null,
      releaseAt: null,
    });
    const v = protectedOrderViolations(acceptedMissing);
    expect(v).toContain("accepted state requires acceptedAt to be set");
    expect(v).toContain("accepted state requires releaseAt to be set");
  });

  it("flags mismatched releaseAt when releaseSecs is known", () => {
    const badRelease = makeOrder({
      state: "accepted",
      acceptedAt: 1_700_003_600,
      releaseSecs: 604_800,
      releaseAt: 1_700_003_600 + 604_801,
    });
    expect(protectedOrderViolations(badRelease)).toContain(
      "releaseAt must equal acceptedAt + releaseSecs when releaseSecs is known",
    );
  });

  it("allows releaseSecs to be null on accepted and released orders", () => {
    const ok = makeOrder({
      state: "accepted",
      acceptedAt: 1_700_003_600,
      releaseSecs: null,
      releaseAt: 1_700_100_000,
    });
    expect(protectedOrderViolations(ok)).toEqual([]);
  });

  it("reports invalid decimal amounts instead of throwing", () => {
    const bad = makeOrder({ remaining: "not-a-number" });
    expect(protectedOrderViolations(bad)).toContain(
      'Invalid Stellar amount for remaining: "not-a-number"',
    );
  });
});
