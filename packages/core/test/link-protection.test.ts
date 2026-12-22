import { describe, expect, it } from "vitest";
import { validateLinkProtection } from "../src/domain/link-protection";
import type { AssetRef } from "../src/domain/payment-link";

const usdc: AssetRef = { code: "USDC", issuer: "GISSUER" };
const bounds = {
  maxAmount: "50",
  minAcceptSecs: 60,
  maxAcceptSecs: 3600,
  minReleaseSecs: 120,
  maxReleaseSecs: 7200,
};

describe("validateLinkProtection", () => {
  it("accepts plain links and valid boundaries", () => {
    expect(validateLinkProtection({
      protection: null, amount: "50", asset: usdc, usdc,
    }, bounds)).toEqual({ ok: true });
    expect(validateLinkProtection({
      protection: { acceptSecs: 60, releaseSecs: 120 },
      amount: "50",
      asset: usdc,
      usdc,
    }, bounds)).toEqual({ ok: true });
  });

  it("rejects unsupported assets and cap violations", () => {
    expect(validateLinkProtection({
      protection: { acceptSecs: 60, releaseSecs: 120 },
      amount: "10",
      asset: { code: "XLM", issuer: null },
      usdc,
    }, bounds)).toEqual({ ok: false, reason: "asset_not_supported" });
    expect(validateLinkProtection({
      protection: { acceptSecs: 60, releaseSecs: 120 },
      amount: "50.0000001",
      asset: usdc,
      usdc,
    }, bounds)).toEqual({ ok: false, reason: "amount_above_cap" });
  });

  it("rejects windows outside contract bounds", () => {
    expect(validateLinkProtection({
      protection: { acceptSecs: 59, releaseSecs: 120 },
      amount: "10", asset: usdc, usdc,
    }, bounds)).toEqual({ ok: false, reason: "accept_window_out_of_bounds" });
    expect(validateLinkProtection({
      protection: { acceptSecs: 3601, releaseSecs: 120 },
      amount: "10", asset: usdc, usdc,
    }, bounds)).toEqual({ ok: false, reason: "accept_window_out_of_bounds" });
    expect(validateLinkProtection({
      protection: { acceptSecs: 60, releaseSecs: 119 },
      amount: "10", asset: usdc, usdc,
    }, bounds)).toEqual({ ok: false, reason: "release_window_out_of_bounds" });
    expect(validateLinkProtection({
      protection: { acceptSecs: 60, releaseSecs: 7201 },
      amount: "10", asset: usdc, usdc,
    }, bounds)).toEqual({ ok: false, reason: "release_window_out_of_bounds" });
  });
});
