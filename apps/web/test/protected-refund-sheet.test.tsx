// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProtectedRefundSheet from "../app/components/ProtectedRefundSheet";
import { api, type ProtectionView } from "../lib/api";
import * as tx from "../lib/protected-tx";
import { hasRefundableAmount } from "../lib/refunds";
import * as wallet from "../lib/wallet";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const orderId = "a".repeat(64);
const protection: ProtectionView = {
  contractId: "C1",
  cap: "50",
  acceptSecs: 86_400,
  releaseSecs: 259_200,
  orders: [
    { orderId, state: "accepted", amount: "20", remaining: "20", buyer: "GBUYER", acceptDeadline: 0, releaseAt: 4_000_000_000_000, duplicate: false },
  ],
};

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
  vi.restoreAllMocks();
});

const render = () =>
  act(async () => {
    root.render(<ProtectedRefundSheet linkId="lnk_1" seller="GSELLER" orderId={orderId} protection={protection} onClose={() => {}} />);
  });
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);

function type(value: string) {
  const input = container.querySelector<HTMLInputElement>("#prefund-amount")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ProtectedRefundSheet", () => {
  it("shows the stored buyer in full and offers no destination input", async () => {
    await render();
    expect(container.querySelector(".refund-dest code")!.textContent).toBe("GBUYER");
    expect(container.querySelectorAll('input[type="text"], input:not([type])')).toHaveLength(0);
  });

  it("checks a part amount against what is still held, and signs that exact amount", async () => {
    vi.spyOn(wallet, "connectWallet").mockResolvedValue("GSELLER");
    const prepare = vi.spyOn(api, "prepareProtectedRefund").mockResolvedValue({ preparedId: "p", orderId, xdr: "x", networkPassphrase: "p", expiresAt: 0 });
    const check = vi.spyOn(tx, "checkPreparedContractCall").mockResolvedValue(null);
    vi.spyOn(wallet, "signTransaction").mockResolvedValue("signed");
    vi.spyOn(api, "submitProtected").mockResolvedValue({ txHash: "h", status: "pending" });
    await render();
    act(() => container.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1]!.click());
    type("20.0000001");
    expect(button("Refund and sign")!.disabled).toBe(true);
    type("7.5");
    expect(container.textContent).toContain("leaves 12.5 USDC");
    await act(async () => button("Refund and sign")!.click());
    expect(prepare).toHaveBeenCalledWith("lnk_1", orderId, "7.5");
    expect(check.mock.calls[0]![1]).toMatchObject({ functionName: "refund", amountStroops: 75_000_000n, source: "GSELLER" });
    expect(container.textContent).toContain("Waiting for the network");
    expect(button("Refund and sign")).toBeUndefined();
  });

  it("keeps the classic refund closed until the contract releases the money", () => {
    const link = (state: string) => ({ status: "paid" as const, paidAmount: "20", protection: { orders: [{ state }] } });
    expect(hasRefundableAmount(link("held"))).toBe(false);
    expect(hasRefundableAmount(link("accepted"))).toBe(false);
    expect(hasRefundableAmount(link("released"))).toBe(true);
  });
});
