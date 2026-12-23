import { createHash } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  newOrderNonce,
  ORDER_NONCE_BYTES,
  orderIdFromBytes,
  orderIdToBytes,
  protectedOrderId,
} from "../src/domain/order-id";

const nonce = new Uint8Array(ORDER_NONCE_BYTES).map((_, i) => i);
const reference28 = `${"é".repeat(13)}ab`; // 28 bytes, 15 characters

const expected = (reference: string, n: Uint8Array) =>
  createHash("sha256")
    .update(Buffer.concat([Buffer.from("quay-protect/order/v1\0"), Buffer.from(`${reference}\0`), n]))
    .digest("hex");

describe("protectedOrderId", () => {
  it.each([
    ["QUAY-1", nonce],
    ["a", new Uint8Array(ORDER_NONCE_BYTES)],
    [reference28, new Uint8Array(ORDER_NONCE_BYTES).fill(255)],
  ])("matches node:crypto for %s", async (reference, n) => {
    expect(await protectedOrderId(reference, n)).toBe(expected(reference, n));
  });

  it("is deterministic and changes with any nonce byte", async () => {
    const id = await protectedOrderId("QUAY-1", nonce);
    expect(await protectedOrderId("QUAY-1", nonce)).toBe(id);
    for (let i = 0; i < ORDER_NONCE_BYTES; i++) {
      const other = nonce.slice();
      other[i] = other[i]! ^ 1;
      expect(await protectedOrderId("QUAY-1", other)).not.toBe(id);
    }
  });

  it.each(["", "a".repeat(29), `${reference28}c`])("rejects the reference %j", async (reference) => {
    await expect(protectedOrderId(reference, nonce)).rejects.toThrow();
  });

  it.each([15, 17])("rejects a %i-byte nonce", async (length) => {
    await expect(protectedOrderId("QUAY-1", new Uint8Array(length))).rejects.toThrow();
  });
});

describe("newOrderNonce", () => {
  it("returns 16 fresh random bytes", () => {
    const a = newOrderNonce();
    expect(a).toHaveLength(ORDER_NONCE_BYTES);
    expect(a).not.toEqual(newOrderNonce());
  });
});

describe("order id bytes", () => {
  it("round-trips any 32 bytes", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 32, maxLength: 32 }), (bytes) => {
        expect(orderIdToBytes(orderIdFromBytes(bytes))).toEqual(bytes);
      }),
    );
  });

  it.each(["A".repeat(64), "a".repeat(63), "a".repeat(65), "g".repeat(64)])("rejects the hex %s", (hex) => {
    expect(() => orderIdToBytes(hex)).toThrow();
  });

  it.each([31, 33])("rejects %i bytes", (length) => {
    expect(() => orderIdFromBytes(new Uint8Array(length))).toThrow();
  });
});
