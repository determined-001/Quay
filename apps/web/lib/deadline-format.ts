/**
 * Deadline countdown formatting (issue 5.67), pure and DOM-free so the
 * node-environment vitest setup can cover it.
 *
 * Accept and release windows are hours or days long, so the `m:ss` quote
 * format is useless for them. These helpers format the long form, while
 * delegating sub-hour values to `fmtCountdown` from quote-countdown.ts.
 */

import { fmtCountdown } from "./quote-countdown";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** Whether a deadline has elapsed: "after" for accept (still allowed at the
 *  exact second), "at" for release (due at the exact second). Both numbers in
 *  the same unit — whole ledger seconds for contract deadlines. */
export function deadlineElapsed(
  now: number,
  deadline: number,
  elapsedWhen: "after" | "at",
): boolean {
  return elapsedWhen === "after" ? now > deadline : now >= deadline;
}

/** "2 days 4 h" at one day or more, "3 h 12 min" at one hour or more, and
 *  `fmtCountdown(ms)` below an hour; "0:00" at or past zero. */
export function formatTimeLeft(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  if (ms < HOUR) return fmtCountdown(ms);
  const totalMinutes = Math.ceil(ms / MINUTE);
  if (totalMinutes < 24 * 60) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${hours} h ${minutes} min`;
  }
  const totalHours = Math.ceil(ms / HOUR);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return `${days} ${days === 1 ? "day" : "days"} ${hours} h`;
}

/** A contract window in whole days, hours, minutes or seconds; null when there is none. */
export function formatWindow(seconds?: number | null): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  // The largest unit that states the window exactly.
  const units: [number, string][] = [[86_400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
  const [size, unit] = units.find(([secs]) => seconds % secs === 0) ?? [1, "second"];
  const count = Math.floor(seconds / size);
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** A date that still makes sense years later, e.g. "24 Dec 2026, 17:01 UTC". `ms` is epoch ms. */
export function formatDateTime(ms: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(ms));
}

/** The absolute local date and time with the zone, e.g. "12 Dec, 14:00 GMT+1".
 *  Pass `timeZone` (IANA name) to pin the zone in tests. */
export function formatDeadline(ts: number, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  };
  if (timeZone) options.timeZone = timeZone;
  // Accept epoch seconds (contract deadlines are ledger seconds) or ms.
  const ms = ts < 1_000_000_000_000 ? ts * 1000 : ts;
  return new Intl.DateTimeFormat("en-GB", options).format(new Date(ms));
}
