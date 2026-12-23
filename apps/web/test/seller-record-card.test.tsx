import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SellerRecordCard } from "../app/components/SellerRecordCard";

const SELLER = "GSELLER1234567890ABCDEF";

describe("SellerRecordCard", () => {
  it("renders all five counts including zeros and links each to /s/<address>?show=<kind>", () => {
    const html = renderToString(
      <SellerRecordCard
        address={SELLER}
        record={{
          paid: 5,
          accepted: 4,
          refunded: 1,
          reclaimed: 0,
          released: 3,
          firstEventAt: 1_735_689_600,
        }}
      />,
    );
    const text = html.replace(/&#x27;/g, "'");

    expect(text).toContain("This seller's record with protected payments");
    expect(text).toContain("Paid 5 times");
    expect(text).toContain("Accepted 4");
    expect(text).toContain("Refunded 1");
    expect(text).toContain("Reclaimed by buyers 0");
    expect(text).toContain("Released 3");

    for (const kind of ["paid", "accepted", "refunded", "reclaimed", "released"]) {
      expect(html).toContain(`/s/${SELLER}?show=${kind}`);
    }
    expect(html).toContain('aria-label="Refunded 1: see the 1 transaction"');
    expect(html).toContain('aria-label="Reclaimed by buyers 0: see the 0 transactions"');
    expect(text).toContain("How this is counted");
    expect(text).toContain("These are counts of on-chain facts, not a rating.");
  });

  it("uses singular wording for 1 paid time and 1 reclaim", () => {
    const html = renderToString(
      <SellerRecordCard
        address={SELLER}
        record={{ paid: 1, accepted: 0, refunded: 0, reclaimed: 1, released: 0 }}
      />,
    );
    expect(html).toContain("Paid 1 time");
    expect(html).toContain("Reclaimed by buyer 1");
  });

  it("omits grading, trust, score, and percentage copy", () => {
    const html = renderToString(
      <SellerRecordCard
        address={SELLER}
        record={{ paid: 2, accepted: 2, refunded: 0, reclaimed: 0, released: 2 }}
      />,
    );
    const visibleText = html.replace(/<[^>]+>/g, " ").toLowerCase();

    for (const forbidden of ["trusted", "verified", "safe", "score", "%"]) {
      expect(visibleText).not.toContain(forbidden);
    }
  });
});
