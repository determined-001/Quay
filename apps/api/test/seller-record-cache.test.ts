import { describe, expect, it } from "vitest";
import {
  SELLER_RECORD_CACHE_CONTROL,
  SELLER_RECORD_MAX_ENTRIES,
  SELLER_RECORD_TTL_MS,
  SellerRecordCache,
} from "../src/services/seller-record-cache";

const SELLER_A = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const SELLER_B = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

interface FakeRecord {
  seller: string;
  build: number;
}

/** A cache on a hand-moved clock, and a repository stand-in that counts its builds. */
function setup(options: { maxEntries?: number } = {}) {
  let clock = 1_000_000;
  const cache = new SellerRecordCache<FakeRecord>({ now: () => clock, ...options });
  const builds: string[] = [];
  const buildFor = (seller: string) => async () => {
    builds.push(seller);
    return { seller, build: builds.length };
  };
  return {
    cache,
    builds,
    read: (seller: string) => cache.getOrBuild(seller, buildFor(seller)),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("SellerRecordCache", () => {
  it("builds the record once for two reads within 30 s, and again after", async () => {
    const { builds, read, advance } = setup();

    const first = await read(SELLER_A);
    advance(SELLER_RECORD_TTL_MS - 1);
    const second = await read(SELLER_A);

    expect(builds).toEqual([SELLER_A]);
    expect(second).toBe(first);

    advance(1);
    await read(SELLER_A);
    expect(builds).toEqual([SELLER_A, SELLER_A]);
  });

  it("rebuilds after a new event for the seller, and not for another seller's event", async () => {
    const { cache, builds, read } = setup();
    await read(SELLER_A);
    await read(SELLER_B);

    cache.invalidate(SELLER_B);
    await read(SELLER_A);
    expect(builds).toEqual([SELLER_A, SELLER_B]);

    cache.invalidate(SELLER_A);
    const rebuilt = await read(SELLER_A);
    expect(builds).toEqual([SELLER_A, SELLER_B, SELLER_A]);
    expect(rebuilt.build).toBe(3);
  });

  it("never holds more than 5,000 entries, dropping the oldest when nothing has expired", () => {
    const { cache } = setup();
    for (let i = 0; i < SELLER_RECORD_MAX_ENTRIES + 1_000; i++) {
      cache.set(`G${i}`, { seller: `G${i}`, build: i });
      expect(cache.size).toBeLessThanOrEqual(SELLER_RECORD_MAX_ENTRIES);
    }
    expect(cache.size).toBe(SELLER_RECORD_MAX_ENTRIES);
    expect(cache.get("G0")).toBeUndefined();
    expect(cache.get("G999")).toBeUndefined();
    expect(cache.get("G1000")).toBeDefined();
    expect(cache.get(`G${SELLER_RECORD_MAX_ENTRIES + 999}`)).toBeDefined();
  });

  it("drops expired entries before the oldest fresh one when full", () => {
    const { cache, advance } = setup({ maxEntries: 3 });
    cache.set("old-fresh", { seller: "old-fresh", build: 1 });
    advance(SELLER_RECORD_TTL_MS / 2);
    cache.set("a", { seller: "a", build: 2 });
    cache.set("b", { seller: "b", build: 3 });
    // "old-fresh" is now the oldest. Re-set it so the two others are older, then let those expire.
    advance(SELLER_RECORD_TTL_MS / 2 - 1);
    cache.set("old-fresh", { seller: "old-fresh", build: 4 });
    advance(SELLER_RECORD_TTL_MS / 2 + 1);

    cache.set("c", { seller: "c", build: 5 });

    expect(cache.size).toBe(2);
    expect(cache.get("old-fresh")?.build).toBe(4);
    expect(cache.get("c")?.build).toBe(5);
  });

  it("re-setting a seller replaces its record without growing the map", () => {
    const { cache } = setup({ maxEntries: 2 });
    cache.set(SELLER_A, { seller: SELLER_A, build: 1 });
    cache.set(SELLER_B, { seller: SELLER_B, build: 2 });
    cache.set(SELLER_A, { seller: SELLER_A, build: 3 });
    expect(cache.size).toBe(2);
    expect(cache.get(SELLER_A)?.build).toBe(3);
    expect(cache.get(SELLER_B)?.build).toBe(2);
  });

  it("concurrent reads of one seller share a single build", async () => {
    const { builds, read } = setup();
    const [a, b] = await Promise.all([read(SELLER_A), read(SELLER_A)]);
    expect(builds).toEqual([SELLER_A]);
    expect(a).toBe(b);
  });

  it("an event during a build keeps that build's record out of the cache", async () => {
    const { cache } = setup();
    let release!: (r: FakeRecord) => void;
    let builds = 0;
    const slowBuild = () => {
      builds++;
      return new Promise<FakeRecord>((resolve) => {
        release = resolve;
      });
    };

    const inFlight = cache.getOrBuild(SELLER_A, slowBuild);
    cache.invalidate(SELLER_A); // the worker stored an event while the record was being read
    release({ seller: SELLER_A, build: 1 });

    expect((await inFlight).build).toBe(1); // that caller still gets an answer
    expect(cache.get(SELLER_A)).toBeUndefined(); // but the next read rebuilds
    await cache.getOrBuild(SELLER_A, async () => ({ seller: SELLER_A, build: ++builds }));
    expect(builds).toBe(2);
  });

  it("a failed build caches nothing, and the next read tries again", async () => {
    const { cache } = setup();
    await expect(
      cache.getOrBuild(SELLER_A, async () => {
        throw new Error("db down");
      }),
    ).rejects.toThrow("db down");
    expect(cache.size).toBe(0);
    const record = await cache.getOrBuild(SELLER_A, async () => ({ seller: SELLER_A, build: 1 }));
    expect(record.build).toBe(1);
  });
});

describe("SELLER_RECORD_CACHE_CONTROL", () => {
  it("is public with max-age=15, shorter than the in-process TTL", () => {
    expect(SELLER_RECORD_CACHE_CONTROL).toBe("public, max-age=15");
    const maxAge = Number(/max-age=(\d+)/.exec(SELLER_RECORD_CACHE_CONTROL)?.[1]);
    expect(maxAge * 1000).toBeLessThan(SELLER_RECORD_TTL_MS);
  });
});
