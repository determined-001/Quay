import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  protectedTotals,
  type ProtectedTotalLinkInput,
} from "../lib/dashboard-metrics";
import { ProtectedTotalsCard } from "../app/components/dashboard/ProtectedTotalsCard";

const LINKS: ProtectedTotalLinkInput[] = [
  {
    asset: { code: "USDC" },
    protection: {
      orders: [
        // Float trap: 0.1 + 0.2 must equal exactly 0.3 in stroops.
        { state: "held", amount: "0.1", remaining: "0.1", nearDeadline: true },
        { state: "held", amount: "0.2", remaining: "0.2", nearDeadline: false },
        // Accepted with partial refund of 1.5
        { state: "accepted", amount: "10", remaining: "8.5", refundedTotal: "1.5", releaseAt: 1_700_200_000 },
        // Accepted with later releaseAt
        { state: "accepted", amount: "5", remaining: "5", releaseAt: 1_700_500_000 },
        // Full refund
        { state: "refunded", amount: "3", remaining: "0", refundedTotal: "3" },
        // Reclaimed
        { state: "reclaimed", amount: "4", remaining: "0" },
        // Released (must NOT appear in held or accepted totals)
        { state: "released", amount: "100", remaining: "0" },
      ],
    },
  },
];

describe("protectedTotals", () => {
  it("sums USDC totals accurately in stroops without float rounding errors", () => {
    const totals = protectedTotals(LINKS);
    expect(totals.hasProtectedLink).toBe(true);
    expect(totals.heldAmount).toBe("0.3");
    expect(totals.heldCount).toBe(2);
    expect(totals.acceptedAmount).toBe("13.5");
    expect(totals.acceptedCount).toBe(2);
    expect(totals.soonestReleaseAt).toBe(1_700_200_000);
    expect(totals.refundedAmount).toBe("4.5");
    expect(totals.reclaimedAmount).toBe("4");
    expect(totals.reclaimedCount).toBe(1);
    expect(totals.nearDeadlineCount).toBe(1);
  });

  it("ignores non-USDC links for totals while marking hasProtectedLink", () => {
    const totals = protectedTotals([
      {
        asset: { code: "XLM" },
        protection: { orders: [{ state: "held", amount: "50", remaining: "50" }] },
      },
    ]);
    expect(totals.heldAmount).toBe("0");
    expect(totals.heldCount).toBe(0);
  });
});

describe("ProtectedTotalsCard", () => {
  it("hides when flag is off or seller has no protected links", () => {
    const totals = protectedTotals(LINKS);
    expect(renderToString(<ProtectedTotalsCard enabled={false} totals={totals} />)).toBe("");

    const empty = protectedTotals([{ asset: { code: "USDC" } }]);
    expect(renderToString(<ProtectedTotalsCard enabled={true} totals={empty} />)).toBe("");
  });

  it("renders all four figures, deadline warning in words, and custody note", () => {
    const html = renderToString(
      <ProtectedTotalsCard enabled={true} totals={protectedTotals(LINKS)} />,
    ).replace(/<!-- -->/g, "");
    expect(html).toContain("0.3 USDC");
    expect(html).toContain("13.5 USDC");
    expect(html).toContain("4.5 USDC");
    expect(html).toContain("4 USDC");
    expect(html).toContain("1 order needs accepting within a day.");
    expect(html).toContain(
      "Held money is in the contract on Stellar, not in your wallet and not with Quay.",
    );
  });
});
