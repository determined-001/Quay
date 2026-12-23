import { describe, expect, it } from "vitest";
import { buildSep7TxUri, MAX_QR_URI_BYTES, protectedPayRequest } from "../src/sep7-tx";

const options = {
  callbackUrl: "https://api.example/relay",
  buyer: "GBUYER",
  networkPassphrase: "Test SDF Network ; September 2015",
  linkTitle: "Lamp & shade",
};

describe("buildSep7TxUri", () => {
  it("orders and encodes the parameters", () => {
    const { uri } = protectedPayRequest({ xdr: "AA+/=" }, options);
    expect(uri).toBe(
      "web+stellar:tx?xdr=AA%2B%2F%3D&callback=url%3Ahttps%3A%2F%2Fapi.example%2Frelay&pubkey=GBUYER" +
        "&msg=Pay%20Lamp%20%26%20shade%20into%20protection" +
        "&network_passphrase=Test%20SDF%20Network%20%3B%20September%202015",
    );
  });

  it("refuses an http callback and a long msg", () => {
    const base = { xdr: "A", networkPassphrase: "n" };
    expect(() => buildSep7TxUri({ ...base, callback: "http://x.example" })).toThrow("https");
    expect(() => buildSep7TxUri({ ...base, msg: "x".repeat(301) })).toThrow("300");
  });

  it("reports a URI too large for a QR code but still returns it", () => {
    const result = protectedPayRequest({ xdr: "A".repeat(MAX_QR_URI_BYTES) }, options);
    expect(result.kind).toBe("too_large");
    expect(result.uri.startsWith("web+stellar:tx?xdr=AAA")).toBe(true);
  });
});
