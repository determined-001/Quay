import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  validateLinkProtection,
  type LinkProtectionCandidate,
  type ProtectionBounds,
} from "../src/domain/link-protection";
import { fromStroops, toStroops } from "../src/domain/money";
import {
  XLM,
  type AssetRef,
  type PaymentLink,
} from "../src/domain/payment-link";
import type { CreateLinkInput } from "../src/ports/index";

const USDC: AssetRef = {
  code: "USDC",
  issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
};
const OTHER_USDC: AssetRef = {
  code: "USDC",
  issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

// Mainnet's cap is 50 USDC (500_000_000 stroops). The windows are examples:
// the real ones come from the contract's config() (4.87), never from here.
const BOUNDS: ProtectionBounds = {
  maxAmount: "50",
  minAcceptSecs: 3_600,
  maxAcceptSecs: 7 * 86_400,
  minReleaseSecs: 86_400,
  maxReleaseSecs: 30 * 86_400,
};

const valid: LinkProtectionCandidate = {
  protection: { acceptSecs: 86_400, releaseSecs: 7 * 86_400 },
  amount: "25",
  asset: USDC,
  usdc: USDC,
};

const check = (over: Partial<LinkProtectionCandidate>) =>
  validateLinkProtection({ ...valid, ...over }, BOUNDS);
const windows = (acceptSecs: number, releaseSecs: number) =>
  check({ protection: { acceptSecs, releaseSecs } });

describe("validateLinkProtection", () => {
  it("accepts a USDC link under the cap with both windows inside the bounds", () => {
    expect(check({})).toEqual({ ok: true });
  });

  it("accepts exactly minAcceptSecs and maxAcceptSecs, and refuses one second outside", () => {
    expect(windows(BOUNDS.minAcceptSecs, 86_400)).toEqual({ ok: true });
    expect(windows(BOUNDS.maxAcceptSecs, 86_400)).toEqual({ ok: true });
    expect(windows(BOUNDS.minAcceptSecs - 1, 86_400)).toEqual({
      ok: false,
      reason: "accept_window_out_of_bounds",
    });
    expect(windows(BOUNDS.maxAcceptSecs + 1, 86_400)).toEqual({
      ok: false,
      reason: "accept_window_out_of_bounds",
    });
  });

  it("accepts exactly minReleaseSecs and maxReleaseSecs, and refuses one second outside", () => {
    expect(windows(86_400, BOUNDS.minReleaseSecs)).toEqual({ ok: true });
    expect(windows(86_400, BOUNDS.maxReleaseSecs)).toEqual({ ok: true });
    expect(windows(86_400, BOUNDS.minReleaseSecs - 1)).toEqual({
      ok: false,
      reason: "release_window_out_of_bounds",
    });
    expect(windows(86_400, BOUNDS.maxReleaseSecs + 1)).toEqual({
      ok: false,
      reason: "release_window_out_of_bounds",
    });
  });

  it("accepts an amount equal to the cap and refuses one stroop over", () => {
    expect(toStroops(BOUNDS.maxAmount)).toBe(500_000_000n);
    expect(check({ amount: "50" })).toEqual({ ok: true });
    expect(check({ amount: "50.0000000" })).toEqual({ ok: true });
    expect(check({ amount: "50.0000001" })).toEqual({
      ok: false,
      reason: "amount_above_cap",
    });
  });

  it("compares amounts in stroops, not as strings or floats", () => {
    // "9" > "50" as strings, and 0.1 + 0.2 style float error would misjudge 7-dp edges.
    expect(check({ amount: "9" })).toEqual({ ok: true });
    expect(check({ amount: "49.9999999" })).toEqual({ ok: true });
    expect(
      validateLinkProtection(
        { ...valid, amount: "100" },
        { ...BOUNDS, maxAmount: "99.9999999" },
      ),
    ).toEqual({
      ok: false,
      reason: "amount_above_cap",
    });
  });

  it("refuses XLM, and USDC from a different issuer", () => {
    expect(check({ asset: XLM })).toEqual({
      ok: false,
      reason: "asset_not_supported",
    });
    expect(check({ asset: OTHER_USDC })).toEqual({
      ok: false,
      reason: "asset_not_supported",
    });
    expect(check({ asset: { code: "EURC", issuer: USDC.issuer } })).toEqual({
      ok: false,
      reason: "asset_not_supported",
    });
  });

  it("reports the first failing rule: asset, then amount, then accept, then release", () => {
    const everythingWrong = {
      asset: XLM,
      amount: "51",
      protection: { acceptSecs: 1, releaseSecs: 1 },
    };
    expect(check(everythingWrong)).toEqual({
      ok: false,
      reason: "asset_not_supported",
    });
    expect(check({ ...everythingWrong, asset: USDC })).toEqual({
      ok: false,
      reason: "amount_above_cap",
    });
    expect(check({ ...everythingWrong, asset: USDC, amount: "1" })).toEqual({
      ok: false,
      reason: "accept_window_out_of_bounds",
    });
    expect(
      check({ protection: { acceptSecs: 86_400, releaseSecs: 1 } }),
    ).toEqual({
      ok: false,
      reason: "release_window_out_of_bounds",
    });
  });

  it("agrees with a direct reading of the bounds for any windows and amount", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 40 * 86_400 }),
        fc.integer({ min: 1, max: 40 * 86_400 }),
        fc.bigInt({ min: 1n, max: 600_000_000n }),
        (acceptSecs, releaseSecs, stroops) => {
          const result = check({
            amount: fromStroops(stroops),
            protection: { acceptSecs, releaseSecs },
          });
          const inBounds =
            stroops <= 500_000_000n &&
            acceptSecs >= BOUNDS.minAcceptSecs &&
            acceptSecs <= BOUNDS.maxAcceptSecs &&
            releaseSecs >= BOUNDS.minReleaseSecs &&
            releaseSecs <= BOUNDS.maxReleaseSecs;
          expect(result.ok).toBe(inBounds);
        },
      ),
      { numRuns: 1_000 },
    );
  });
});

describe("a link without protection", () => {
  it("still typechecks as a PaymentLink and a CreateLinkInput, with no protection field", () => {
    const input: CreateLinkInput = {
      id: "l1",
      reference: "r1",
      sellerId: "s1",
      destination: "GDEST",
      muxedId: null,
      title: "t",
      amount: "1",
      asset: USDC,
      expiresAt: null,
    };
    const link: Pick<PaymentLink, "protection"> = {};
    expect(input).not.toHaveProperty("protection");
    expect(link.protection ?? null).toBeNull();
  });
});
