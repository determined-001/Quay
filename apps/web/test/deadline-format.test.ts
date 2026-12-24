import { describe, expect, it } from "vitest";
import { deadlineElapsed, formatDeadline, formatTimeLeft, formatWindow } from "../lib/deadline-format";

// Issue 5.67: accept and release windows are hours or days long, so the
// m:ss quote countdown is useless for them. These helpers are pure and
// clock-free; the Countdown component supplies serverNow().

describe("formatTimeLeft", () => {
  it("clamps at 0:00 at and past zero", () => {
    expect(formatTimeLeft(0)).toBe("0:00");
    expect(formatTimeLeft(-5_000)).toBe("0:00");
  });

  it("keeps the m:ss quote format below an hour", () => {
    expect(formatTimeLeft(59_000)).toBe("0:59");
    expect(formatTimeLeft(59 * 60_000 + 59_000)).toBe("59:59");
  });

  it("formats at one hour as hours and minutes", () => {
    expect(formatTimeLeft(60 * 60_000)).toBe("1 h 0 min");
    expect(formatTimeLeft(3 * 60 * 60_000 + 12 * 60_000)).toBe("3 h 12 min");
    expect(formatTimeLeft(23 * 60 * 60_000 + 59 * 60_000)).toBe("23 h 59 min");
  });

  it("formats at one day as days and hours", () => {
    expect(formatTimeLeft(24 * 60 * 60_000)).toBe("1 day 0 h");
    expect(formatTimeLeft(2 * 24 * 60 * 60_000 + 4 * 60 * 60_000)).toBe("2 days 4 h");
    expect(formatTimeLeft(9 * 24 * 60 * 60_000)).toBe("9 days 0 h");
  });
});

describe("formatDeadline", () => {
  it("includes the absolute local date, time and zone", () => {
    const ts = Date.UTC(2026, 11, 12, 13, 0);
    expect(formatDeadline(ts, "Asia/Shanghai")).toBe("12 Dec, 21:00 GMT+8");
    expect(formatDeadline(ts, "UTC")).toBe("12 Dec, 13:00 UTC");
  });

  it("pins the zone when asked (fixed-zone test)", () => {
    const ts = Date.UTC(2026, 11, 12, 13, 0);
    expect(formatDeadline(ts, "Etc/GMT-1")).toBe("12 Dec, 14:00 GMT+1");
  });
});

describe("deadlineElapsed", () => {
  const deadline = 1_700_000_000_000;

  it("a release is due AT the deadline second", () => {
    expect(deadlineElapsed(deadline - 1, deadline, "at")).toBe(false);
    expect(deadlineElapsed(deadline, deadline, "at")).toBe(true);
  });

  it("an accept still has the deadline second (only elapsed after it)", () => {
    expect(deadlineElapsed(deadline - 1, deadline, "after")).toBe(false);
    expect(deadlineElapsed(deadline, deadline, "after")).toBe(false);
    expect(deadlineElapsed(deadline + 1, deadline, "after")).toBe(true);
  });
});

describe("formatWindow", () => {
  it("names a window in the largest unit that states it exactly", () => {
    expect(formatWindow(3 * 86_400)).toBe("3 days");
    expect(formatWindow(86_400)).toBe("1 day");
    expect(formatWindow(36 * 3_600)).toBe("36 hours");
    expect(formatWindow(5_400)).toBe("90 minutes");
    expect(formatWindow(60)).toBe("1 minute");
    expect(formatWindow(45)).toBe("45 seconds");
  });

  it("is null without a window", () => {
    for (const none of [null, undefined, 0, -3600]) expect(formatWindow(none)).toBeNull();
  });
});
