import { MAX_AMOUNT, MAX_STROOPS } from "@checkout/core";
import { nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  fromContractAmount,
  fromI128ScVal,
  toContractAmount,
  toI128ScVal,
} from "../src/contract-amount";

describe("contract amounts", () => {
  it.each([
    ["0.0000001", 1n],
    ["50", 500_000_000n],
    [MAX_AMOUNT, MAX_STROOPS],
  ])("maps %s to %s and back", (decimal, units) => {
    expect(toContractAmount(decimal)).toBe(units);
    expect(fromContractAmount(units)).toBe(decimal);
    expect(scValToNative(toI128ScVal(decimal))).toBe(units);
    expect(fromI128ScVal(toI128ScVal(decimal))).toBe(decimal);
  });

  it.each(["1.12345678", "-1", "922337203685.4775808"])(
    "rejects %s",
    (decimal) => {
      expect(() => toContractAmount(decimal)).toThrow();
      expect(() => toI128ScVal(decimal)).toThrow();
    },
  );

  it("rejects contract values that are negative or above int64", () => {
    expect(() => fromContractAmount(-1n)).toThrow();
    expect(() => fromContractAmount(MAX_STROOPS + 1n)).toThrow();
    expect(() => fromI128ScVal(nativeToScVal(-1n, { type: "i128" }))).toThrow();
    expect(() =>
      fromI128ScVal(nativeToScVal(MAX_STROOPS + 1n, { type: "i128" })),
    ).toThrow();
  });

  it("rejects an ScVal that is not i128", () => {
    expect(() => fromI128ScVal(nativeToScVal(1n, { type: "u64" }))).toThrow(
      /i128/,
    );
  });

  it("round-trips every amount in range", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: MAX_STROOPS }), (units) => {
        const decimal = fromContractAmount(units);
        expect(toContractAmount(decimal)).toBe(units);
        expect(fromI128ScVal(toI128ScVal(decimal))).toBe(decimal);
      }),
    );
  });
});
