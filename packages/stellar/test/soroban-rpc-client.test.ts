import { rpc } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRpcQueryEventsClient } from "../src/rpc-query-events";
import { assertRpcNetwork, createSorobanRpc, isRpcRetryable } from "../src/soroban-rpc";

const noSleep = { baseDelayMs: 0, maxDelayMs: 0 };

describe("createSorobanRpc", () => {
  afterEach(() => vi.restoreAllMocks());

  it("counts consecutive failures, reports degraded, and resets on success", async () => {
    const health = vi.spyOn(rpc.Server.prototype, "getHealth").mockRejectedValue(new Error("down"));
    const client = createSorobanRpc({ url: "http://localhost:1", retry: { ...noSleep, maxAttempts: 2 } });
    for (let i = 0; i < 3; i++) await expect(client.getHealth()).rejects.toThrow("down");
    expect(health).toHaveBeenCalledTimes(6);
    expect(client.getStatus()).toEqual({ degraded: true, consecutiveFailures: 3 });

    health.mockResolvedValue({ status: "healthy" } as never);
    await client.getHealth();
    expect(client.getStatus()).toEqual({ degraded: false, consecutiveFailures: 0 });
  });

  it("classifies errors", () => {
    expect(isRpcRetryable({ response: { data: { error: { code: -32601 } } } })).toBe(false);
    expect(isRpcRetryable({ response: { status: 429 } })).toBe(true);
    expect(isRpcRetryable({ response: { status: 400 } })).toBe(false);
    expect(isRpcRetryable(new Error("socket hang up"))).toBe(true);
  });

  it("accepts an RPC on the expected network", async () => {
    vi.spyOn(rpc.Server.prototype, "getNetwork").mockResolvedValue({ passphrase: "p" } as never);
    await expect(assertRpcNetwork(createSorobanRpc({ url: "https://rpc.example" }), "p")).resolves.toBeUndefined();
  });
});

describe("queryEvents response checks", () => {
  const meta = { events: [], scanStatus: "COMPLETE", scannedLedger: 1, oldestLedger: 1, latestLedger: 2 };
  it.each([
    ["HTTP 500", new Response("", { status: 500 })],
    ["no result", Response.json({})],
    ["invalid events", Response.json({ result: { ...meta, events: null } })],
    ["unknown scanStatus", Response.json({ result: { ...meta, scanStatus: "?" } })],
    ["ledger metadata", Response.json({ result: { ...meta, latestLedger: -1 } })],
    ["invalid cursor", Response.json({ result: { ...meta, cursor: 1 } })],
  ])("rejects %s", async (message, response) => {
    const client = createRpcQueryEventsClient("https://archive.example", async () => response);
    await expect(client.queryEvents({})).rejects.toThrow(message as string);
  });
});
