// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PublicRecordCard from "../app/components/dashboard/PublicRecordCard";
import { api } from "../lib/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const box = () => host.querySelector("input") as HTMLInputElement;
const show = () => act(async () => root.render(<PublicRecordCard address="GSELLER" />));

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(api, "getSellerSettings").mockResolvedValue({ showTransactions: false });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("PublicRecordCard", () => {
  it("starts from the saved choice and saves a new one", async () => {
    const save = vi.spyOn(api, "saveSellerSettings").mockResolvedValue({ showTransactions: true });
    await show();
    expect([box().checked, box().disabled]).toEqual([false, false]);
    await act(async () => box().click());
    expect(save).toHaveBeenCalledWith({ showTransactions: true });
    expect(box().checked).toBe(true);
    expect(host.textContent).toContain("/s/GSELLER/badge.svg");
  });

  it("goes back to the saved choice when saving fails", async () => {
    vi.spyOn(api, "saveSellerSettings").mockRejectedValue(new Error("down"));
    await show();
    await act(async () => box().click());
    expect(box().checked).toBe(false);
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Nothing changed");
  });

  it("cannot be changed before the saved choice is known", async () => {
    vi.spyOn(api, "getSellerSettings").mockRejectedValue(new Error("down"));
    await show();
    expect(box().disabled).toBe(true);
    expect(host.querySelector("[role=alert]")).not.toBeNull();
  });
});
