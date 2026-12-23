import { describe, expect, it } from "vitest";
import { PROTECT_ERRORS, QuayProtectBindings } from "../src/index";

const NAMES = [
  "InvalidConfig",
  "InvalidAmount",
  "AmountAboveCap",
  "AcceptWindowOutOfBounds",
  "ReleaseWindowOutOfBounds",
  "OrderExists",
  "OrderNotFound",
  "NotHeld",
  "NotAccepted",
  "OrderClosed",
  "AcceptDeadlinePassed",
  "AcceptDeadlineNotPassed",
  "ReleaseNotDue",
  "RefundExceedsRemaining",
  "SelfPayment",
  "Overflow",
];

describe("generated quay-protect bindings", () => {
  it("carry the 16 error codes with the contract's names", () => {
    expect(Object.entries(PROTECT_ERRORS).map(([code, e]) => [Number(code), (e as { message: string }).message])).toEqual(
      NAMES.map((name, i) => [i + 1, name]),
    );
  });

  it("describe exactly the nine functions of the design", () => {
    const client = new QuayProtectBindings({
      contractId: "CCJ7XUJWIJT6EV4OI67PFJKDIENBJB4WN3QVEHIHKRZQTWWOFACORFYF",
      networkPassphrase: "Test SDF Network ; September 2015",
      rpcUrl: "https://soroban-testnet.stellar.org",
    });
    expect(client.spec.funcs().map((f: { name(): { toString(): string } }) => f.name().toString()).sort()).toEqual([
      "__constructor",
      "accept",
      "config",
      "confirm",
      "get_order",
      "pay",
      "reclaim",
      "refund",
      "release",
    ]);
  });
});
