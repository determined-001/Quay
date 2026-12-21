"use client";

import { useEffect, useRef, useState } from "react";
import { serverNow } from "../../lib/api";
import { deadlineElapsed, formatDeadline, formatTimeLeft } from "../../lib/deadline-format";

const ONE_HOUR_MS = 3_600_000;

export interface CountdownProps {
  deadline: number;
  /** "after" for accept deadlines, "at" for release times (step 1). */
  elapsedWhen: "after" | "at";
  /** "Accept within" or "Releases in". */
  label: string;
  urgentBelowMs?: number;
  onElapsed?: () => void;
}

/**
 * Countdown for accept and release deadlines (issue 5.67).
 *
 * Reads the server-corrected clock through serverNow() (a browser's own clock
 * can be minutes off) and ticks slowly while the window is long, fast once
 * urgent. The deadline comparison comes from deadline-format.ts, which mirrors
 * the contract's `<=` / `<` boundary exactly.
 */
export function Countdown({
  deadline,
  elapsedWhen,
  label,
  urgentBelowMs = ONE_HOUR_MS,
  onElapsed,
}: CountdownProps) {
  const [, forceTick] = useState(0);
  const fired = useRef(false);

  // Deadlines from the 1.23 deadline helpers are ledger seconds; also accept
  // epoch milliseconds. serverNow() is milliseconds, so floor it the way the
  // ledger rounds closeTime before comparing whole seconds.
  const deadlineMs = deadline < 1_000_000_000_000 ? deadline * 1000 : deadline;
  const nowMs = serverNow();
  const nowSecs = Math.floor(nowMs / 1000);
  const deadlineSecs = Math.floor(deadlineMs / 1000);
  const msLeft = Math.max(0, deadlineMs - nowMs);
  const elapsed = deadlineElapsed(nowSecs, deadlineSecs, elapsedWhen);
  const urgent = !elapsed && msLeft <= urgentBelowMs;
  const fastTick = !elapsed && msLeft <= ONE_HOUR_MS;

  useEffect(() => {
    if (elapsed) return;
    const id = window.setInterval(() => forceTick((n) => n + 1), fastTick ? 1_000 : 60_000);
    return () => window.clearInterval(id);
  }, [elapsed, fastTick]);

  useEffect(() => {
    if (!elapsed || fired.current) return;
    fired.current = true;
    onElapsed?.();
  }, [elapsed, onElapsed]);

  return (
    <div
      className={urgent ? "status-rail status-rail--warn" : "status-rail"}
      aria-live={urgent ? "polite" : "off"}
    >
      <span>{label}</span>
      <strong className="mono">{formatTimeLeft(msLeft)}</strong>
      <span className="muted">{formatDeadline(deadlineMs)}</span>
    </div>
  );
}

export default Countdown;
