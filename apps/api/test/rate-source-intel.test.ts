import { afterEach, describe, expect, it, vi } from "vitest";
import { createRateSource, type RateSourceConfig } from "../src/services/rate-source";
import { IntelRateSource } from "@checkout/offramp";

/** Issue 3.40 — `OFFRAMP_RATE_SOURCE=intel` configuration. */
const cfg = (over: Partial<RateSourceConfig> = {}): RateSourceConfig => ({
  kind: "intel",
  anchorDomain: "stellar.moneygram.com",
  offramp: "anchor",
  intelUrl: "https://intel.example",
  currency: "NGN",
  resolveQuoteServer: async () => null,
  ...over,
});
const ARGS = {
  anchorDomain: "stellar.moneygram.com",
  sourceAsset: { code: "USDC", issuer: null },
  targetCurrency: "NGN",
};
const down = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("offline");
    }),
  );

afterEach(() => vi.unstubAllGlobals());

describe("createRateSource: intel", () => {
  it("builds the Intel source", async () => {
    expect(await createRateSource(cfg())).toBeInstanceOf(IntelRateSource);
  });

  it("has no default URL", async () => {
    await expect(createRateSource(cfg({ intelUrl: undefined }))).rejects.toThrow(/requires OFFRAMP_INTEL_URL/);
  });

  it("needs a currency", async () => {
    await expect(createRateSource(cfg({ currency: undefined }))).rejects.toThrow(/OFFRAMP_RATE_CURRENCY/);
  });

  it("refuses http and a URL the SSRF guard rejects", async () => {
    await expect(createRateSource(cfg({ intelUrl: "http://intel.example" }))).rejects.toThrow(/must be https/);
    await expect(
      createRateSource(cfg({ guard: async () => ({ ok: false, reason: "private address" }) })),
    ).rejects.toThrow(/private address/);
  });

  it("falls back to the configured static rate when Intel is unreachable", async () => {
    down();
    const source = await createRateSource(cfg({ rate: "1500", rateExpiresAt: "2999-01-01T00:00:00Z" }));
    await expect(source!.rate(ARGS)).resolves.toMatchObject({ rate: "1500", source: "static" });
  });

  it("refuses when Intel is unreachable and nothing else is configured", async () => {
    down();
    const source = await createRateSource(cfg());
    await expect(source!.rate(ARGS)).rejects.toThrow(/could not be reached/);
  });

  it("fails the boot on a half-configured fallback", async () => {
    await expect(createRateSource(cfg({ rate: "1500" }))).rejects.toThrow(/OFFRAMP_RATE_EXPIRES_AT/);
  });
});
