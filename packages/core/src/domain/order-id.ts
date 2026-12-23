// Order ids for `quay-protect`.
//
// The contract's `pay` takes a 32-byte `order_id` and refuses one it has seen.
// It knows nothing about the link or the price, so an id derived from the public
// reference alone would let anyone call `pay` first with that id and a dust
// amount, and the real buyer's payment would then fail as a duplicate. The secret
// nonce is what stops the id being guessed.
//
// Rules for callers:
// - the API makes a fresh nonce for every prepare and stores it with the
//   prepared transaction
// - an order id is never published before it is paid; the public link response
//   does not carry an unpaid one
// - if `pay` fails with contract error 6 `OrderExists`, the client prepares
//   again, which gives a new nonce
// - after payment, the receipt may show reference and nonce, so anyone can
//   recompute the id
// One link can therefore have more than one order.

export const ORDER_NONCE_BYTES = 16;

const ORDER_ID_BYTES = 32;
const MAX_REFERENCE_BYTES = 28;
const DOMAIN_TAG = "quay-protect/order/v1";
const ORDER_ID_RE = /^[0-9a-f]{64}$/;

export function newOrderNonce(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(ORDER_NONCE_BYTES));
}

/** SHA-256(tag || 0x00 || reference || 0x00 || nonce), as 64 lowercase hex chars. */
export async function protectedOrderId(reference: string, nonce: Uint8Array): Promise<string> {
  const encoder = new TextEncoder();
  const ref = encoder.encode(reference);
  if (ref.length === 0 || ref.length > MAX_REFERENCE_BYTES) {
    throw new Error(`Reference must be 1 to ${MAX_REFERENCE_BYTES} bytes, got ${ref.length}`);
  }
  if (nonce.length !== ORDER_NONCE_BYTES) {
    throw new Error(`Nonce must be ${ORDER_NONCE_BYTES} bytes, got ${nonce.length}`);
  }
  const preimage = new Uint8Array([...encoder.encode(DOMAIN_TAG), 0, ...ref, 0, ...nonce]);
  return toHex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", preimage)));
}

export function orderIdToBytes(hex: string): Uint8Array {
  if (!ORDER_ID_RE.test(hex)) {
    throw new Error("Order id must be 64 lowercase hex characters");
  }
  return Uint8Array.from({ length: ORDER_ID_BYTES }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

export function orderIdFromBytes(bytes: Uint8Array): string {
  if (bytes.length !== ORDER_ID_BYTES) {
    throw new Error(`Order id must be ${ORDER_ID_BYTES} bytes, got ${bytes.length}`);
  }
  return toHex(bytes);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
