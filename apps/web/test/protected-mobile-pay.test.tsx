// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isValidStellarAddress,
  MAX_QR_URI_LENGTH,
  ProtectedMobilePay,
} from "../app/components/ProtectedMobilePay";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("ProtectedMobilePay", () => {
  it("validates G-addresses strictly before calling prepare", async () => {
    expect(isValidStellarAddress("not-an-address")).toBe(false);

    const prepare = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<ProtectedMobilePay prepare={prepare} />);
    });

    const trigger = container.querySelector("button")!;
    await act(async () => {
      trigger.click();
    });

    const input = container.querySelector("input")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "bad-address");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const form = container.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(prepare).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Enter a valid Stellar G-address.");

    await act(async () => root.unmount());
  });

  it("renders no QR and shows fallback when URI exceeds 2900 characters", async () => {
    const longUri = `web+stellar:tx?xdr=${"A".repeat(MAX_QR_URI_LENGTH)}`;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ProtectedMobilePay
          prepare={vi.fn()}
          initialPrepared={{
            uri: longUri,
            xdr: "AAAA",
            expiresAtMs: Date.now() + 60_000,
          }}
        />,
      );
    });

    expect(container.querySelector("svg")).toBeNull();
    expect(container.textContent).toContain("too large for a QR code");
    expect(container.textContent).toContain("Open in wallet");
    expect(container.textContent).toContain("Copy transaction");
    expect(container.textContent).toContain("Freighter or xBull");

    await act(async () => root.unmount());
  });

  it("replaces an expired code with 'Make a new code'", async () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-22T12:00:00Z").getTime();
    vi.setSystemTime(start);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ProtectedMobilePay
          prepare={vi.fn()}
          initialPrepared={{
            uri: "web+stellar:tx?xdr=AAAA",
            xdr: "AAAA",
            expiresAtMs: start + 5_000,
          }}
        />,
      );
    });

    expect(container.querySelector("svg")).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(5_100);
    });

    expect(container.querySelector("svg")).toBeNull();
    expect(container.textContent).toContain("Make a new code");

    await act(async () => root.unmount());
  });
});
