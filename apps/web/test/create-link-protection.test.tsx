// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CreateLinkSheet from "../app/components/dashboard/CreateLinkSheet";
import { api } from "../lib/api";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const config = {
  contractId: "C1",
  cap: "50",
  acceptSecs: { min: 86_400, max: 3 * 86_400 },
  releaseSecs: { min: 3 * 86_400, max: 14 * 86_400 },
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function open(onSubmit = vi.fn().mockResolvedValue({ id: "lnk_1" })) {
  await act(async () => {
    root.render(<CreateLinkSheet onClose={() => {}} onSubmit={onSubmit} />);
  });
  return onSubmit;
}

const el = <T extends Element>(selector: string) => container.querySelector(selector) as T;

function type(selector: string, value: string) {
  const input = el<HTMLInputElement>(selector);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const submit = () => act(async () => el<HTMLButtonElement>('button[type="submit"]').click());

describe("create-link protection option", () => {
  it("is absent when the flag is off or the bounds cannot be read", async () => {
    const read = vi.spyOn(api, "getProtectConfig").mockRejectedValue(new Error("down"));
    await open();
    expect(el('input[type="checkbox"]')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(container);
    vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
    await open();
    expect(read).toHaveBeenCalled();
    expect(el('input[type="checkbox"]')).toBeNull();
  });

  it("offers only windows inside the contract's bounds and sends them in USDC", async () => {
    vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
    vi.spyOn(api, "getProtectConfig").mockResolvedValue(config);
    const onSubmit = await open();
    const box = el<HTMLInputElement>('input[type="checkbox"]');
    expect(box.checked).toBe(false);
    act(() => box.click());
    const options = [...el("#nl-accept").querySelectorAll("option")].map((o) => o.textContent);
    expect(options).toEqual(["1 day", "3 days"]);
    expect(el<HTMLSelectElement>("#nl-asset").disabled).toBe(true);

    type("#nl-title", "Bag");
    type("#nl-amount", "51");
    await submit();
    expect(el('[role="alert"]').textContent).toContain("limited to 50 USDC");
    expect(onSubmit).not.toHaveBeenCalled();

    type("#nl-amount", "20");
    await submit();
    expect(onSubmit).toHaveBeenCalledWith({
      title: "Bag",
      amount: "20",
      assetCode: "USDC",
      protection: { acceptSecs: 86_400, releaseSecs: 3 * 86_400 },
    });
  });

  it("offers windows of minutes on testnet only, and never picks one by default", async () => {
    vi.stubEnv("NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED", "true");
    const day = 86_400;
    vi.spyOn(api, "getProtectConfig").mockResolvedValue({
      ...config,
      acceptSecs: { min: 60, max: 7 * day },
      releaseSecs: { min: 60, max: 14 * day },
    });
    await open();
    act(() => el<HTMLInputElement>('input[type="checkbox"]').click());
    const options = () => [...el("#nl-accept").querySelectorAll("option")].map((o) => o.textContent);
    expect(options()).toEqual(["1 minute", "10 minutes", "1 day", "3 days", "7 days"]);
    expect(el<HTMLSelectElement>("#nl-accept").value).toBe(String(day));

    act(() => root.unmount());
    root = createRoot(container);
    vi.stubEnv("NEXT_PUBLIC_STELLAR_NETWORK", "public");
    await open();
    act(() => el<HTMLInputElement>('input[type="checkbox"]').click());
    expect(options()).toEqual(["1 day", "3 days", "7 days"]);
  });
});
