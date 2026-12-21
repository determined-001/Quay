import { describe, expect, it } from "vitest";
import { txMaxTime } from "../src/domain/payment-link";

const NOW = 1_700_000_000_500;
const at = (expiresAt: number | null) => txMaxTime({ nowMs: NOW, timeoutSecs: 300, expiresAt });

describe("txMaxTime", () => {
  it("is now plus the timeout for a link that never expires", () => {
    expect(at(null)).toBe(1_700_000_300);
  });

  it("keeps the timeout when the link expires after it", () => {
    expect(at(NOW + 3_600_000)).toBe(1_700_000_300);
  });

  it("stops at the link's expiry when that comes first", () => {
    expect(at(NOW + 120_000)).toBe(1_700_000_120);
  });

  it("is null once the link has expired", () => {
    expect(at(NOW)).toBeNull();
    expect(at(NOW - 1)).toBeNull();
  });
});
