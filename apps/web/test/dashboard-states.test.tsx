// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import HomeView from "../app/components/dashboard/HomeView";
import PaymentsView from "../app/components/dashboard/PaymentsView";
import type { PaymentLink } from "../lib/api";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};

// An active link, so rendering it never asks for an off-ramp preview.
const link = {
  id: "l_1",
  title: "Logo design",
  amount: "50",
  asset: { code: "USDC", issuer: "GISSUER" },
  status: "active",
  createdAt: 1000,
  updatedAt: 2000,
  expiresAt: null,
} as unknown as PaymentLink;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

type State = { links: PaymentLink[]; loading: boolean; fetchError: string | null };

const states: Array<[string, State]> = [
  ["while loading", { links: [], loading: true, fetchError: null }],
  ["on a fetch error", { links: [], loading: false, fetchError: "Could not load" }],
  ["with no links", { links: [], loading: false, fetchError: null }],
];

describe("Home summary figures", () => {
  const render = (state: State) =>
    act(async () =>
      root.render(
        <HomeView
          {...state}
          onRetry={noop}
          trustline={null}
          kyc={null}
          now={3000}
          alerts={null}
          onNavigate={noop}
          onOpenPayments={noop}
          onCreate={noop}
        />,
      ),
    );

  it.each(states)("are absent %s", async (_name, state) => {
    await render(state);
    expect(container.querySelector(".figure")).toBeNull();
  });

  it("are shown once there are links", async () => {
    await render({ links: [link], loading: false, fetchError: null });
    expect(container.querySelector(".figure")).not.toBeNull();
  });
});

describe("Payments empty state", () => {
  const render = (state: State) =>
    act(async () =>
      root.render(
        <PaymentsView
          {...state}
          onRetry={noop}
          filter="all"
          onFilter={noop}
          alerts={null}
          onCreate={noop}
          copied={null}
          onCopy={noop}
          onCashOut={noop}
          onPendingTransfer={noop}
          cashOutBlocked={false}
          anchorAuth={null}
          now={3000}
        />,
      ),
    );

  const EMPTY = "No payment links yet";

  it("is shown with no links", async () => {
    await render({ links: [], loading: false, fetchError: null });
    expect(container.textContent).toContain(EMPTY);
  });

  it.each(states.slice(0, 2))("is not shown %s", async (_name, state) => {
    await render(state);
    expect(container.textContent).not.toContain(EMPTY);
  });
});
