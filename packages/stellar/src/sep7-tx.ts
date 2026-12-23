// SEP-7 `tx` URIs, so a mobile wallet can sign the protected pay call.
//
// The pay call is built for one buyer (its source account and sequence number), so the order is:
//   1. ask the buyer for their address (paste it, or connect a wallet)
//   2. prepare (4.76)
//   3. show the QR if it fits
//   4. otherwise offer "Open in wallet on this phone" (the `uri` as a link)
//   5. otherwise offer "Pay from a browser wallet" (5.57)
// Never fall back to a plain payment to the seller: a protected link shows no classic QR.

/** Just under QR version 40-L byte capacity. */
export const MAX_QR_URI_BYTES = 2900;
const MAX_MSG_CHARS = 300;

export interface Sep7TxInput {
  xdr: string;
  networkPassphrase: string;
  callback?: string;
  pubkey?: string;
  msg?: string;
}

/** `origin_domain` and `signature` are not supported: signing needs a server-held key. */
export function buildSep7TxUri({ xdr, networkPassphrase, callback, pubkey, msg }: Sep7TxInput): string {
  if (callback && new URL(callback).protocol !== "https:") {
    throw new Error("SEP-7 callback must be an https URL");
  }
  if (msg && [...msg].length > MAX_MSG_CHARS) {
    throw new Error(`SEP-7 msg is limited to ${MAX_MSG_CHARS} characters`);
  }
  // Order as the spec lists them.
  const params: Array<[string, string | undefined]> = [
    ["xdr", xdr],
    ["callback", callback && `url:${callback}`],
    ["pubkey", pubkey],
    ["msg", msg],
    ["network_passphrase", networkPassphrase],
  ];
  return `web+stellar:tx?${params
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}=${encodeURIComponent(value!)}`)
    .join("&")}`;
}

export function protectedPayRequest(
  prepared: { xdr: string },
  options: {
    callbackUrl: string;
    buyer: string;
    networkPassphrase: string;
    linkTitle: string;
  },
): { kind: "qr" | "too_large"; uri: string } {
  const msg = [...`Pay ${options.linkTitle} into protection`].slice(0, MAX_MSG_CHARS).join("");
  const uri = buildSep7TxUri({
    xdr: prepared.xdr,
    networkPassphrase: options.networkPassphrase,
    callback: options.callbackUrl,
    pubkey: options.buyer,
    msg,
  });
  return { kind: new TextEncoder().encode(uri).length > MAX_QR_URI_BYTES ? "too_large" : "qr", uri };
}
