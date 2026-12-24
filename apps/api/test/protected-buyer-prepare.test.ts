import { describe, expect, it } from "vitest";
import type { ProtectedOrder } from "@checkout/core";
import { ProtectedPaymentService } from "../src/services/protected-payment-service";

const NOW = 1_800_000_000_000;
const buyer = "GBUYER";
const other = "GOTHER";
const orderId = "a".repeat(64);

function service(over: Partial<ProtectedOrder> = {}, options: { check?: string; preparedFor?: string; missing?: boolean } = {}) {
  const order = {
    orderId,
    linkId: "lnk_1",
    buyer,
    seller: "GSELLER",
    asset: { code: "USDC", issuer: "GISSUER" },
    remaining: "10",
    state: "held",
    acceptDeadline: NOW / 1000 - 1,
    ...over,
  } as ProtectedOrder;
  const call = async () => {
    if (options.missing) throw new Error("Account not found: GOTHER");
    return { xdr: "x", hash: "h", networkPassphrase: "p", feeStroops: 1, expiresAt: NOW / 1000 + 300 };
  };
  return new ProtectedPaymentService({
    links: { findById: async () => ({ id: "lnk_1" }) } as never,
    orders: { findByOrderId: async () => order } as never,
    prepared: {
      create: async () => {},
      findByOrderId: async () => (options.preparedFor ? { linkId: options.preparedFor } : null),
    } as never,
    client: { buildReclaim: call, buildConfirm: call } as never,
    preflight: async () => (options.check ? { ok: false, reason: options.check as never, message: "" } : { ok: true }),
    send: async () => ({ status: "PENDING" }),
    networkPassphrase: "p",
    now: () => NOW,
  });
}

describe("protected payments: reclaim", () => {
  it("lets anyone send it after the deadline, and says whether they are the buyer", async () => {
    await expect(service().prepareReclaim("lnk_1", orderId, buyer)).resolves.toMatchObject({ isBuyer: true });
    await expect(service().prepareReclaim("lnk_1", orderId, other)).resolves.toMatchObject({ isBuyer: false });
  });

  it("refuses before the deadline and in any other state", async () => {
    await expect(service({ acceptDeadline: NOW / 1000 }).prepareReclaim("lnk_1", orderId, buyer)).rejects.toThrow("accept_deadline_not_passed");
    await expect(service({ state: "accepted" }).prepareReclaim("lnk_1", orderId, buyer)).rejects.toThrow("not_held");
    await expect(service({ state: "refunded" }).prepareReclaim("lnk_1", orderId, buyer)).rejects.toThrow("order_closed");
  });

  it("names a buyer who cannot receive and a source that does not exist", async () => {
    await expect(service({}, { check: "buyer_no_trustline" }).prepareReclaim("lnk_1", orderId, buyer)).rejects.toThrow("buyer_cannot_receive");
    await expect(service({}, { missing: true }).prepareReclaim("lnk_1", orderId, other)).rejects.toThrow("source_account_missing");
  });

  it("reaches an unmatched order only through the link that prepared it", async () => {
    await expect(service({ linkId: null }, { preparedFor: "lnk_1" }).prepareReclaim("lnk_1", orderId, buyer)).resolves.toMatchObject({ orderId });
    await expect(service({ linkId: null }, { preparedFor: "lnk_2" }).prepareReclaim("lnk_1", orderId, buyer)).rejects.toThrow("not_found");
  });
});

describe("protected payments: confirm", () => {
  it("answers only the paying wallet, and only once accepted", async () => {
    await expect(service({ state: "accepted" }).prepareConfirm("lnk_1", orderId, buyer)).resolves.toMatchObject({ orderId });
    await expect(service({ state: "accepted" }).prepareConfirm("lnk_1", orderId, other)).rejects.toThrow("not_found");
    await expect(service().prepareConfirm("lnk_1", orderId, buyer)).rejects.toThrow("not_accepted");
    await expect(service({ state: "released" }).prepareConfirm("lnk_1", orderId, buyer)).rejects.toThrow("order_closed");
  });
});
