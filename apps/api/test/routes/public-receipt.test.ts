import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { publicRoutes } from "../../src/routes/public";
import { applyProtectEvent, type ProtectedOrder, type ProtectEvent } from "@checkout/core";
import { DrizzleProtectedOrderRepository } from "../../src/repos/index";
import { createTestContainer, type TestContainer } from "../setup";

// ---------------------------------------------------------------------------
//  GET /r/:reference — the public receipt.
//
//  A receipt is served to anyone holding the link, so what it must NOT carry
//  matters as much as what it does: the seller's identity and the off-ramp
//  economics stay off it.
// ---------------------------------------------------------------------------

let container: TestContainer;
let app: Hono;

beforeAll(async () => {
  container = await createTestContainer();
  app = new Hono();
  app.route("/r", publicRoutes(container));
});

afterAll(() => {
  container.client.close();
});

async function paidLink(over: Record<string, unknown> = {}) {
  const seller = container.seller;
  const link = await container.links.create({
    id: `lnk_${Math.random().toString(36).slice(2, 10)}`,
    reference: `pl_${Math.random().toString(36).slice(2, 10)}`,
    sellerId: seller.id,
    destination: seller.wallet,
    muxedId: null,
    title: "Receipt test",
    amount: "10",
    asset: { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
    expiresAt: null,
  });
  Object.assign(link, { status: "paid", txHash: "tx_paid_1", payer: "GBUYER", paidAmount: "10" }, over);
  await container.links.save(link);
  return link;
}

describe("GET /r/:reference", () => {
  it("does not leak the seller or off-ramp economics onto a public receipt", async () => {
    const link = await paidLink();
    const res = await app.request(`/r/${link.reference}`);
    const body = (await res.json()) as Record<string, unknown>;

    // The link is only there when a protected payment has a next step to offer.
    expect(body.linkId).toBeNull();
    for (const leak of ["sellerId", "offrampRate", "offrampFeeAmount", "offrampNetTargetAmount"]) {
      expect(body).not.toHaveProperty(leak);
    }
  });

  // Issue 4.66: a buyer who spent XLM to deliver USDC needs to see that on the
  // receipt, because their wallet shows the XLM leaving, not the USDC arriving.
  it("reports the source side of each path payment as paidWith", async () => {
    const link = await paidLink();
    await container.links.recordPayment({
      linkId: link.id,
      txHash: "tx_path_receipt",
      operationId: "op_path_receipt",
      payer: "GBUYER",
      amount: "10.0000000",
      asset: { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
      ledger: 7,
      sourceAsset: { code: "XLM", issuer: null },
      sourceAmount: "24.1234567",
      createdAt: Date.now(),
    });

    const res = await app.request(`/r/${link.reference}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.paidWith).toEqual([{ asset: { code: "XLM", issuer: null }, amount: "24.1234567" }]);
  });

  it("returns paidWith null when every payment was a plain payment", async () => {
    const link = await paidLink();
    await container.links.recordPayment({
      linkId: link.id,
      txHash: "tx_plain_receipt",
      operationId: "op_plain_receipt",
      payer: "GBUYER",
      amount: "10.0000000",
      asset: { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
      ledger: 8,
      createdAt: Date.now(),
    });

    const res = await app.request(`/r/${link.reference}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toHaveProperty("paidWith", null);
  });

  it("404s an unpaid link — an unpaid link is not a receipt", async () => {
    const seller = container.seller;
    const link = await container.links.create({
      id: "lnk_unpaid_receipt",
      reference: "pl_unpaid_receipt",
      sellerId: seller.id,
      destination: seller.wallet,
      muxedId: null,
      title: "Unpaid",
      amount: "10",
      asset: { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
      expiresAt: null,
    });

    const res = await app.request(`/r/${link.reference}`);
    expect(res.status).toBe(404);
  });
});

describe("GET /r/:reference for a protected payment", () => {
  const USDC = { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" };
  const PAID_AT = 1_700_000_000;
  const base = { contractId: "CPROTECT", ledger: 5, buyer: "GBUYERWALLET" };

  /** A protected link with these events applied to one order. Returns the raw receipt response. */
  async function receiptAfter(orderId: string, steps: Array<Partial<ProtectEvent> & { kind: ProtectEvent["kind"] }>) {
    const orders = new DrizzleProtectedOrderRepository(container.db);
    const { seller } = container;
    const link = await container.links.create({
      id: `lnk_${orderId}`,
      reference: `pl_${orderId}`,
      sellerId: seller.id,
      destination: seller.wallet,
      muxedId: null,
      title: "Leather sandals",
      amount: "5",
      asset: USDC,
      expiresAt: null,
      protection: { acceptSecs: 60, releaseSecs: 60 },
    });
    let order: ProtectedOrder | null = null;
    for (const [i, step] of steps.entries()) {
      const event = {
        ...base,
        id: `${orderId}-${i}`,
        orderId,
        seller: seller.wallet,
        txHash: `${orderId}-tx${i}`,
        closedAt: (PAID_AT + i * 10) * 1000,
        ...step,
      } as ProtectEvent;
      const applied = applyProtectEvent(order, event, USDC);
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      order = applied.order;
      await orders.applyEvent(event, order);
    }
    if (order) await orders.setLink(orderId, link.id, false);
    const withOrders = new Hono().route("/r", publicRoutes({ ...container, protectedOrders: orders }));
    return withOrders.request(`/r/${link.reference}`);
  }
  const paid = { kind: "paid" as const, amount: "5", remaining: "5", acceptDeadline: PAID_AT + 60 };

  it("is there while the contract holds the money, and never names the buyer's wallet", async () => {
    const res = await receiptAfter("held1", [paid]);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("GBUYERWALLET");
    const body = JSON.parse(text);
    expect(body.payer).toBeNull();
    expect(body.linkId).toBe("lnk_held1");
    expect(body.orders).toEqual([
      {
        orderId: "held1",
        contractId: "CPROTECT",
        state: "held",
        amount: "5",
        held: "5",
        returned: "0",
        released: "0",
        paidAt: PAID_AT * 1000,
        acceptDeadline: (PAID_AT + 60) * 1000,
        releaseAt: null,
        events: [{ kind: "paid", amount: "5", txHash: "held1-tx0", at: PAID_AT * 1000 }],
      },
    ]);
  });

  it("accounts for every part of the money after a part refund and a release", async () => {
    const res = await receiptAfter("done1", [
      paid,
      { kind: "accepted", amount: "0", remaining: "5", releaseAt: PAID_AT + 70 },
      { kind: "refunded", amount: "2", remaining: "3" },
      { kind: "confirmed", amount: "3", remaining: "0" },
    ]);
    const { orders } = (await res.json()) as { orders: Array<Record<string, any>> };
    expect(orders[0]).toMatchObject({ state: "released", held: "0", returned: "2", released: "3" });
    expect(orders[0]!.events.map((e: { kind: string }) => e.kind)).toEqual([
      "paid",
      "accepted",
      "refunded",
      "confirmed",
    ]);
  });

  it("404s a protected link nobody has paid", async () => {
    expect((await receiptAfter("none1", [])).status).toBe(404);
  });
});
