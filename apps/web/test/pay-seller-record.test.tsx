import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import PayPage from "../app/pay/[id]/page";
import { api } from "../lib/api";

// The checkout draws the card itself, so the counts can move with the order.
vi.mock("../app/components/CheckoutClient", () => ({
  default: ({ record }: { record: object | null }) => (
    <p>pay here{record ? ", record with protected payments" : ""}</p>
  ),
}));

const data = (protection: object | null) =>
  ({
    link: { id: "l", destination: "GSELLER", asset: { code: "USDC" }, title: "t", amount: "1", protection },
    request: {},
  }) as never;
const record = {
  counts: { paid: 1, accepted: 0, refunded: 0, reclaimed: 0, released: 0 },
  firstSeenAt: null,
} as never;
const page = async () =>
  renderToString(await PayPage({ params: Promise.resolve({ id: "l" }), searchParams: Promise.resolve({}) }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("pay page seller record", () => {
  it("shows the card on a protected link, and stays payable when the record fails", async () => {
    vi.stubEnv("PROTECTED_PAYMENTS_ENABLED", "true");
    vi.spyOn(api, "getLink").mockResolvedValue(data({ acceptSecs: 3600, releaseSecs: 3600 }));
    const get = vi.spyOn(api, "getSellerRecord").mockResolvedValue(record);
    expect(await page()).toContain("record with protected payments");

    get.mockRejectedValue(new Error("down"));
    const html = await page();
    expect(html).toContain("pay here");
    expect(html).not.toContain("record with protected payments");
  });

  it("asks for nothing on a plain link or with the flag off", async () => {
    const get = vi.spyOn(api, "getSellerRecord");
    const link = vi.spyOn(api, "getLink").mockResolvedValue(data({ acceptSecs: 3600, releaseSecs: 3600 }));
    expect(await page()).not.toContain("record with protected payments");
    vi.stubEnv("PROTECTED_PAYMENTS_ENABLED", "true");
    link.mockResolvedValue(data(null));
    await page();
    expect(get).not.toHaveBeenCalled();
  });
});
