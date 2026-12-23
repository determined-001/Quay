import { describe, expect, it } from "vitest";
import {
  acceptDeadlineOf,
  type DeadlineOrder,
  deadlineMaxTime,
  deadlineView,
  ledgerAllows,
} from "../src/domain/protected-deadlines";

const held: DeadlineOrder = { state: "held", acceptDeadline: 1000, releaseAt: null };
const accepted: DeadlineOrder = { state: "accepted", acceptDeadline: 1000, releaseAt: 2000 };

describe("contract boundaries", () => {
  it("accept is inclusive, reclaim strictly after, never both", () => {
    expect(ledgerAllows("accept", held, 1000)).toBe(true);
    expect(ledgerAllows("reclaim", held, 1000)).toBe(false);
    expect(ledgerAllows("accept", held, 1001)).toBe(false);
    expect(ledgerAllows("reclaim", held, 1001)).toBe(true);
  });

  it("release opens at exactly releaseAt and only when accepted", () => {
    expect(ledgerAllows("release", accepted, 1999)).toBe(false);
    expect(ledgerAllows("release", accepted, 2000)).toBe(true);
    expect(ledgerAllows("release", held, 5000)).toBe(false);
  });

  it("allows nothing on a finished order", () => {
    for (const action of ["accept", "refund", "reclaim", "confirm", "release"] as const) {
      expect(ledgerAllows(action, { ...accepted, state: "released" }, 9999)).toBe(false);
    }
  });
});

describe("deadlineView", () => {
  it("rounds milliseconds down and marks the closing window", () => {
    expect(deadlineView(held, { nowMs: 879_999 }).accept.phase).toBe("open");
    expect(deadlineView(held, { nowMs: 880_000 }).accept.phase).toBe("closing");
    expect(deadlineView(held, { nowMs: 1_000_999 }).accept.secondsLeft).toBe(0);
    expect(deadlineView(held, { nowMs: 1_001_000 }).accept.phase).toBe("closed");
  });

  it("offers reclaim only after the lag margin", () => {
    expect(deadlineView(held, { nowMs: 1_030_000 }).reclaim.phase).toBe("not_yet");
    expect(deadlineView(held, { nowMs: 1_031_000 }).reclaim.phase).toBe("open");
  });
});

describe("deadline maths", () => {
  it("caps an accept's maxTime at the deadline", () => {
    expect(deadlineMaxTime("accept", held, 900, 300)).toBe(1000);
    expect(deadlineMaxTime("accept", held, 1001, 300)).toBeNull();
    expect(deadlineMaxTime("refund", held, 900, 300)).toBe(1200);
  });

  it("throws past the safe integer range", () => {
    expect(() => acceptDeadlineOf(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError);
  });
});
