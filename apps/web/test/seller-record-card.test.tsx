import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SellerRecordCard } from "../app/components/SellerRecordCard";

const SELLER = "GSELLER1234567890ABCDEF";
const counts = (c: Partial<Record<string, number>> = {}) => ({
  paid: 0,
  accepted: 0,
  refunded: 0,
  reclaimed: 0,
  released: 0,
  confirmedByBuyer: 0,
  ...c,
});
const render = (c: ReturnType<typeof counts>, firstSeenAt: string | null = null, transactionsPublic = true) =>
  renderToString(<SellerRecordCard address={SELLER} record={{ counts: c, firstSeenAt, transactionsPublic }} />)
    .replace(/<!-- -->/g, "")
    .replace(/<span class="mono">(\d+)<\/span>/g, "$1")
    .replace(/&#x27;/g, "'");

describe("SellerRecordCard", () => {
  it("shows every count including zeros, each linking to its section", () => {
    const html = render(
      counts({ paid: 5, accepted: 4, refunded: 1, released: 3, confirmedByBuyer: 1 }),
      "2025-01-01T00:00:00.000Z",
    );
    for (const text of [
      "Paid 5 times",
      "Accepted 4",
      "Refunded 1",
      "Reclaimed by buyers 0",
      "Confirmed by buyer 1",
      "Collected on timeout 2",
    ]) {
      expect(html).toContain(text);
    }
    for (const kind of ["paid", "accepted", "refunded", "reclaimed", "released"]) {
      expect(html).toContain(`/s/${SELLER}?show=${kind}`);
    }
    expect(html).toContain('aria-label="Refunded 1: see the 1 transaction"');
    expect(html).toContain("since 1 Jan 2025");
    expect(html).toContain("These are counts of on-chain facts, not a rating.");
  });

  it("shows the same counts without links when transactions are not listed", () => {
    const html = render(counts({ paid: 5, refunded: 1 }), null, false);
    expect(html).toContain("Paid 5 times");
    expect(html).toContain("Refunded 1");
    expect(html).not.toContain("?show=");
  });

  it("uses singular wording and omits the date when there is none", () => {
    const html = render(counts({ paid: 1, reclaimed: 1 }));
    expect(html).toContain("Paid 1 time");
    expect(html).toContain("Reclaimed by buyer 1");
    expect(html).not.toContain("since");
  });

  it("uses no grading, trust, score or percentage wording", () => {
    const text = render(counts({ paid: 2 })).replace(/<[^>]+>/g, " ").toLowerCase();
    for (const word of ["trusted", "verified", "safe", "score", "%"]) expect(text).not.toContain(word);
  });
});
