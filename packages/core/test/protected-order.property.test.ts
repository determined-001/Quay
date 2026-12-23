// Properties of the real ProtectedOrder state machine (issue 659): they must hold
// for every history, including redelivered, reordered and impossible events.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fromStroops, toStroops } from "../src/domain/money";
import { applyProtectEvent, reduceProtectEvents, type ProtectEvent } from "../src/domain/protect-event";
import { protectedOrderViolations, type ProtectedOrder } from "../src/domain/protected-order";

const RUNS = { numRuns: 500 };
const USDC = { code: "USDC", issuer: "GISSUER" };
const DEADLINE = 1_100;
const RELEASE_AT = 2_000;

type Step =
  | { kind: "paid" | "confirmed" | "released" | "reclaimed"; at: number; amount: bigint; remaining: bigint }
  | { kind: "accepted" | "refunded"; at: number; amount: bigint; remaining: bigint };

/** One order's legal history: pay, refunds, then one ending or none. */
const history = fc
  .record({
    amount: fc.bigInt({ min: 1n, max: 500_000_000n }),
    heldRefunds: fc.array(fc.integer({ min: 1, max: 100 }), { maxLength: 3 }),
    accept: fc.boolean(),
    acceptedRefunds: fc.array(fc.integer({ min: 1, max: 100 }), { maxLength: 3 }),
    ending: fc.constantFrom("open", "refund", "reclaim", "confirm", "release"),
  })
  .map(({ amount, heldRefunds, accept, acceptedRefunds, ending }) => {
    const steps: Step[] = [{ kind: "paid", at: 1_000, amount, remaining: amount }];
    let held = amount;
    const refund = (part: bigint, at: number) => {
      if (part <= 0n) return;
      held -= part;
      steps.push({ kind: "refunded", at, amount: part, remaining: held });
    };
    // Percentages of what is held, never all of it: the ending decides that.
    heldRefunds.forEach((pct, i) => refund((held * BigInt(pct)) / 101n, 1_001 + i));
    if (accept) {
      steps.push({ kind: "accepted", at: 1_050, amount: 0n, remaining: held });
      acceptedRefunds.forEach((pct, i) => refund((held * BigInt(pct)) / 101n, 1_200 + i));
    }
    const end = (kind: "reclaimed" | "confirmed" | "released", at: number) =>
      steps.push({ kind, at, amount: held, remaining: 0n });
    if (ending === "refund") refund(held, 1_300);
    else if (ending === "reclaim" && !accept) end("reclaimed", DEADLINE + 1);
    else if (ending === "confirm" && accept) end("confirmed", 1_400);
    else if (ending === "release" && accept) end("released", RELEASE_AT);
    return steps;
  });

const id = (n: number) => String(n).padStart(8, "0");

function toEvent(order: number, step: Step, eventId: string): ProtectEvent {
  const base = {
    id: eventId,
    contractId: "CPROTECT",
    ledger: 1,
    closedAt: step.at * 1000,
    txHash: eventId,
    orderId: String(order),
    seller: "GSELLER",
    buyer: "GBUYER",
    amount: fromStroops(step.amount),
    remaining: fromStroops(step.remaining),
  };
  if (step.kind === "paid") return { ...base, kind: "paid", acceptDeadline: DEADLINE };
  if (step.kind === "accepted") return { ...base, kind: "accepted", releaseAt: RELEASE_AT };
  return { ...base, kind: step.kind };
}

/** Several orders of one seller, interleaved, each keeping its own order; ids rise. */
const histories = fc
  .array(history, { minLength: 1, maxLength: 4 })
  .chain((all) =>
    fc
      .shuffledSubarray(
        all.flatMap((steps, order) => steps.map(() => order)),
        { minLength: all.flat().length, maxLength: all.flat().length },
      )
      .map((turns) => {
        const next = all.map(() => 0);
        return turns.map((order, i) => toEvent(order, all[order]![next[order]!++]!, id((i + 1) * 10)));
      }),
  );

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** Applies events in delivery order, checking every applied order. */
function fold(events: readonly ProtectEvent[]) {
  const orders = new Map<string, ProtectedOrder>();
  const outcomes: string[] = [];
  for (const event of events) {
    const result = applyProtectEvent(deepFreeze(orders.get(event.orderId) ?? null), deepFreeze(event), USDC);
    outcomes.push(result.kind);
    if (result.kind !== "applied") continue;
    const o = result.order;
    expect(protectedOrderViolations(o)).toEqual([]);
    expect(toStroops(o.amount)).toBe(
      toStroops(o.remaining) + toStroops(o.refundedTotal) + toStroops(o.releasedAmount) + toStroops(o.reclaimedAmount),
    );
    orders.set(event.orderId, o);
  }
  return { orders, outcomes };
}

const TERMINAL = ["refunded", "reclaimed", "released"];

describe("ProtectedOrder properties (issue 659)", () => {
  it("conserves money after every legal event, without mutating its inputs", () => {
    fc.assert(
      fc.property(histories, (h) => {
        expect(fold(h).outcomes.every((o) => o === "applied")).toBe(true);
      }),
      RUNS,
    );
  });

  it("ignores a replayed history", () => {
    fc.assert(
      fc.property(histories, (h) => {
        const twice = fold([...h, ...h]);
        expect(twice.orders).toEqual(fold(h).orders);
        expect(twice.outcomes.slice(h.length).every((o) => o === "ignored")).toBe(true);
      }),
      RUNS,
    );
  });

  it("reaches the same orders from any delivery order, with duplicates", () => {
    const jumbled = histories.chain((h) =>
      fc
        .array(fc.constantFrom(...h), { maxLength: 5 })
        .chain((again) => fc.shuffledSubarray([...h, ...again], { minLength: h.length + again.length }))
        .map((shuffled) => ({ h, shuffled })),
    );
    fc.assert(
      fc.property(jumbled, ({ h, shuffled }) => {
        const result = reduceProtectEvents(shuffled, USDC);
        expect(result.rejections).toEqual([]);
        expect(result.orders).toEqual(reduceProtectEvents(h, USDC).orders);
      }),
      RUNS,
    );
  });

  it("changes nothing once an order has ended", () => {
    fc.assert(
      fc.property(histories, fc.nat(), (h, pick) => {
        const { orders } = fold(h);
        for (const order of orders.values()) {
          if (!TERMINAL.includes(order.state)) continue;
          const own = h.filter((e) => e.orderId === order.orderId);
          const late = { ...own[pick % own.length]!, id: id(10_000_000) };
          const result = applyProtectEvent(order, late, USDC);
          expect(result.kind).not.toBe("applied");
        }
      }),
      RUNS,
    );
  });

  it("rejects an impossible event anywhere without disturbing the rest", () => {
    fc.assert(
      fc.property(
        histories,
        fc.nat(),
        fc.constantFrom("seller", "too_much", "early_release", "late_reclaim"),
        (h, pick, flaw) => {
          const at = pick % h.length;
          const template = h[at]!;
          // The order as it stands just before the insertion point.
          const before = fold(h.slice(0, at)).orders.get(template.orderId);
          const held = before?.remaining ?? template.amount;
          const base = { ...template, id: id((at + 1) * 10 - 5), remaining: "0" };
          const bad: ProtectEvent =
            flaw === "seller"
              ? { ...template, id: base.id, seller: "GOTHER" }
              : flaw === "too_much"
                ? { ...base, kind: "refunded", amount: fromStroops(toStroops(held) + 1n) }
                : flaw === "early_release"
                  ? { ...base, kind: "released", amount: held, closedAt: 0 }
                  : // Legal only while held, so aim it at an accepted or finished order.
                    {
                      ...base,
                      kind: "reclaimed",
                      amount: before?.state === "held" ? "0" : held,
                      closedAt: 9_000_000,
                    };
          // A wrong-seller `paid` for a new order is a valid order of that seller.
          fc.pre(!(flaw === "seller" && !before));
          const result = reduceProtectEvents([...h, bad], USDC);
          expect(result.rejections.map((r) => r.eventId)).toEqual([bad.id]);
          expect(result.orders).toEqual(reduceProtectEvents(h, USDC).orders);
        },
      ),
      RUNS,
    );
  });
});
