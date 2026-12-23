import { describe, expect, it } from "vitest";
import {
  checkWasmSize,
  computeBudgetBytes,
  NETWORK_MAX_BYTES,
} from "./check-contract-size.mjs";

describe("check-contract-size", () => {
  it("computes measured + 10% rounded up to the next KiB", () => {
    expect(computeBudgetBytes(10_000)).toBe(11_264); // 10000 * 1.1 = 11000 -> 11 KiB
    expect(computeBudgetBytes(20_480)).toBe(22_528); // 20480 * 1.1 = 22528 (exact 22 KiB)
  });

  it("passes when within both budget and network max and writes size / budget summary", () => {
    const res = checkWasmSize(12_000, 14_336);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.summary).toContain("12000 / 14336 bytes");
  });

  it("fails with both numbers when over budget", () => {
    const res = checkWasmSize(15_000, 14_336);
    expect(res.ok).toBe(false);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain("15000");
    expect(res.errors[0]).toContain("14336");
  });

  it("fails with its own message when over the 131,072 byte network maximum", () => {
    const res = checkWasmSize(NETWORK_MAX_BYTES + 1, NETWORK_MAX_BYTES + 10_000);
    expect(res.ok).toBe(false);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain("131073");
    expect(res.errors[0]).toContain("131072");
    expect(res.errors[0]).toContain("stellar network settings");
  });
});
