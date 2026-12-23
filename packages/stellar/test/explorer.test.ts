import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  explorerAccountUrl,
  explorerAddressUrl,
  explorerBase,
  explorerContractUrl,
  explorerTxUrl,
} from "../src/explorer";

const HASH = "a".repeat(64);
const ACCOUNT = `G${"A".repeat(55)}`;
const CONTRACT = `C${"A".repeat(55)}`;
const MUXED = `M${"A".repeat(68)}`;

describe.each(["public", "testnet"] as const)("explorer links on %s", (network) => {
  const base = `https://stellar.expert/explorer/${network}`;

  it("builds each kind of link", () => {
    expect(explorerBase(network)).toBe(base);
    expect(explorerTxUrl(HASH, network)).toBe(`${base}/tx/${HASH}`);
    expect(explorerAccountUrl(ACCOUNT, network)).toBe(`${base}/account/${ACCOUNT}`);
    expect(explorerContractUrl(CONTRACT, network)).toBe(`${base}/contract/${CONTRACT}`);
    expect(explorerAddressUrl(ACCOUNT, network)).toBe(`${base}/account/${ACCOUNT}`);
    expect(explorerAddressUrl(CONTRACT, network)).toBe(`${base}/contract/${CONTRACT}`);
  });

  it("rejects badly shaped input", () => {
    expect(() => explorerTxUrl("a".repeat(63), network)).toThrow();
    expect(() => explorerAccountUrl(MUXED, network)).toThrow();
    expect(() => explorerAccountUrl(CONTRACT, network)).toThrow();
    expect(() => explorerContractUrl(ACCOUNT, network)).toThrow();
    expect(() => explorerAddressUrl(MUXED, network)).toThrow();
  });
});

it("has no import lines", () => {
  const source = readFileSync(new URL("../src/explorer.ts", import.meta.url), "utf8");
  expect(source).not.toMatch(/^\s*import\b|\bfrom\s+["']|\brequire\(/m);
});
