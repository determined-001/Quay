// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("qrcode.react", () => ({ QRCodeSVG: () => <svg data-testid="qr" /> }));

import CheckoutClient from "../app/components/CheckoutClient";
import { currentOrder } from "../app/components/ProtectedCheckout";
import { api, CheckoutError, type LinkWithRequest, type ProtectionView } from "../lib/api";
import * as tx from "../lib/protected-tx";
import * as wallet from "../lib/wallet";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

type Order = ProtectionView["orders"][number];
const SELLER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const ORDER_ID = "a".repeat(64);
const CONTRACT = "CCJ7XUJWIJT6EV4OI67PFJKDIENBJB4WN3QVEHIHKRZQTWWOFACORFYF";
const HOUR = 3_600_000;

const order = (o: Partial<Order> = {}): Order => ({
  orderId: ORDER_ID,
  state: "held",
  amount: "5",
  remaining: "5",
  acceptDeadline: Date.now() + HOUR,
  releaseAt: null,
  duplicate: false,
  ...o,
});

function data(orders: Order[], link: object = {}): LinkWithRequest {
  return {
    link: {
      id: "lnk_1",
      destination: SELLER,
      title: "Leather sandals",
      amount: "5.00",
      asset: { code: "USDC", issuer: "G" },
      status: "active",
      expiresAt: Date.now() + HOUR,
      protection: { contractId: CONTRACT, cap: "50", acceptSecs: 3 * 86_400, releaseSecs: 7 * 86_400, orders },
      ...link,
    },
    request: { uri: "web+stellar:pay?destination=G", memo: "123" },
  } as unknown as LinkWithRequest;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function show(initial: LinkWithRequest) {
  vi.spyOn(api, "getLink").mockResolvedValue(initial);
  await act(async () => root.render(<CheckoutClient initial={initial} />));
}
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);
const click = (label: string) => act(async () => button(label)!.click());
const prepared = { preparedId: "ppt_1", orderId: ORDER_ID, xdr: "x", networkPassphrase: "p", expiresAt: 0 };

describe("protected checkout", () => {
  it("never offers a plain transfer, which would skip the contract", async () => {
    await show(data([]));
    expect(button("Pay 5.00 USDC")).toBeDefined();
    expect(container.textContent).toContain("The seller has 3 days to accept");
    expect(container.querySelector('[data-testid="qr"]')).toBeNull();
    expect(container.querySelector('a[href^="web+stellar:pay"]')).toBeNull();
    expect(container.textContent).not.toContain("Memo");
  });

  it("checks every argument of the payment before the wallet sees it", async () => {
    vi.spyOn(wallet, "connectWallet").mockResolvedValue("GBUYER");
    vi.spyOn(api, "prepareProtectedPay").mockResolvedValue(prepared);
    const check = vi.spyOn(tx, "checkPreparedContractCall").mockResolvedValue(null);
    const sign = vi.spyOn(wallet, "signTransaction").mockResolvedValue("signed");
    vi.spyOn(api, "submitProtected").mockResolvedValue({ txHash: "h", status: "pending" });
    await show(data([]));
    await click("Pay 5.00 USDC");
    expect(check).toHaveBeenCalledWith(prepared, {
      source: "GBUYER",
      contractId: CONTRACT,
      functionName: "pay",
      payArgs: {
        buyer: "GBUYER",
        seller: SELLER,
        orderId: ORDER_ID,
        amountStroops: 50_000_000n,
        acceptSecs: 3 * 86_400,
        releaseSecs: 7 * 86_400,
      },
    });
    expect(sign).toHaveBeenCalledWith("x", "GBUYER");
    // Posted: nothing on the page can ask for a second payment.
    expect(container.textContent).toContain("Waiting for Stellar to confirm it.");
    expect(button("Pay 5.00 USDC")).toBeUndefined();
  });

  it("says a cancelled wallet request was cancelled, not that the service is down", async () => {
    vi.spyOn(wallet, "connectWallet").mockResolvedValue("GBUYER");
    vi.spyOn(api, "prepareProtectedPay").mockResolvedValue(prepared);
    vi.spyOn(tx, "checkPreparedContractCall").mockResolvedValue(null);
    vi.spyOn(wallet, "signTransaction").mockRejectedValue({ code: -4, message: "The user rejected this request." });
    await show(data([]));
    await click("Pay 5.00 USDC");
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("cancelled. Nothing was sent.");
    expect(button("Pay 5.00 USDC")!.disabled).toBe(false);
  });

  it("offers the money back only once the accept window has closed", async () => {
    await show(data([order()]));
    expect(container.textContent).toContain("Waiting for the seller to accept");
    expect(button("Take back 5.00 USDC")).toBeUndefined();

    await show(data([order({ acceptDeadline: Date.now() - HOUR })]));
    act(() => root.unmount());
    root = createRoot(container);
    await show(data([order({ acceptDeadline: Date.now() - HOUR })]));
    expect(container.textContent).toContain("The seller didn't accept in time");
    expect(button("Take back 5.00 USDC")).toBeDefined();
  });

  it("keeps the money reachable after the link itself has expired", async () => {
    await show(data([order({ acceptDeadline: Date.now() - HOUR })], { status: "expired", expiresAt: Date.now() - HOUR }));
    expect(button("Take back 5.00 USDC")).toBeDefined();
    expect(container.textContent).not.toContain("has expired");
  });

  it("waits for the ledger when the deadline has only just passed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    vi.spyOn(wallet, "connectWallet").mockResolvedValue("GANY");
    vi.spyOn(tx, "checkPreparedContractCall").mockResolvedValue(null);
    vi.spyOn(wallet, "signTransaction").mockResolvedValue("signed");
    vi.spyOn(api, "submitProtected").mockResolvedValue({ txHash: "h", status: "pending" });
    const prepare = vi
      .spyOn(api, "prepareReclaim")
      .mockRejectedValueOnce(new CheckoutError("conflict", 409, "accept_deadline_not_passed"))
      .mockResolvedValue(prepared);
    await show(data([order({ acceptDeadline: Date.now() - 60_000 })]));
    await click("Take back 5.00 USDC");
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Waiting for Stellar to confirm it.");
  });

  it("asks twice before paying the seller, and refuses a wallet that did not pay", async () => {
    vi.spyOn(wallet, "connectWallet").mockResolvedValue("GOTHER");
    const prepare = vi.spyOn(api, "prepareConfirm").mockRejectedValue(new CheckoutError("not_found", 404, "not_found"));
    await show(data([order({ state: "accepted", releaseAt: Date.now() + HOUR })]));
    await click("I got my order");
    expect(prepare).not.toHaveBeenCalled();
    expect(container.textContent).toContain("It can't be undone.");
    await click("Pay the seller 5.00 USDC");
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("Only the paying wallet can confirm.");
  });

  it("shows the order with money in it ahead of closed ones", () => {
    const closed = order({ orderId: "b".repeat(64), state: "reclaimed" });
    expect(currentOrder([closed, order()])?.orderId).toBe(ORDER_ID);
    expect(currentOrder([closed])?.state).toBe("reclaimed");
    expect(currentOrder([])).toBeNull();
  });
});
