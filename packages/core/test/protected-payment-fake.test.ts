import { describe, expect, it } from "vitest";
import {
  InMemoryProtectedPayments,
  reduceProtectEvents,
  type ProtectionConfig,
} from "../src/index";

const usdc = { code: "USDC", issuer: "GISSUER" };
const config: ProtectionConfig = {
  contractId: "CPROTECT",
  token: usdc,
  bounds: {
    maxAmount: "50",
    minAcceptSecs: 60,
    maxAcceptSecs: 7_776_000,
    minReleaseSecs: 60,
    maxReleaseSecs: 7_776_000,
  },
};

const orderId = "a".repeat(64);

describe("InMemoryProtectedPayments", () => {
  it("runs pay, accept, partial refund, and confirm", async () => {
    const fake = new InMemoryProtectedPayments(config);
    fake.setLedgerTime(1_700_000_000);
    const pay = await fake.preparePay({
      buyer: "GBUYER",
      seller: "GSELLER",
      orderId,
      amount: "10",
      acceptSecs: 3600,
      releaseSecs: 7200,
      maxTime: 1_700_003_600,
    });
    fake.execute(pay, "GBUYER");

    const accept = await fake.prepareAccept({
      seller: "GSELLER",
      orderId,
      maxTime: 1_700_003_600,
    });
    fake.execute(accept, "GSELLER");

    const refund = await fake.prepareRefund({
      seller: "GSELLER",
      orderId,
      amount: "2",
      maxTime: 1_700_003_600,
    });
    fake.execute(refund, "GSELLER");

    const confirm = await fake.prepareConfirm({
      buyer: "GBUYER",
      orderId,
      maxTime: 1_700_003_600,
    });
    fake.execute(confirm, "GBUYER");

    const order = await fake.getOrder(orderId);
    expect(order?.state).toBe("released");
    expect(order?.remaining).toBe("0");
    expect(order?.refundedTotal).toBe("2");
    expect(order?.releasedAmount).toBe("8");
  });

  it("rejects wrong signers", async () => {
    const fake = new InMemoryProtectedPayments(config);
    const pay = await fake.preparePay({
      buyer: "GBUYER",
      seller: "GSELLER",
      orderId,
      amount: "10",
      acceptSecs: 3600,
      releaseSecs: 7200,
      maxTime: 1_700_003_600,
    });
    expect(() => fake.execute(pay, "GSELLER")).toThrow();
    fake.execute(pay, "GBUYER");

    const accept = await fake.prepareAccept({
      seller: "GSELLER",
      orderId,
      maxTime: 1_700_003_600,
    });
    expect(() => fake.execute(accept, "GBUYER")).toThrow();
  });

  it("emits events that reduce to the fake order state", async () => {
    const fake = new InMemoryProtectedPayments(config);
    fake.setLedgerTime(1_700_000_000);
    const pay = await fake.preparePay({
      buyer: "GBUYER",
      seller: "GSELLER",
      orderId,
      amount: "10",
      acceptSecs: 3600,
      releaseSecs: 7200,
      maxTime: 1_700_003_600,
    });
    fake.execute(pay, "GBUYER");
    const accept = await fake.prepareAccept({
      seller: "GSELLER",
      orderId,
      maxTime: 1_700_003_600,
    });
    fake.execute(accept, "GSELLER");
    fake.setLedgerTime(1_700_010_800);
    const release = await fake.prepareRelease({
      source: "GANYONE",
      orderId,
      maxTime: 1_700_014_400,
    });
    fake.execute(release, "GANYONE");

    const page = await fake.fetchEvents({ cursor: "0" }, 100);
    const reduced = reduceProtectEvents(page.events);
    expect(reduced.orders.get(orderId)?.state).toBe("released");
  });
});
