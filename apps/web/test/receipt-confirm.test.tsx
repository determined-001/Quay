// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { ConfirmFromReceipt } from "../app/r/[reference]/ReceiptOrderAction";
import { api, CheckoutError } from "../lib/api";
import * as tx from "../lib/protected-tx";
import * as wallet from "../lib/wallet";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ORDER_ID = "a".repeat(64);
const CONTRACT = "CCJ7XUJWIJT6EV4OI67PFJKDIENBJB4WN3QVEHIHKRZQTWWOFACORFYF";
const prepared = { preparedId: "ppt_1", orderId: ORDER_ID, xdr: "x", networkPassphrase: "p", expiresAt: 0 };

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <ConfirmFromReceipt linkId="lnk_1" order={{ orderId: ORDER_ID, contractId: CONTRACT }} remaining="5.00 USDC" />,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  refresh.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);
const click = (label: string) => act(async () => button(label)!.click());
const alert = () => container.querySelector('[role="alert"]')?.textContent;

/** The link as the API shows it once the chain has moved the order to `state`. */
const linkIn = (state: string) =>
  ({ link: { protection: { contractId: CONTRACT, orders: [{ orderId: ORDER_ID, state }] } } }) as never;

function walletReady() {
  vi.spyOn(wallet, "connectWallet").mockResolvedValue("GBUYER");
  vi.spyOn(api, "prepareConfirm").mockResolvedValue(prepared);
  return {
    sign: vi.spyOn(wallet, "signTransaction").mockResolvedValue("signed"),
    submit: vi.spyOn(api, "submitProtected").mockResolvedValue({ txHash: "h", status: "pending" }),
  };
}

describe("paying the seller from the receipt", () => {
  it("asks twice, sends the checked call, and shows the new receipt once the order is released", async () => {
    const { sign, submit } = walletReady();
    const check = vi.spyOn(tx, "checkPreparedContractCall").mockResolvedValue(null);
    const getLink = vi.spyOn(api, "getLink").mockResolvedValue(linkIn("accepted"));

    await click("I got my order");
    expect(container.textContent).toContain("It can't be undone.");
    expect(api.prepareConfirm).not.toHaveBeenCalled();

    await click("Pay the seller 5.00 USDC");
    expect(check).toHaveBeenCalledWith(prepared, {
      source: "GBUYER",
      contractId: CONTRACT,
      functionName: "confirm",
      orderId: ORDER_ID,
    });
    expect(sign).toHaveBeenCalledWith("x", "GBUYER");
    expect(submit).toHaveBeenCalledWith("lnk_1", "ppt_1", "signed");
    expect(container.querySelector('[role="status"]')!.textContent).toContain("Waiting for Stellar to confirm it.");
    expect(container.querySelector("button")).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(refresh).not.toHaveBeenCalled();
    getLink.mockResolvedValue(linkIn("released"));
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("tells a wallet that did not pay so, and signs nothing", async () => {
    const { sign } = walletReady();
    vi.spyOn(api, "prepareConfirm").mockRejectedValue(new CheckoutError("not_found", 404, "not_found"));
    await click("I got my order");
    await click("Pay the seller 5.00 USDC");
    expect(alert()).toContain("Only the paying wallet can confirm.");
    expect(sign).not.toHaveBeenCalled();
  });

  it("never signs a call that is not the one on the page", async () => {
    const { sign, submit } = walletReady();
    vi.spyOn(tx, "checkPreparedContractCall").mockResolvedValue("order_id" as never);
    await click("I got my order");
    await click("Pay the seller 5.00 USDC");
    expect(alert()).toContain("your wallet was not asked to sign it");
    expect(sign).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("points at the transaction, and offers another try, when the network is slow", async () => {
    walletReady();
    vi.spyOn(tx, "checkPreparedContractCall").mockResolvedValue(null);
    vi.spyOn(api, "getLink").mockResolvedValue(linkIn("accepted"));
    await click("I got my order");
    await click("Pay the seller 5.00 USDC");
    await act(async () => vi.advanceTimersByTimeAsync(90_000));
    expect(container.textContent).toContain("Check the transaction before trying again.");
    expect(refresh).not.toHaveBeenCalled();
    await click("Try again");
    expect(button("Pay the seller 5.00 USDC")).toBeDefined();
  });
});
