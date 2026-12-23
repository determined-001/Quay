import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  formatProtectionWindow,
  PROTECTION_COPY,
  ProtectionExplainer,
} from "../app/components/ProtectionExplainer";

describe("formatProtectionWindow", () => {
  it("formats whole days and whole hours", () => {
    expect(formatProtectionWindow(3 * 86_400)).toBe("3 days");
    expect(formatProtectionWindow(86_400)).toBe("1 day");
    expect(formatProtectionWindow(36 * 3_600)).toBe("36 hours");
    expect(formatProtectionWindow(3_600)).toBe("1 hour");
  });

  it("returns null for missing or non-positive values", () => {
    expect(formatProtectionWindow(null)).toBeNull();
    expect(formatProtectionWindow(undefined)).toBeNull();
    expect(formatProtectionWindow(0)).toBeNull();
    expect(formatProtectionWindow(-3600)).toBeNull();
  });
});

describe("ProtectionExplainer", () => {
  it("renders full copy and formatted windows for a protected payable link", () => {
    const html = renderToString(
      <ProtectionExplainer
        enabled={true}
        payable={true}
        protection={{ acceptSecs: 36 * 3_600, releaseSecs: 3 * 86_400, orders: [] }}
      />,
    );
    const text = html.replace(/&#x27;/g, "'");

    expect(text).toContain(PROTECTION_COPY.heading);
    expect(text).toContain(PROTECTION_COPY.heldByContract);
    expect(text).toContain(PROTECTION_COPY.acceptWindow("36 hours"));
    expect(text).toContain(PROTECTION_COPY.releaseWindow("3 days"));
    expect(text).toContain(PROTECTION_COPY.refundDestination);
    expect(text).toContain(PROTECTION_COPY.smallPrint);
    expect(text).toContain(PROTECTION_COPY.howItWorksLabel);
    expect(html).toContain("pay-choice");
  });

  it("drops only the sentence for a missing window field", () => {
    const noAccept = renderToString(
      <ProtectionExplainer
        enabled={true}
        payable={true}
        protection={{ acceptSecs: null, releaseSecs: 3 * 86_400, orders: [] }}
      />,
    );
    expect(noAccept).not.toContain("after you pay to accept the order");
    expect(noAccept).toContain("after 3 days");

    const noRelease = renderToString(
      <ProtectionExplainer
        enabled={true}
        payable={true}
        protection={{ acceptSecs: 36 * 3_600, releaseSecs: undefined, orders: [] }}
      />,
    );
    expect(noRelease).toContain("36 hours after you pay");
    expect(noRelease).not.toContain("when you confirm, or after");
  });

  it("does not render when flag is off, link is plain, expired, or has orders", () => {
    expect(
      renderToString(
        <ProtectionExplainer
          enabled={false}
          payable={true}
          protection={{ acceptSecs: 36 * 3_600, releaseSecs: 3 * 86_400, orders: [] }}
        />,
      ),
    ).toBe("");
    expect(renderToString(<ProtectionExplainer enabled={true} payable={true} protection={null} />)).toBe("");
    expect(
      renderToString(
        <ProtectionExplainer
          enabled={true}
          payable={false}
          protection={{ acceptSecs: 36 * 3_600, releaseSecs: 3 * 86_400, orders: [] }}
        />,
      ),
    ).toBe("");
    expect(
      renderToString(
        <ProtectionExplainer
          enabled={true}
          payable={true}
          protection={{ acceptSecs: 36 * 3_600, releaseSecs: 3 * 86_400, orders: [{ id: "1" }] }}
        />,
      ),
    ).toBe("");
  });

  it("makes no promises about guarantees, insurance, arbitration, or dispute resolution", () => {
    const html = renderToString(
      <ProtectionExplainer
        enabled={true}
        payable={true}
        protection={{ acceptSecs: 36 * 3_600, releaseSecs: 3 * 86_400, orders: [] }}
      />,
    ).toLowerCase();

    for (const forbidden of ["guarantee", "insured", "dispute resolution", "arbiter"]) {
      expect(html).not.toContain(forbidden);
    }
  });
});
