import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The flag is read once, when the module loads.
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED = "true";
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import ReceiptPage from "../app/r/[reference]/page";
import { api, CheckoutError, type PublicReceipt, type ReceiptOrder } from "../lib/api";

const AT = Date.UTC(2026, 11, 24, 17, 1);
const HOUR = 3_600_000;

const order = (o: Partial<ReceiptOrder> = {}): ReceiptOrder => ({
  orderId: "a".repeat(64),
  contractId: "CCJ7XUJWIJT6EV4OI67PFJKDIENBJB4WN3QVEHIHKRZQTWWOFACORFYF",
  state: "held",
  amount: "5",
  held: "5",
  returned: "0",
  released: "0",
  paidAt: AT,
  acceptDeadline: Date.now() + HOUR,
  releaseAt: null,
  events: [{ kind: "paid", amount: "5", txHash: "1".repeat(64), at: AT }],
  ...o,
});

async function page(orders: ReceiptOrder[], Page = ReceiptPage): Promise<string> {
  vi.spyOn(api, "getReceipt").mockResolvedValue({
    reference: "pl_1",
    title: "Leather sandals",
    amount: "5",
    asset: { code: "USDC", issuer: null },
    status: "active",
    txHash: null,
    payer: null,
    paidAmount: null,
    paidWith: null,
    orders,
    linkId: "lnk_1",
    createdAt: AT,
    updatedAt: AT,
  } satisfies PublicReceipt);
  const html = renderToString(await Page({ params: Promise.resolve({ reference: "pl_1" }) }));
  return html.replace(/<!-- -->/g, "");
}

const HASH = "1".repeat(64);
const TAKE_BACK = 'href="/pay/lnk_1/reclaim"';
const CONFIRM = "I got my order";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("receipt for a protected payment", () => {
  it("says the money is held, and until when the seller can accept", async () => {
    const html = await page([order()]);
    expect(html).toContain("The seller has until");
    expect(html).toContain("Still held by the contract");
    expect(html).toContain("24 Dec 2026, 17:01 UTC");
    expect(html).not.toContain("Paid to the seller");
  });

  it("says it can go back once the seller has missed the deadline", async () => {
    expect(await page([order({ acceptDeadline: Date.now() - HOUR })])).toContain("accept in time. All of it can go back");
  });

  it("accounts for a part refund and a release, with a transaction for each step", async () => {
    const steps = ["paid", "accepted", "refunded", "confirmed"] as const;
    const html = await page([
      order({
        state: "released",
        held: "0",
        returned: "2",
        released: "3",
        events: steps.map((kind, i) => ({ kind, amount: ["5", "0", "2", "3"][i]!, txHash: String(i).repeat(64), at: AT + i })),
      }),
    ]);
    expect(html).toContain("Seller refunded 2.00 USDC");
    expect(html).toContain("Buyer confirmed the order, 3.00 USDC paid to the seller");
    expect(html).not.toContain("Still held");
    for (const i of [0, 1, 2, 3]) expect(html).toContain(String(i).repeat(64));
  });

  it("never says the buyer confirmed when the time simply ran out", async () => {
    const html = await page([
      order({ state: "released", held: "0", released: "5", events: [{ kind: "released", amount: "5", txHash: "2".repeat(64), at: AT }] }),
    ]);
    expect(html).toContain("Time to confirm ran out");
    expect(html).not.toContain("Buyer confirmed");
  });

  it.each([
    [{ state: "held" }, "pill--held", "The seller has until"],
    [{ state: "accepted", releaseAt: Date.now() + HOUR }, "pill--accepted", "The seller accepted. They are paid when"],
    [{ state: "refunded", held: "0", returned: "5" }, "pill--none", "sent all of it back to the wallet that paid"],
    [{ state: "reclaimed", held: "0", returned: "5" }, "pill--reclaimed", "All of it went back to the wallet that paid"],
    [{ state: "released", held: "0", released: "5" }, "pill--released", "This order is complete."],
  ] satisfies [Partial<ReceiptOrder>, string, string][])("says where a %o order stands", async (o, pill, sentence) => {
    const html = await page([order(o)]);
    expect(html).toContain(`class="pill ${pill}"`);
    expect(html).toContain(sentence);
  });

  it("never says settled while the contract holds the money", async () => {
    expect(await page([order()])).not.toMatch(/settled/i);
    expect(await page([order({ state: "accepted", releaseAt: Date.now() + HOUR })])).not.toMatch(/settled/i);
  });

  it("offers the money back only once the accept deadline has passed", async () => {
    vi.useFakeTimers({ now: AT, toFake: ["Date"] });
    expect(await page([order({ acceptDeadline: AT + 1 })])).not.toContain(TAKE_BACK);
    expect(await page([order({ acceptDeadline: AT })])).toContain(TAKE_BACK);
    expect(await page([order({ state: "reclaimed", held: "0", returned: "5", acceptDeadline: AT })])).not.toContain(TAKE_BACK);
  });

  it("offers to confirm only while the order is accepted", async () => {
    expect(await page([order({ state: "accepted", releaseAt: Date.now() + HOUR })])).toContain(CONFIRM);
    for (const state of ["held", "refunded", "reclaimed", "released"] as const) {
      expect(await page([order({ state })])).not.toContain(CONFIRM);
    }
  });

  it("links each step and the contract on the deployment's own network", async () => {
    expect(await page([order()])).toContain(`https://stellar.expert/explorer/testnet/tx/${HASH}`);
    vi.stubEnv("NEXT_PUBLIC_STELLAR_NETWORK", "public");
    const html = await page([order()]);
    expect(html).toContain(`https://stellar.expert/explorer/public/tx/${HASH}`);
    expect(html).toContain("https://stellar.expert/explorer/public/contract/CCJ7");
  });

  it("offers nothing to sign while protected payments are off", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "false");
    const { api: freshApi } = await import("../lib/api");
    const { default: FreshPage } = await import("../app/r/[reference]/page");
    for (const o of [order({ acceptDeadline: AT }), order({ state: "accepted", releaseAt: AT })]) {
      vi.spyOn(freshApi, "getReceipt").mockImplementation((ref) => api.getReceipt(ref));
      const html = await page([o], FreshPage);
      expect(html).toContain("Leather sandals");
      expect(html).not.toContain(TAKE_BACK);
      expect(html).not.toContain(CONFIRM);
    }
  });

  it("numbers the payments when a link was paid twice", async () => {
    const html = await page([order(), order({ orderId: "b".repeat(64) })]);
    expect(html).toContain("Payment 1 of 2");
    expect(html).toContain("Payment 2 of 2");
  });
});

describe("a receipt that can't be shown", () => {
  const render = async (err: Error) => {
    vi.spyOn(api, "getReceipt").mockRejectedValue(err);
    return renderToString(await ReceiptPage({ params: Promise.resolve({ reference: "pl_1" }) }));
  };
  it("tells a missing receipt from an API that is down", async () => {
    expect(await render(new CheckoutError("not_found", 404, "not_found"))).toContain("Receipt not found");
    expect(await render(new Error("fetch failed"))).toContain("Unable to load this receipt");
  });
});
