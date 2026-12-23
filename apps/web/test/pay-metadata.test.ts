import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateMetadata } from "../app/pay/[id]/page";
import { GET, PreviewCard } from "../app/pay/[id]/preview/route";
import { api, CheckoutError, type LinkWithRequest } from "../lib/api";
import { shortenAddress } from "../lib/protected-payments";

const SELLER_ADDRESS = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const BUYER_ADDRESS = "GBUYERSECRETADDRESS1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const BASE_LINK: LinkWithRequest = {
  link: {
    id: "lnk_prot_1",
    reference: "REF_PROT_1",
    sellerId: "sel_secret_name",
    destination: SELLER_ADDRESS,
    muxedId: null,
    title: "Handcrafted Wallet",
    amount: "120.00",
    asset: { code: "USDC", issuer: null },
    status: "active",
    isDemo: false,
    txHash: null,
    payer: BUYER_ADDRESS,
    paidAmount: null,
    overpaidAmount: null,
    offrampJobId: null,
    offrampTargetCurrency: null,
    offrampStatus: null,
    offrampIndicativeRate: null,
    offrampRate: null,
    offrampRateDelta: null,
    offrampFeeAmount: null,
    offrampFeeCurrency: null,
    offrampFeeSource: null,
    offrampNetTargetAmount: null,
    expiresAt: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
  },
  request: {
    uri: `web+stellar:pay?destination=${SELLER_ADDRESS}`,
    destination: SELLER_ADDRESS,
    amount: "120.00",
    asset: { code: "USDC", issuer: null },
    memo: "REF_PROT_1",
  },
};

const PROTECTED_LINK: LinkWithRequest = {
  ...BASE_LINK,
  protection: {
    enabled: true,
    sellerRecord: { paid: 14, refunded: 2, reclaimed: 1 },
  },
};

describe("pay link metadata and preview card", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "");
    vi.stubEnv("PROTECTED_PAYMENTS_ENABLED", "");
    vi.stubEnv("NEXT_PUBLIC_STELLAR_NETWORK", "testnet");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe("generateMetadata", () => {
    it("returns openGraph.images and seller-record description for a protected link when NEXT_PUBLIC flag is on", async () => {
      vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
      vi.spyOn(api, "getLink").mockResolvedValue(PROTECTED_LINK);

      const meta = await generateMetadata({ params: Promise.resolve({ id: "lnk_prot_1" }) });

      expect(meta.title).toBe("Handcrafted Wallet: 120.00 USDC");
      expect(meta.description).toBe(
        "Protected payment. Seller record: paid 14, refunded 2, reclaimed 1. Counts, not a rating.",
      );
      expect(meta.openGraph?.title).toBe("Handcrafted Wallet: 120.00 USDC");
      expect(meta.openGraph?.description).toBe(
        "Protected payment. Seller record: paid 14, refunded 2, reclaimed 1. Counts, not a rating.",
      );
      expect(meta.openGraph?.images).toEqual([
        { url: "/pay/lnk_prot_1/preview", width: 1200, height: 630 },
      ]);
    });

    it("supports server-only PROTECTED_PAYMENTS_ENABLED flag and top-level sellerRecord", async () => {
      vi.stubEnv("PROTECTED_PAYMENTS_ENABLED", "true");
      vi.spyOn(api, "getLink").mockResolvedValue({
        ...BASE_LINK,
        sellerRecord: { paid: 3, refunded: 0, reclaimed: 0 },
      });

      const meta = await generateMetadata({ params: Promise.resolve({ id: "lnk_prot_1" }) });

      expect(meta.description).toBe(
        "Protected payment. Seller record: paid 3, refunded 0, reclaimed 0. Counts, not a rating.",
      );
      expect(meta.openGraph?.images).toEqual([
        { url: "/pay/lnk_prot_1/preview", width: 1200, height: 630 },
      ]);
    });

    it("inherits default site card (no openGraph.images) for a plain link even when flag is on", async () => {
      vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
      vi.spyOn(api, "getLink").mockResolvedValue(BASE_LINK);

      const meta = await generateMetadata({ params: Promise.resolve({ id: "lnk_plain" }) });

      expect(meta).toEqual({ title: "Handcrafted Wallet: 120.00 USDC" });
      expect(meta.openGraph).toBeUndefined();
      expect(meta.description).toBeUndefined();
    });

    it("inherits default site card when protection is explicitly disabled", async () => {
      vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
      vi.spyOn(api, "getLink").mockResolvedValue({
        ...BASE_LINK,
        protection: { enabled: false, sellerRecord: { paid: 5, refunded: 1, reclaimed: 0 } },
      });

      const meta = await generateMetadata({ params: Promise.resolve({ id: "lnk_disabled" }) });

      expect(meta).toEqual({ title: "Handcrafted Wallet: 120.00 USDC" });
      expect(meta.openGraph).toBeUndefined();
    });

    it("inherits default site card when protected-payments flag is off", async () => {
      vi.spyOn(api, "getLink").mockResolvedValue(PROTECTED_LINK);

      const meta = await generateMetadata({ params: Promise.resolve({ id: "lnk_prot_1" }) });

      expect(meta).toEqual({ title: "Handcrafted Wallet: 120.00 USDC" });
      expect(meta.openGraph).toBeUndefined();
      expect(meta.description).toBeUndefined();
    });

    it("returns a plain fallback title without throwing on fetch error", async () => {
      vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
      vi.spyOn(api, "getLink").mockRejectedValue(new CheckoutError("not_found", 404, "Not found"));

      const meta = await generateMetadata({ params: Promise.resolve({ id: "missing" }) });

      expect(meta).toEqual({ title: "Payment link" });
      expect(meta.openGraph).toBeUndefined();
    });
  });

  describe("GET /pay/[id]/preview", () => {
    it("returns 404 when the protected-payments flag is off without calling the API", async () => {
      const spy = vi.spyOn(api, "getLink").mockResolvedValue(PROTECTED_LINK);

      const res = await GET(new Request("http://localhost/pay/lnk_prot_1/preview"), {
        params: Promise.resolve({ id: "lnk_prot_1" }),
      });

      expect(res.status).toBe(404);
      expect(spy).not.toHaveBeenCalled();
    });

    it("returns 404 for a plain link when flag is on", async () => {
      vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
      vi.spyOn(api, "getLink").mockResolvedValue(BASE_LINK);

      const res = await GET(new Request("http://localhost/pay/lnk_plain/preview"), {
        params: Promise.resolve({ id: "lnk_plain" }),
      });

      expect(res.status).toBe(404);
    });

    it("returns 404 when the link is missing or API errors", async () => {
      vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
      vi.spyOn(api, "getLink").mockRejectedValue(new CheckoutError("not_found", 404, "Missing"));

      const res = await GET(new Request("http://localhost/pay/missing/preview"), {
        params: Promise.resolve({ id: "missing" }),
      });

      expect(res.status).toBe(404);
    });

    it("returns a 1200x630 PNG with 5-minute cache headers for a protected link with flag on", async () => {
      vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
      vi.spyOn(api, "getLink").mockResolvedValue(PROTECTED_LINK);

      const res = await GET(new Request("http://localhost/pay/lnk_prot_1/preview"), {
        params: Promise.resolve({ id: "lnk_prot_1" }),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=300");

      const bytes = new Uint8Array(await res.arrayBuffer());
      // PNG signature: 137 80 78 71 13 10 26 10
      expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    });
  });

  describe("PreviewCard rendering and privacy", () => {
    it("shortens the seller address and excludes buyer data and seller name on testnet", () => {
      const html = renderToStaticMarkup(
        PreviewCard({
          data: PROTECTED_LINK,
          record: { paid: 14, refunded: 2, reclaimed: 1 },
          isTestnet: true,
        }),
      );

      expect(shortenAddress(SELLER_ADDRESS)).toBe("GA5Z…KZVN");
      expect(html).toContain("Handcrafted Wallet");
      expect(html).toContain("120.00");
      expect(html).toContain("USDC");
      expect(html).toContain("Protected payment");
      expect(html).toContain("Counts of on-chain facts, not a rating");
      expect(html).toContain("Testnet: no real money");
      expect(html).not.toContain("Not yet audited");
      expect(html).toContain("GA5Z…KZVN");
      expect(html).not.toContain(SELLER_ADDRESS);
      expect(html).not.toContain(BUYER_ADDRESS);
      expect(html).not.toContain("sel_secret_name");
    });

    it("shows mainnet notice when isTestnet is false", () => {
      const html = renderToStaticMarkup(
        PreviewCard({
          data: PROTECTED_LINK,
          record: { paid: 8, refunded: 1, reclaimed: 0 },
          isTestnet: false,
        }),
      );

      expect(html).toContain("Not yet audited");
      expect(html).not.toContain("Testnet: no real money");
    });
  });
});
