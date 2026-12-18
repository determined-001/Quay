import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FxRate, Logger, RateSourcePort } from "@checkout/core";
import { IntelRateSource, type IntelRateSourceOptions } from "../src/rates";

/** Issue 3.40 — Stellar Intel as a rate source. No test here touches the network. */

const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`./fixtures/intel/${name}.json`, import.meta.url), "utf8"));

const ONE = fixture("usdc-ngn.moneygram");
const ENTRY = (ONE.rates as Record<string, unknown>[])[0]!;
const ARGS = {
  anchorDomain: "stellar.moneygram.com",
  sourceAsset: { code: "USDC", issuer: null },
  targetCurrency: "NGN",
};
const NOW = 1_800_000_000_000;

const FALLBACK: FxRate = { rate: "1500", source: "static", asOf: NOW, expiresAt: NOW + 1000 };
const fallback = (): RateSourcePort => ({ rate: vi.fn(async () => FALLBACK) });

function respond(body: unknown, init?: ResponseInit) {
  const fetchMock = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), init),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function source(over: Partial<IntelRateSourceOptions> = {}) {
  return new IntelRateSource({ url: "https://intel.example/", targetCurrency: "NGN", now: () => NOW, ...over });
}

afterEach(() => vi.unstubAllGlobals());

describe("IntelRateSource", () => {
  it("quotes target-per-source with an expiry, and says the number is a reference", async () => {
    const fetchMock = respond(ONE);
    await expect(source().rate(ARGS)).resolves.toEqual({
      rate: "1500.25",
      source: "intel",
      asOf: NOW,
      expiresAt: NOW + 60_000,
      reference: {
        source: "sep24-fee",
        referenceSource: "fx",
        referenceDetail: "USDC treated as 1 USD × open.er-api USD→NGN",
      },
      feeUnknown: true,
    });
    expect(fetchMock.mock.calls[0]![0]).toBe("https://intel.example/api/rates/usdc-ngn");
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: "error" });
  });

  it("marks neither flag for a real quote with a published fee", async () => {
    respond({ ...ONE, rates: [{ ...ENTRY, fee: 1.5, source: "sep38", referenceSource: null }] });
    const fx = await source().rate(ARGS);
    expect(fx.reference).toBeUndefined();
    expect(fx.feeUnknown).toBeUndefined();
  });

  it("takes Intel's winner when it is allowed, else the best allowed rate", async () => {
    const rates = [
      { ...ENTRY, anchorId: "other", exchangeRate: 1600 },
      { ...ENTRY, anchorId: "low", exchangeRate: 1400 },
      { ...ENTRY, anchorId: "high", exchangeRate: 1450 },
      { ...ENTRY, anchorId: "unquoted", exchangeRate: null },
    ];
    const allowedAnchorIds = () => ["low", "high", "unquoted"];
    respond({ ...ONE, rates, bestRateId: "low" });
    expect((await source({ allowedAnchorIds }).rate(ARGS)).rate).toBe("1400");
    respond({ ...ONE, rates, bestRateId: "other" });
    expect((await source({ allowedAnchorIds }).rate(ARGS)).rate).toBe("1450");
  });

  it("by default lets only the anchor being cashed out through win", async () => {
    respond({
      ...ONE,
      rates: [{ ...ENTRY, anchorId: "cowrie", exchangeRate: 1700 }, ENTRY],
      bestRateId: "cowrie",
    });
    expect((await source().rate(ARGS)).rate).toBe("1500.25");
  });

  it("uses a rate while other anchors are still pending or have failed", async () => {
    respond({ ...ONE, pending: ["cowrie"], errors: [{ anchorId: "anclap", reason: "timeout" }] });
    expect((await source().rate(ARGS)).rate).toBe("1500.25");
  });

  it("does not call Intel for an anchor it has no id for", async () => {
    const fetchMock = respond(ONE);
    const fx = await source({ fallback: fallback() }).rate({ ...ARGS, anchorDomain: "anchor.example" });
    expect(fx).toBe(FALLBACK);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["the live empty response", fixture("usdc-ngn.live-empty")],
    ["an empty bestRateId", { ...ONE, bestRateId: "" }],
    ["empty rates", { ...ONE, rates: [] }],
    ["a null exchangeRate", { ...ONE, rates: [{ ...ENTRY, exchangeRate: null }] }],
    ["a zero exchangeRate", { ...ONE, rates: [{ ...ENTRY, exchangeRate: 0 }] }],
    ["another corridor", { ...ONE, corridorId: "usdc-kes" }],
    ["a string rate", { ...ONE, rates: [{ ...ENTRY, exchangeRate: "1500" }] }],
    ["malformed JSON", "{not json"],
    ["an oversized body", " ".repeat(70_000)],
  ])("falls back on %s, and refuses when there is no fallback", async (_name, body) => {
    respond(body);
    await expect(source({ fallback: fallback() }).rate(ARGS)).resolves.toBe(FALLBACK);
    respond(body);
    await expect(source().rate(ARGS)).rejects.toMatchObject({ name: "RateUnavailableError", source: "intel" });
  });

  it("falls back and logs when Intel errors or times out", async () => {
    const warn = vi.fn();
    const logger = { warn } as unknown as Logger;
    respond("nope", { status: 503 });
    await expect(source({ fallback: fallback(), logger }).rate(ARGS)).resolves.toBe(FALLBACK);

    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")))),
      ),
    );
    await expect(source({ fallback: fallback(), logger, timeoutMs: 10 }).rate(ARGS)).resolves.toBe(FALLBACK);

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]![0]).toMatchObject({ event: "offramp.rate.intel_unavailable", fallback: true });
  });

  it("refuses a currency it is not configured for, without falling back", async () => {
    respond(ONE);
    await expect(source({ fallback: fallback() }).rate({ ...ARGS, targetCurrency: "KES" })).rejects.toThrow(
      /configured for NGN/,
    );
  });

  it("is https only and honours the SSRF guard", async () => {
    expect(() => source({ url: "http://intel.example" })).toThrow(/must be https/);
    expect(() => source({ url: "not a url" })).toThrow(/not a valid URL/);
    const guarded = source({ guard: async () => ({ ok: false, reason: "private address" }) });
    await expect(guarded.assertConfigured()).rejects.toThrow(/SSRF guard: private address/);
  });
});
