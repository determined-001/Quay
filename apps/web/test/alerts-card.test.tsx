// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AlertsCard from "../app/components/dashboard/AlertsCard";
import { api, CheckoutError, type SellerAlerts } from "../lib/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
const click = (label: string) => act(async () => button(label)!.click());
const type = (id: string, value: string) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
async function show(state: SellerAlerts | Error) {
  const get = vi.spyOn(api, "getSellerAlerts");
  if (state instanceof Error) get.mockRejectedValue(state);
  else get.mockResolvedValue(state);
  await act(async () => root.render(<AlertsCard />));
}

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("AlertsCard", () => {
  it("is absent where this deployment has no email service", async () => {
    await show(new CheckoutError("server_error", 501, "alerts_disabled"));
    expect(host.innerHTML).toBe("");
  });

  it("asks for an address, then its code, then says where alerts go", async () => {
    await show({ email: null, pendingEmail: null });
    const ask = vi.spyOn(api, "requestAlertCode").mockResolvedValue({ email: null, pendingEmail: "ada@example.com" });
    const confirm = vi.spyOn(api, "confirmAlertCode").mockResolvedValue({ email: "ada@example.com", pendingEmail: null });
    await type("alerts-email", "ada@example.com");
    await click("Send me a code");
    expect(ask).toHaveBeenCalledWith("ada@example.com");
    expect(host.textContent).toContain("Code sent to ada@example.com");
    expect(host.textContent).not.toContain("Alerts go to");

    await type("alerts-code", "123456");
    await click("Confirm");
    expect(confirm).toHaveBeenCalledWith("123456");
    expect(host.textContent).toContain("Alerts go to ada@example.com");
  });

  it("says a wrong code is wrong, and lets the seller try again", async () => {
    await show({ email: null, pendingEmail: "ada@example.com" });
    vi.spyOn(api, "confirmAlertCode").mockRejectedValue(new CheckoutError("server_error", 400, "wrong_code"));
    await type("alerts-code", "000000");
    await click("Confirm");
    expect(host.querySelector("[role=alert]")!.textContent).toContain("That code isn't right");
    expect(button("Confirm")!.disabled).toBe(false);
  });

  it("stops alerts", async () => {
    await show({ email: "ada@example.com", pendingEmail: null });
    vi.spyOn(api, "stopAlerts").mockResolvedValue({ email: null, pendingEmail: null });
    await click("Stop alerts");
    expect(host.textContent).not.toContain("ada@example.com");
  });
});
