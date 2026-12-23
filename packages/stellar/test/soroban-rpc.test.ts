import { describe, expect, it, vi } from "vitest";
import { withRetry } from "../src/horizon-retry";
import { assertRpcNetwork, isRpcRetryable, resolveSorobanRpcUrl, type SorobanRpc } from "../src/soroban-rpc";

const httpError = (status: number) => Object.assign(new Error("http"), { response: { status } });
const noSleep = { baseDelayMs: 0, maxDelayMs: 0 };

describe("Soroban RPC client", () => {
  it("retries a 503 until it succeeds", async () => {
    const onRetry = vi.fn();
    const fn = vi.fn().mockRejectedValueOnce(httpError(503)).mockRejectedValueOnce(httpError(503)).mockResolvedValue("ok");
    await expect(withRetry(fn, { ...noSleep, onRetry }, isRpcRetryable)).resolves.toBe("ok");
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it("does not retry invalid params", async () => {
    const fn = vi.fn().mockRejectedValue({ code: -32602, message: "startLedger is out of range" });
    await expect(withRetry(fn, noSleep, isRpcRetryable)).rejects.toMatchObject({ code: -32602 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("has a testnet default and none for the public network", () => {
    expect(resolveSorobanRpcUrl("testnet")).toBe("https://soroban-testnet.stellar.org");
    expect(() => resolveSorobanRpcUrl("public")).toThrow("SOROBAN_RPC_URL");
  });

  it("refuses an RPC on the wrong network", async () => {
    const rpc = { getNetwork: async () => ({ passphrase: "other" }) } as unknown as SorobanRpc;
    await expect(assertRpcNetwork(rpc, "expected")).rejects.toThrow("network mismatch");
  });
});
