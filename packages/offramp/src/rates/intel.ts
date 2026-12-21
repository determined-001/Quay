// A rate read from Stellar Intel's rate comparison (issue 3.40).
//
// Intel is a third party and its numbers are often a market reference rather
// than a quote, so this source is deliberately narrow:
//
//   - It only reads `GET /api/rates/{corridor}`. Nothing is ever submitted to
//     Intel and no seller token goes near it.
//   - Only an anchor this deployment cashes out through can win.
//   - It is never a hard dependency: any failure hands over to the configured
//     fallback source, and only refuses when there is none.

import { NOOP_LOGGER, type AssetRef, type FxRate, type Logger, type RateSourcePort } from "@checkout/core";
import { z } from "zod";
import { readBoundedText, RateUnavailableError } from "./shared";

/** Anchor home domain → the `anchorId` Intel uses for it. */
export const INTEL_ANCHOR_IDS: Readonly<Record<string, string>> = {
  "stellar.moneygram.com": "moneygram",
  "cowrie.exchange": "cowrie",
  "anclap.com": "anclap",
};

const text = z.string().max(200);

const entrySchema = z.object({
  anchorId: text,
  /** TARGET units per 1 source unit, the same direction as {@link FxRate.rate}. */
  exchangeRate: z.number().nullable(),
  fee: z.number().nullable(),
  source: text.optional(),
  referenceSource: text.nullish(),
  referenceDetail: text.nullish(),
});

const responseSchema = z.object({
  corridorId: text,
  rates: z.array(entrySchema).max(100),
  bestRateId: text,
});

type Entry = z.infer<typeof entrySchema>;

export interface IntelRateSourceOptions {
  /** https:// base URL of the Intel deployment. */
  url: string;
  targetCurrency: string;
  /** Used when Intel cannot produce a rate for an allowed anchor. */
  fallback?: RateSourcePort | null;
  /**
   * Intel anchor ids that may win for a quote on `anchorDomain`. Defaults to
   * that anchor alone: cash-out goes to it, so another anchor's rate would be
   * a price the seller cannot get.
   */
  allowedAnchorIds?: (anchorDomain: string) => string[];
  /** SSRF guard, run once by {@link IntelRateSource.assertConfigured}. */
  guard?: (url: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
  timeoutMs?: number;
  maxBodyBytes?: number;
  /** How long a quote from this source stands, in ms. */
  ttlMs?: number;
  logger?: Logger;
  now?: () => number;
}

export class IntelRateSource implements RateSourcePort {
  private readonly base: string;
  private readonly now: () => number;

  constructor(private readonly opts: IntelRateSourceOptions) {
    let parsed: URL;
    try {
      parsed = new URL(opts.url);
    } catch {
      // Not echoed: a configured URL can carry credentials.
      throw new RateUnavailableError("intel", "OFFRAMP_INTEL_URL is not a valid URL");
    }
    if (parsed.protocol !== "https:") {
      throw new RateUnavailableError("intel", `OFFRAMP_INTEL_URL must be https:// (got ${parsed.protocol})`);
    }
    this.base = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
    this.now = opts.now ?? Date.now;
  }

  /** Run the SSRF guard. Call once at boot; throws on a rejected URL. */
  async assertConfigured(): Promise<void> {
    if (!this.opts.guard) return;
    const result = await this.opts.guard(this.opts.url);
    if (!result.ok) {
      throw new RateUnavailableError(
        "intel",
        `OFFRAMP_INTEL_URL host ${new URL(this.opts.url).host} rejected by the SSRF guard: ${result.reason}`,
      );
    }
  }

  async rate(input: { anchorDomain: string; sourceAsset: AssetRef; targetCurrency: string }): Promise<FxRate> {
    // Outside the fallback on purpose: a wrong currency is a caller error, not Intel being down.
    if (input.targetCurrency.toUpperCase() !== this.opts.targetCurrency.toUpperCase()) {
      throw new RateUnavailableError(
        "intel",
        `rate source is configured for ${this.opts.targetCurrency}, not ${input.targetCurrency}`,
      );
    }
    try {
      return await this.fromIntel(input);
    } catch (err) {
      const reason = err instanceof RateUnavailableError ? err.message : "unexpected error";
      (this.opts.logger ?? NOOP_LOGGER).warn(
        {
          event: "offramp.rate.intel_unavailable",
          anchor: input.anchorDomain,
          reason,
          fallback: Boolean(this.opts.fallback),
        },
        "no usable rate from Intel",
      );
      if (this.opts.fallback) return this.opts.fallback.rate(input);
      throw err;
    }
  }

  private async fromIntel(input: { anchorDomain: string; sourceAsset: AssetRef; targetCurrency: string }): Promise<FxRate> {
    const allowed = this.opts.allowedAnchorIds?.(input.anchorDomain) ?? defaultAllowed(input.anchorDomain);
    // Nothing Intel could say would be usable, so do not call it.
    if (allowed.length === 0) throw refuse(`Intel has no id for anchor ${input.anchorDomain}`);

    const corridor = `${input.sourceAsset.code}-${input.targetCurrency}`.toLowerCase();
    const body = await this.fetchRates(corridor);
    if (body.corridorId !== corridor) throw refuse("Intel answered for a different corridor");
    if (body.bestRateId === "" || body.rates.length === 0) throw refuse(`Intel has no rate for ${corridor}`);

    const entry = pick(body.rates, body.bestRateId, allowed);
    const exchangeRate = entry?.exchangeRate;
    if (!entry || typeof exchangeRate !== "number" || !Number.isFinite(exchangeRate) || exchangeRate <= 0) {
      throw refuse(`Intel has no numeric rate from an allowed anchor for ${corridor}`);
    }

    const now = this.now();
    return {
      rate: String(exchangeRate),
      source: "intel",
      asOf: now,
      expiresAt: now + (this.opts.ttlMs ?? 60_000),
      ...(entry.referenceSource
        ? {
            reference: {
              source: entry.source ?? "",
              referenceSource: entry.referenceSource,
              referenceDetail: entry.referenceDetail ?? "",
            },
          }
        : {}),
      ...(entry.fee === null ? { feeUnknown: true } : {}),
    };
  }

  private async fetchRates(corridor: string): Promise<z.infer<typeof responseSchema>> {
    let res: Response;
    try {
      res = await fetch(`${this.base}/api/rates/${encodeURIComponent(corridor)}`, {
        headers: { accept: "application/json" },
        // The guard checked the configured host only.
        redirect: "error",
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 5_000),
      });
    } catch {
      throw refuse("Intel could not be reached (timeout, redirect, or network error)");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw refuse(`Intel returned HTTP ${res.status}`);
    }
    let raw: string | null;
    try {
      raw = await readBoundedText(res, this.opts.maxBodyBytes ?? 64 * 1024);
    } catch {
      throw refuse("Intel's response could not be read");
    }
    if (raw === null) throw refuse("Intel's response is too large");
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw refuse("Intel did not return valid JSON");
    }
    const parsed = responseSchema.safeParse(json);
    if (!parsed.success) throw refuse("Intel's response has an unexpected shape");
    return parsed.data;
  }
}

function refuse(message: string): RateUnavailableError {
  return new RateUnavailableError("intel", message);
}

function defaultAllowed(anchorDomain: string): string[] {
  const id = INTEL_ANCHOR_IDS[anchorDomain];
  return id ? [id] : [];
}

/** Intel's winner when it is allowed, otherwise the highest rate among the allowed entries. */
function pick(rates: Entry[], bestRateId: string, allowed: string[]): Entry | undefined {
  if (allowed.includes(bestRateId)) return rates.find((r) => r.anchorId === bestRateId);
  return rates
    .filter((r) => allowed.includes(r.anchorId) && r.exchangeRate !== null)
    .sort((a, b) => b.exchangeRate! - a.exchangeRate!)[0];
}
