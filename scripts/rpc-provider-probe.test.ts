import { describe, expect, it } from "vitest";
import { label, parseArgs, parseHeader, probe, table } from "./rpc-provider-probe.mjs";

// Responses in the shape mainnet RPC returned on 2026-12-21, cut down to the fields read.
const RECORDED: Record<string, unknown> = {
  getHealth: {
    result: {
      status: "healthy",
      latestLedger: 1_000_000,
      oldestLedger: 879_041,
      ledgerRetentionWindow: 120_960,
    },
  },
  getNetwork: { result: { passphrase: "Public Global Stellar Network ; September 2015" } },
  getLatestLedger: { result: { sequence: 1_000_000 } },
  getEvents: { result: { events: [{}, {}], latestLedger: 1_000_000 } },
};

function fakeFetch(overrides: Record<string, unknown> = {}, seen: unknown[] = []) {
  return async (_url: string, init: { body: string }) => {
    const request = JSON.parse(init.body);
    seen.push(request);
    const answer = { ...RECORDED, ...overrides }[request.method] as { httpStatus?: number };
    return {
      ok: !answer.httpStatus,
      status: answer.httpStatus ?? 200,
      json: async () => answer,
    };
  };
}

describe("rpc-provider-probe", () => {
  it("reports retention and asks for the last 1,000 ledgers of one contract", async () => {
    const seen: { method: string; params?: { startLedger: number } }[] = [];
    const row = await probe("https://rpc.example/v1/secret-key", "CABC", {
      fetchImpl: fakeFetch({}, seen),
    });

    expect(row).toMatchObject({ status: "healthy", retentionDays: "7.7", events: 2, errors: [] });
    expect(seen.find((r) => r.method === "getEvents")?.params?.startLedger).toBe(999_000);
  });

  it("records a failing method and carries on", async () => {
    const row = await probe("https://rpc.example", "CABC", {
      fetchImpl: fakeFetch({
        getHealth: { httpStatus: 429 },
        getEvents: { error: { code: -32601, message: "method not found" } },
      }),
    });

    expect(row.errors).toEqual(["getHealth: HTTP 429", "getEvents: -32601: method not found"]);
    expect(row.latestLedger).toBe(1_000_000);
  });

  it("never prints a key carried in the path or query", () => {
    expect(label("https://rpc.example/v1/secret-key?token=abc")).toBe("rpc.example");
    expect(
      table([{ endpoint: label("https://rpc.example/secret-key"), latencyMs: [], errors: [] }]),
    ).not.toContain("secret-key");
  });

  it("reads its arguments and an optional header", () => {
    expect(parseArgs(["--contract", "CABC", "https://a", "https://b"])).toEqual({
      contract: "CABC",
      urls: ["https://a", "https://b"],
    });
    expect(() => parseArgs(["https://a"])).toThrow("usage");
    expect(parseHeader("x-token: abc:def")).toEqual({ "x-token": "abc:def" });
    expect(parseHeader(undefined)).toEqual({});
  });
});
