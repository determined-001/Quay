import { Keypair } from "@stellar/stellar-sdk";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import SellerRecordPage, { generateMetadata } from "../app/s/[address]/page";
import { api, CheckoutError } from "../lib/api";
import { explorerUrl } from "../lib/explorer";

const SELLER = Keypair.random().publicKey();
const BUYER = Keypair.random().publicKey();
const tx = "ab".repeat(32);
const entry = { eventId: "1", orderId: "o", txHash: tx, ledger: 5, closedAt: "2026-12-01T00:00:00.000Z", buyer: BUYER };
const record = {
  seller: SELLER,
  contractId: "CCJ7XUJWIJT6EV4OI67PFJKDIENBJB4WN3QVEHIHKRZQTWWOFACORFYF",
  counts: { paid: 2, accepted: 1, refunded: 1, reclaimed: 0, released: 0, confirmedByBuyer: 0 },
  transactionsPublic: true,
  firstSeenAt: "2026-12-01T00:00:00.000Z",
  recent: { paid: [entry], accepted: [], refunded: [entry], reclaimed: [], released: [] },
} as never;

const render = async (address = SELLER, show?: string) =>
  renderToString(
    await SellerRecordPage({ params: Promise.resolve({ address }), searchParams: Promise.resolve({ show }) }),
  ).replace(/<!-- -->/g, "");
const on = () => vi.stubEnv("PROTECTED_PAYMENTS_ENABLED", "true");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("seller record page", () => {
  it("is not found with the flag off or an invalid address", async () => {
    await expect(render()).rejects.toThrow();
    on();
    await expect(render("nope")).rejects.toThrow();
  });

  it("opens the section named by ?show and links every transaction to the explorer", async () => {
    on();
    vi.spyOn(api, "getSellerRecord").mockResolvedValue(record);
    const html = await render(SELLER, "refunded");
    expect(html).toMatch(/<details id="refunded"[^>]*open=""/);
    expect(html).not.toMatch(/<details id="paid"[^>]*open=""/);
    expect(html).toContain(explorerUrl(tx));
    expect(html).toContain("Show more");
    expect(html).not.toContain(BUYER);
    const meta = await generateMetadata({ params: Promise.resolve({ address: SELLER }) });
    expect(meta.description).toContain("paid 2, refunded 1, reclaimed 0");
  });

  it("shows totals only, and says so, unless the seller lists their transactions", async () => {
    on();
    vi.spyOn(api, "getSellerRecord").mockResolvedValue({
      ...(record as object),
      transactionsPublic: false,
      recent: { paid: [], accepted: [], refunded: [], reclaimed: [], released: [] },
    } as never);
    const html = await render();
    expect(html).toContain("This page shows totals only.");
    expect(html).not.toContain("<details");
    expect(html).not.toContain("Show more");
  });

  it("says so when there are none, and when the API cannot be reached", async () => {
    on();
    const get = vi.spyOn(api, "getSellerRecord").mockRejectedValue(new CheckoutError("not_found", 404, "no"));
    expect(await render()).toContain("No protected payments for this address yet.");
    get.mockRejectedValue(new CheckoutError("unreachable", 0, "down"));
    expect(await render()).toContain("Unable to load this seller record");
  });
});
