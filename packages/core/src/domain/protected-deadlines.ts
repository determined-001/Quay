// Deadline rules of the `quay-protect` contract, mirrored for the API and the countdown.
// Contract functions: accept (accept_deadline, inclusive), reclaim (strictly after it),
// release (release_at, inclusive). All times are whole ledger seconds.
//
// `nowMs` must be server-corrected time: `serverNow()` in the browser, `Date.now()` in the
// API. A raw `Date.now()` in a browser is wrong here.

export type ProtectedAction = "accept" | "refund" | "reclaim" | "confirm" | "release";

/** The order fields the rules read. */
export interface DeadlineOrder {
  state: "held" | "accepted" | "refunded" | "reclaimed" | "released";
  acceptDeadline: number;
  releaseAt: number | null;
}

/** Inside this window before the accept deadline the seller sees "closing". */
export const ACCEPT_CLOSING_MARGIN_SECS = 120;
/** Reclaim and release are offered this long after the deadline, to cover ledger lag. */
export const LEDGER_LAG_MARGIN_SECS = 30;

function add(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new RangeError(`Time out of range: ${a} + ${b}`);
  return sum;
}

export const acceptDeadlineOf = (paidAt: number, acceptSecs: number) => add(paidAt, acceptSecs);
export const releaseAtOf = (acceptedAt: number, releaseSecs: number) => add(acceptedAt, releaseSecs);

/** Whether the contract would allow the action at ledger time `ledgerNow`. */
export function ledgerAllows(
  action: ProtectedAction,
  order: DeadlineOrder,
  ledgerNow: number,
): boolean {
  const { state, acceptDeadline, releaseAt } = order;
  switch (action) {
    case "accept":
      return state === "held" && ledgerNow <= acceptDeadline;
    case "refund":
      return state === "held" || state === "accepted";
    case "reclaim":
      return state === "held" && ledgerNow > acceptDeadline;
    case "confirm":
      return state === "accepted";
    case "release":
      return state === "accepted" && releaseAt !== null && ledgerNow >= releaseAt;
  }
}

export interface ActionWindow {
  phase: "not_yet" | "open" | "closing" | "closed";
  opensAt: number | null;
  closesAt: number | null;
  /** Until the window opens (`not_yet`) or closes (`open`, `closing`). */
  secondsLeft: number | null;
}

const CLOSED: ActionWindow = { phase: "closed", opensAt: null, closesAt: null, secondsLeft: null };
const ALWAYS: ActionWindow = { phase: "open", opensAt: null, closesAt: null, secondsLeft: null };

export function deadlineView(
  order: DeadlineOrder,
  { nowMs }: { nowMs: number },
): Record<ProtectedAction, ActionWindow> {
  const now = Math.floor(nowMs / 1000);
  const { state, acceptDeadline, releaseAt } = order;

  const after = (opensAt: number): ActionWindow =>
    now >= opensAt
      ? { phase: "open", opensAt, closesAt: null, secondsLeft: null }
      : { phase: "not_yet", opensAt, closesAt: null, secondsLeft: opensAt - now };

  let accept = CLOSED;
  if (state === "held" && now <= acceptDeadline) {
    const left = acceptDeadline - now;
    accept = {
      phase: left <= ACCEPT_CLOSING_MARGIN_SECS ? "closing" : "open",
      opensAt: null,
      closesAt: acceptDeadline,
      secondsLeft: left,
    };
  }
  const live = state === "held" || state === "accepted";
  return {
    accept,
    refund: live ? ALWAYS : CLOSED,
    // +1 because reclaim is strictly after the deadline.
    reclaim: state === "held" ? after(add(acceptDeadline, 1 + LEDGER_LAG_MARGIN_SECS)) : CLOSED,
    confirm: state === "accepted" ? ALWAYS : CLOSED,
    release:
      state === "accepted" && releaseAt !== null
        ? after(add(releaseAt, LEDGER_LAG_MARGIN_SECS))
        : CLOSED,
  };
}

/** `maxTime` for a prepared transaction; null when an accept can no longer land. */
export function deadlineMaxTime(
  action: ProtectedAction,
  order: DeadlineOrder,
  nowSecs: number,
  timeoutSecs: number,
): number | null {
  const timeout = add(nowSecs, timeoutSecs);
  if (action !== "accept") return timeout;
  return nowSecs > order.acceptDeadline ? null : Math.min(timeout, order.acceptDeadline);
}
