import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/s/[address]/badge.svg/route";

const SELLER = Keypair.random().publicKey();
const get = (address = SELLER, query = "") =>
  GET(new Request(`http://web/s/${address}/badge.svg${query}`), {
    params: Promise.resolve({ address }),
  });
const api = (response: Response | Error) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
    ),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("seller record badge", () => {
  it("draws the three counts", async () => {
    vi.stubEnv("PROTECTED_PAYMENTS_ENABLED", "true");
    api(Response.json({ counts: { paid: 3, refunded: 1, reclaimed: 0 } }));
    const response = await get();
    expect(response.headers.get("content-type")).toContain("image/svg+xml");
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await response.text()).toContain("Paid 3 · Refunded 1 · Reclaimed 0");
  });

  it.each([new Error("down"), new Response("no", { status: 500 }), Response.json({})])(
    "says unavailable, never zeros, when the API fails",
    async (failure) => {
      vi.stubEnv("PROTECTED_PAYMENTS_ENABLED", "true");
      api(failure);
      const svg = await (await get()).text();
      expect(svg).toContain("Seller record unavailable");
      expect(svg).not.toContain("Paid 0");
    },
  );

  it("is 404 for a bad address or when the flag is off", async () => {
    expect((await get()).status).toBe(404);
    vi.stubEnv("PROTECTED_PAYMENTS_ENABLED", "true");
    expect((await get("nope")).status).toBe(404);
  });
});
