import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReclaimClient, type ReclaimOrderView } from "../app/pay/[id]/reclaim/ReclaimClient";

const HELD_ORDER: ReclaimOrderView = {
  orderId: "a".repeat(64),
  amount: "25.00",
  assetCode: "USDC",
  state: "held",
  acceptDeadline: 1_700_000_100,
};

describe("ReclaimClient", () => {
  it("disables reclaim button while held before deadline plus margin", () => {
    const html = renderToString(
      <ReclaimClient order={HELD_ORDER} serverNowSecs={1_700_000_105} marginSecs={10} />,
    );
    expect(html).toContain("to accept. You can take your money back after that.");
    expect(html).toContain("disabled");
  });

  it("enables reclaim button when held past deadline plus margin", () => {
    const html = renderToString(
      <ReclaimClient order={HELD_ORDER} serverNowSecs={1_700_000_111} marginSecs={10} />,
    );
    expect(html).toContain("This goes back to the wallet that paid.");
    expect(html).toContain("Take my money back");
    expect(html).not.toContain('disabled=""');
  });

  it("shows different-wallet note without rendering any buyer address", () => {
    const html = renderToString(
      <ReclaimClient
        order={HELD_ORDER}
        serverNowSecs={1_700_000_200}
        differentWallet={true}
      />,
    );
    expect(html).toContain("You are signing from a different wallet.");
    expect(html).toContain("This wallet pays the network fee.");
    expect(html).not.toMatch(/G[A-Z2-7]{55}/);
  });

  it("disables button and shows stays-held alert when buyer lacks USDC trustline", () => {
    const html = renderToString(
      <ReclaimClient
        order={HELD_ORDER}
        serverNowSecs={1_700_000_200}
        buyerMissingTrustline={true}
      />,
    );
    const text = html.replace(/&#x27;/g, "'");
    expect(text).toContain("has no USDC trustline");
    expect(text).toContain("It stays held.");
    expect(html).toContain('role="alert"');
    expect(html).toContain("disabled");
  });

  it("renders accepted, reclaimed, refunded, and released states with no button", () => {
    const accepted = renderToString(
      <ReclaimClient
        order={{ ...HELD_ORDER, state: "accepted", acceptedAt: 1_700_000_050, releaseAt: 1_700_005_000 }}
        serverNowSecs={1_700_000_200}
      />,
    );
    expect(accepted).not.toContain("Take my money back");
    expect(accepted.replace(/&#x27;/g, "'")).toContain("can't be taken back here");

    const reclaimed = renderToString(
      <ReclaimClient
        order={{ ...HELD_ORDER, state: "reclaimed", closedAt: 1_700_000_300, txHash: "deadbeef" }}
        serverNowSecs={1_700_000_400}
      />,
    );
    expect(reclaimed).toContain("Your money was sent back");
    expect(reclaimed).toContain("deadbeef");
    expect(reclaimed).not.toContain("Take my money back");

    const refunded = renderToString(
      <ReclaimClient order={{ ...HELD_ORDER, state: "refunded" }} serverNowSecs={1_700_000_400} />,
    );
    expect(refunded).toContain("This order was refunded to the wallet that paid.");

    const released = renderToString(
      <ReclaimClient order={{ ...HELD_ORDER, state: "released" }} serverNowSecs={1_700_000_400} />,
    );
    expect(released).toContain("This order was released to the seller.");
  });
});
