import { describe, expect, it } from "vitest";
import {
  PROTECTED_WEBHOOK_EVENT_MAP,
  protectedOrderPayload,
  type ProtectedWebhookOrderInput,
} from "../src/services/protected-webhooks";

const LINK = { id: "lnk_1", reference: "REF-1" };
const ORDER: ProtectedWebhookOrderInput = {
  orderId: "a".repeat(64),
  contractId: "CCONTRACT",
  state: "held",
  amount: "50.00",
  asset: { code: "USDC", issuer: "GISSUER" },
  buyer: "GBUYER",
  acceptDeadline: 1_700_086_400,
  releaseAt: null,
};

describe("protectedOrderPayload", () => {
  it("maps all six contract event kinds to the five webhook event names", () => {
    expect(PROTECTED_WEBHOOK_EVENT_MAP).toEqual({
      paid: "order.held",
      accepted: "order.accepted",
      refunded: "order.refunded",
      reclaimed: "order.reclaimed",
      confirmed: "order.released",
      released: "order.released",
    });
  });

  it("includes duplicate: true on order.held for duplicate orders", () => {
    const p = protectedOrderPayload(
      LINK,
      { ...ORDER, duplicate: true },
      { kind: "paid", remaining: "50.00", txHash: "tx1", ledgerClosedAt: 1_700_000_000 },
    );
    expect(p.event).toBe("order.held");
    expect(p.data.duplicate).toBe(true);
    expect(p.data.ledgerClosedAt).toBe(new Date(1_700_000_000 * 1000).toISOString());
    expect(p.data.acceptDeadline).toBe(new Date(1_700_086_400 * 1000).toISOString());
    expect(p.data.releaseAt).toBeNull();
  });

  it("sets releasedBy for buyer confirm and window release", () => {
    const buyer = protectedOrderPayload(
      LINK,
      { ...ORDER, state: "released", releaseAt: 1_700_200_000 },
      { kind: "confirmed", remaining: "0", txHash: "tx_c", ledgerClosedAt: 1_700_100_000 },
    );
    expect(buyer.event).toBe("order.released");
    expect(buyer.data.releasedBy).toBe("buyer");

    const window = protectedOrderPayload(
      LINK,
      { ...ORDER, state: "released", releaseAt: 1_700_200_000 },
      { kind: "released", remaining: "0", txHash: "tx_r", ledgerClosedAt: 1_700_200_010 },
    );
    expect(window.event).toBe("order.released");
    expect(window.data.releasedBy).toBe("window");
  });

  it("includes refundAmount and takes remaining verbatim from event data", () => {
    const p = protectedOrderPayload(
      LINK,
      { ...ORDER, state: "held" },
      {
        kind: "refunded",
        remaining: "35.00",
        refundAmount: "15.00",
        txHash: "tx_ref",
        ledgerClosedAt: 1_700_005_000,
      },
    );
    expect(p.event).toBe("order.refunded");
    expect(p.data.refundAmount).toBe("15.00");
    expect(p.data.remaining).toBe("35.00");
  });

  it("contains only the allowed payload keys (no seller name or link title)", () => {
    const p = protectedOrderPayload(
      LINK,
      ORDER,
      { kind: "accepted", remaining: "50.00", txHash: "tx_acc", ledgerClosedAt: 1_700_001_000 },
    );
    expect(Object.keys(p.data).sort()).toEqual([
      "acceptDeadline",
      "amount",
      "asset",
      "buyer",
      "contractId",
      "ledgerClosedAt",
      "linkId",
      "orderId",
      "reference",
      "releaseAt",
      "remaining",
      "state",
      "txHash",
    ]);
  });
});
