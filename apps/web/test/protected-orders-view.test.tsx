import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  byUrgency,
  matchesProtectedFilter,
  protectedFilterCounts,
} from "../lib/dashboard-metrics";
import {
  ProtectedOrdersView,
  type ProtectedOrderListItem,
} from "../app/components/dashboard/ProtectedOrdersView";

const BASE_ORDERS: ProtectedOrderListItem[] = [
  {
    orderId: "o_held_late",
    linkId: "l1",
    title: "Held Late",
    amount: "20.00",
    remaining: "20.00",
    state: "held",
    acceptDeadline: 2_000,
    nearDeadline: false,
  },
  {
    orderId: "o_held_soon",
    linkId: "l2",
    title: "Held Soon",
    amount: "10.00",
    remaining: "10.00",
    state: "held",
    acceptDeadline: 1_200,
    nearDeadline: true,
  },
  {
    orderId: "o_accepted",
    linkId: "l3",
    title: "Accepted Order",
    amount: "30.00",
    remaining: "30.00",
    state: "accepted",
    acceptDeadline: 900,
    releaseAt: 5_000,
  },
  {
    orderId: "o_dup",
    linkId: "l2",
    title: "Duplicate Order",
    amount: "10.00",
    remaining: "10.00",
    state: "held",
    acceptDeadline: 1_500,
    duplicate: true,
  },
];

describe("protected dashboard metrics", () => {
  it("computes counts and sorts by urgency (held soonest, then accepted soonest)", () => {
    expect(protectedFilterCounts(BASE_ORDERS)).toEqual({
      all: 4,
      held: 3,
      accepted: 1,
      refunded: 0,
      reclaimed: 0,
      released: 0,
    });
    expect(matchesProtectedFilter(BASE_ORDERS[0]!, "held")).toBe(true);
    expect(matchesProtectedFilter(BASE_ORDERS[0]!, "released")).toBe(false);

    const ordered = byUrgency(BASE_ORDERS);
    expect(ordered.map((o) => o.orderId)).toEqual([
      "o_held_soon",
      "o_dup",
      "o_held_late",
      "o_accepted",
    ]);
  });
});

describe("ProtectedOrdersView", () => {
  it("marks near-deadline held orders in words and gives duplicates Refund without Accept", () => {
    const html = renderToString(
      <ProtectedOrdersView
        orders={[BASE_ORDERS[1]!, BASE_ORDERS[3]!]}
        nowSecs={1_000}
        onAccept={vi.fn()}
        onRefund={vi.fn()}
      />,
    );

    expect(html).toContain("Deadline soon");
    expect(html).toContain("Duplicate payment");
    expect(html).toContain("This link was already paid. Refund this one");
    // Only o_held_soon gets an Accept button (not o_dup).
    expect(html.match(/>Accept</g)).toHaveLength(1);
    expect(html.match(/>Refund</g)).toHaveLength(2);
  });

  it("shows 'Release to me' only at or after releaseAt (exact second boundary)", () => {
    const before = renderToString(
      <ProtectedOrdersView
        orders={[BASE_ORDERS[2]!]}
        nowSecs={4_999}
        onRelease={vi.fn()}
      />,
    );
    expect(before).not.toContain("Release to me");

    const atExact = renderToString(
      <ProtectedOrdersView
        orders={[BASE_ORDERS[2]!]}
        nowSecs={5_000}
        onRelease={vi.fn()}
      />,
    );
    expect(atExact).toContain("Release to me");
  });
});
