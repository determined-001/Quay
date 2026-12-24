import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProtectedPayButton } from "../app/components/ProtectedPayButton";

describe("ProtectedPayButton", () => {
  it("renders the protected pay label and respects disabled state", () => {
    const html = renderToString(
      <ProtectedPayButton
        linkId="lnk_123"
        contractId="CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
        amount="25.00"
        assetCode="USDC"
      />,
    );
    expect(html).toContain("Pay 25.00 USDC (protected)");
    expect(html).not.toContain('disabled=""');

    const disabledHtml = renderToString(
      <ProtectedPayButton
        linkId="lnk_123"
        contractId="CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
        amount="25.00"
        assetCode="USDC"
        disabled={true}
      />,
    );
    expect(disabledHtml).toContain("disabled");
  });
});
