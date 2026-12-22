// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PaymentLink } from "@checkout/core";

import { formatAmount } from "../app/components/CheckoutClient";
import { LogoMark } from "../app/components/Logo";
import Reveal from "../app/components/Reveal";
import { awaitingPayment, PAID_STATUSES, totalReceived } from "../lib/dashboard-metrics";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function parseHex(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function parseVars(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[match[1]!] = match[2]!.trim();
  }
  return vars;
}

function extractRuleBody(css: string, marker: string): string {
  const start = css.indexOf(marker);
  expect(start, `marker ${marker} not found`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unclosed block for ${marker}`);
}

describe("formatAmount", () => {
  it("pads whole and one-decimal amounts to two decimals without losing precision", () => {
    expect(formatAmount("25")).toBe("25.00");
    expect(formatAmount("0.4")).toBe("0.40");
    expect(formatAmount("1.2345")).toBe("1.2345");
    expect(formatAmount("480.00")).toBe("480.00");
  });
});

describe("LogoMark", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    root = undefined;
    container = undefined;
  });

  it("sets aria-label='Quay' and emits no id attributes", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<LogoMark />);
    });
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute("aria-label")).toBe("Quay");
    expect(container.innerHTML).not.toMatch(/\bid=/i);
  });
});

describe("Reveal", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;
  const origIO = globalThis.IntersectionObserver;
  const origMatchMedia = window.matchMedia;

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    root = undefined;
    container = undefined;
    globalThis.IntersectionObserver = origIO;
    window.matchMedia = origMatchMedia;
    vi.restoreAllMocks();
  });

  async function mountReveal() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<Reveal>Hello</Reveal>);
    });
    return container.firstElementChild as HTMLDivElement;
  }

  /** Without this every element sits at top 0, so the on-screen check would
   *  keep it visible and the other two guards would never be exercised. */
  function placeAt(top: number) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      top,
      bottom: top + 100,
      left: 0,
      right: 100,
      width: 100,
      height: 100,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
  }

  const observer = () =>
    vi.fn(function () {
      return { observe: vi.fn(), disconnect: vi.fn() };
    }) as unknown as typeof IntersectionObserver;

  const motion = (reduce: boolean) =>
    vi.fn().mockReturnValue({ matches: reduce }) as unknown as typeof window.matchMedia;

  it("hides an element below the fold until it scrolls into view", async () => {
    globalThis.IntersectionObserver = observer();
    window.matchMedia = motion(false);
    placeAt(5000);
    const el = await mountReveal();
    expect(el.className).toContain("reveal--armed");
  });

  it("stays visible when IntersectionObserver is unavailable", async () => {
    // @ts-expect-error simulating missing API
    globalThis.IntersectionObserver = undefined;
    window.matchMedia = motion(false);
    placeAt(5000);
    const el = await mountReveal();
    expect(el.className).toContain("reveal--visible");
  });

  it("stays visible under prefers-reduced-motion: reduce", async () => {
    globalThis.IntersectionObserver = observer();
    window.matchMedia = motion(true);
    placeAt(5000);
    const el = await mountReveal();
    expect(el.className).toContain("reveal--visible");
  });

  it("stays visible when already on screen at mount", async () => {
    globalThis.IntersectionObserver = observer();
    window.matchMedia = motion(false);
    placeAt(0);
    const el = await mountReveal();
    expect(el.className).toContain("reveal--visible");
  });
});

describe("dashboard summary metrics (mixed statuses & assets)", () => {
  const mk = (id: string, status: PaymentLink["status"], amount: string, code: "USDC" | "XLM"): PaymentLink =>
    ({
      id,
      sellerId: "s_1",
      title: id,
      amount,
      paidAmount: PAID_STATUSES.has(status) ? amount : null,
      asset: { code, issuer: code === "USDC" ? "GISSUER" : null },
      status,
      reference: `ref_${id}`,
      memo: `m_${id}`,
      createdAt: 1000,
      updatedAt: 2000,
      expiresAt: null,
    }) as unknown as PaymentLink;

  it("sums only USDC across paid statuses and excludes XLM, active, and expired", () => {
    const links: PaymentLink[] = [
      mk("1", "paid", "10", "USDC"),
      mk("2", "offramp_pending", "20", "USDC"),
      mk("3", "offramp_settled", "30", "USDC"),
      mk("4", "offramp_failed", "40", "USDC"),
      mk("5", "active", "50", "USDC"),
      mk("6", "expired", "60", "USDC"),
      mk("7", "paid", "70", "XLM"),
    ];
    expect(totalReceived(links)).toBe(100);
    expect(awaitingPayment(links)).toEqual({ count: 1, amount: 50 });
  });
});

describe("globals.css theme contrast and parity", () => {
  const css = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8");
  const darkVars = parseVars(extractRuleBody(css, ":root {"));
  const lightBody = extractRuleBody(css, ':root[data-theme="light"] {');
  const lightVars = parseVars(lightBody);
  const mediaOuter = extractRuleBody(css, "@media (prefers-color-scheme: light) {");
  const mediaInner = extractRuleBody(mediaOuter, ':root:not([data-theme="dark"]) {');
  const mediaVars = parseVars(mediaInner);

  it("keeps the light block and prefers-color-scheme media query block identical", () => {
    expect(mediaVars).toEqual(lightVars);
  });

  for (const [name, vars] of [
    ["dark", darkVars],
    ["light", lightVars],
  ] as const) {
    it(`maintains >= 4.5:1 contrast for text, muted, and accent on ink and surface (${name})`, () => {
      for (const fgKey of ["--text", "--muted", "--accent"] as const) {
        for (const bgKey of ["--ink", "--surface"] as const) {
          const ratio = contrastRatio(vars[fgKey]!, vars[bgKey]!);
          expect(ratio, `${name} ${fgKey} (${vars[fgKey]}) on ${bgKey} (${vars[bgKey]})`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
});
