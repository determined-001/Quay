// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AcceptSheet from "../app/components/AcceptSheet";
import { api, type ProtectionView } from "../lib/api";
import * as tx from "../lib/protected-tx";
import * as wallet from "../lib/wallet";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const protection = (acceptDeadline: number): ProtectionView => ({
  contractId: "C1",
  cap: "50",
  acceptSecs: 86_400,
  releaseSecs: 259_200,
  orders: [
    { orderId: "a".repeat(64), state: "held", amount: "20", remaining: "20", acceptDeadline, releaseAt: null, duplicate: false },
  ],
});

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

const render = (deadline = Date.now() + 3_600_000) =>
  act(async () => {
    root.render(<AcceptSheet linkId="lnk_1" seller="GSELLER" amount="20" protection={protection(deadline)} onClose={() => {}} />);
  });

const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);
const prepared = { preparedId: "ppt_1", orderId: "a".repeat(64), xdr: "x", networkPassphrase: "p", expiresAt: 0 };

describe("AcceptSheet", () => {
  it("refuses another wallet without preparing anything", async () => {
    vi.spyOn(wallet, "connectWallet").mockResolvedValue("GOTHER");
    const prepare = vi.spyOn(api, "prepareAccept");
    await render();
    await act(async () => button("Accept and sign")!.click());
    expect(container.textContent).toContain("Connect the wallet that receives");
    expect(button("Accept and sign")).toBeUndefined();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("does not sign a transaction that fails the check", async () => {
    vi.spyOn(wallet, "connectWallet").mockResolvedValue("GSELLER");
    vi.spyOn(api, "prepareAccept").mockResolvedValue(prepared);
    vi.spyOn(tx, "checkPreparedContractCall").mockResolvedValue("contract");
    const sign = vi.spyOn(wallet, "signTransaction");
    await render();
    await act(async () => button("Accept and sign")!.click());
    expect(container.textContent).toContain("your wallet was not asked to sign it");
    expect(sign).not.toHaveBeenCalled();
  });

  it("never offers to sign again once the transaction is posted", async () => {
    vi.spyOn(wallet, "connectWallet").mockResolvedValue("GSELLER");
    vi.spyOn(api, "prepareAccept").mockResolvedValue(prepared);
    vi.spyOn(tx, "checkPreparedContractCall").mockResolvedValue(null);
    vi.spyOn(wallet, "signTransaction").mockResolvedValue("signed");
    const submit = vi.spyOn(api, "submitProtected").mockResolvedValue({ txHash: "h", status: "pending" });
    await render();
    await act(async () => button("Accept and sign")!.click());
    expect(submit).toHaveBeenCalledWith("lnk_1", "ppt_1", "signed");
    expect(container.textContent).toContain("Waiting for the network");
    expect(button("Accept and sign")).toBeUndefined();
  });

  it("offers nothing once the accept window has closed", async () => {
    await render(Date.now() - 1000);
    expect(button("Accept and sign")).toBeUndefined();
    expect(container.textContent).toContain("accept window has closed");
  });
});
