import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  type RecordEntry,
  type SellerRecordStore,
  sellerRoutes,
} from "../../src/routes/sellers";
import { applyProtectEvent } from "@checkout/core";
import { bootstrap, createDb } from "../../src/db/client";
import { DrizzleProtectedOrderRepository, DrizzleSellerRepository } from "../../src/repos/index";
import { SellerSettingsRepository } from "../../src/repos/seller-settings";
import { createSellerRecordStore } from "../../src/services/seller-record-store";

const SELLER = Keypair.random().publicKey();
const entries: RecordEntry[] = [5, 4, 3, 2, 1].map((n) => ({
  eventId: `e${n}`,
  orderId: `o${n}`,
  txHash: `tx${n}`,
  ledger: n,
  closedAt: "2026-12-01T00:00:00Z",
}));

const store: SellerRecordStore = {
  async matchedEvents(seller, kind, { before, limit }) {
    if (seller !== SELLER || kind !== "paid") return [];
    const start = before ? entries.findIndex((e) => e.eventId === before) + 1 : 0;
    return entries.slice(start, start + limit).map((e) => ({ ...e, linkId: "secret" }));
  },
  async countMatched(seller) {
    const paid = seller === SELLER ? entries.length : 0;
    return { paid, accepted: 0, refunded: 0, reclaimed: 0, released: 0, confirmedByBuyer: 0 };
  },
  async seenRange() {
    return { first: null, last: "2026-12-01T09:41:07.000Z" };
  },
};
const open = async () => true;
const app = sellerRoutes({ store, showsTransactions: open, network: "testnet", contractId: "C1", enabled: true });

describe("seller record", () => {
  it("returns counts, the method text and only public fields", async () => {
    const res = await app.request(`/${SELLER}/record`);
    const body = (await res.json()) as any;
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(body.counts.paid).toBe(5);
    expect(body.method).toContain("fraud guarantee");
    expect(Object.keys(body.recent.paid[0]).sort()).toEqual(
      ["closedAt", "eventId", "ledger", "orderId", "txHash"],
    );
  });

  it("pages through every event once", async () => {
    const seen: string[] = [];
    let before: string | null = "";
    while (before !== null) {
      const res = await app.request(`/${SELLER}/record/paid?limit=2&before=${before}`);
      const page = (await res.json()) as any;
      seen.push(...page.events.map((e: RecordEntry) => e.eventId));
      before = page.nextBefore;
    }
    expect(seen).toEqual(["e5", "e4", "e3", "e2", "e1"]);
  });

  it("rejects a bad address and gives zeros for an unknown one", async () => {
    expect((await app.request("/nope/record")).status).toBe(400);
    const res = await app.request(`/${Keypair.random().publicKey()}/record`);
    expect(((await res.json()) as any).counts.paid).toBe(0);
  });

  it("is absent when the flag is off", async () => {
    const off = sellerRoutes({
      store,
      showsTransactions: open,
      network: "testnet",
      contractId: "C1",
      enabled: false,
    });
    expect((await off.request(`/${SELLER}/record`)).status).toBe(404);
  });

  it("gives counts only, and no exact times, until the seller lists their transactions", async () => {
    const closed = sellerRoutes({
      store,
      showsTransactions: async () => false,
      network: "testnet",
      contractId: "C1",
      enabled: true,
    });
    const text = await (await closed.request(`/${SELLER}/record`)).text();
    const body = JSON.parse(text);
    expect(body.counts.paid).toBe(5);
    expect(body.transactionsPublic).toBe(false);
    expect(body.recent.paid).toEqual([]);
    expect(body.lastSeenAt).toBe("2026-12-01T00:00:00.000Z");
    expect(text).not.toMatch(/tx5|o5/);

    const page = await closed.request(`/${SELLER}/record/paid`);
    expect(page.status).toBe(403);
    expect(await page.json()).toEqual({ error: "transactions_private" });
  });
});

describe("seller record from stored events (issues 687, 688)", () => {
  it("counts only matched orders, and rebuilds after the worker invalidates", async () => {
    const { db, client } = createDb(":memory:");
    await bootstrap(client);
    const orders = new DrizzleProtectedOrderRepository(db);
    const records = createSellerRecordStore(orders, "CPROTECT");
    const settings = new SellerSettingsRepository(db);
    const { id } = await new DrizzleSellerRepository(db).createIfAbsent(SELLER);
    expect(await settings.getByWallet(SELLER)).toEqual({ showTransactions: false });
    await settings.save(id, { showTransactions: false });
    await settings.save(id, { showTransactions: true });
    const real = sellerRoutes({
      store: records,
      showsTransactions: async (wallet) => (await settings.getByWallet(wallet)).showTransactions,
      network: "testnet",
      contractId: "CPROTECT",
      enabled: true,
    });
    const read = async () => (await real.request(`/${SELLER}/record`)).json() as Promise<any>;
    const paid = (orderId: string, id: string) => ({
      id,
      kind: "paid" as const,
      contractId: "CPROTECT",
      orderId,
      seller: SELLER,
      buyer: "GBUYER",
      amount: "10",
      remaining: "10",
      txHash: id.repeat(16),
      ledger: 5,
      closedAt: 1_700_000_000_000,
      acceptDeadline: 1_700_000_600,
    });
    for (const [orderId, id] of [["aa", "0001"], ["bb", "0002"]] as const) {
      const event = paid(orderId, id);
      const applied = applyProtectEvent(null, event, { code: "USDC", issuer: "GISSUER" });
      if (applied.kind !== "applied") throw new Error("not applied");
      await orders.applyEvent(event, applied.order);
    }

    expect((await read()).counts.paid).toBe(0);
    await orders.setLink("aa", "lnk_1", false);
    expect((await read()).counts.paid).toBe(0); // cached
    records.invalidate(SELLER);

    const body = await read();
    expect(body.counts.paid).toBe(1);
    expect(body.recent.paid).toEqual([
      { eventId: "0001", orderId: "aa", txHash: "0001".repeat(16), ledger: 5, closedAt: "2023-11-14T22:13:20.000Z" },
    ]);
    expect(body.firstSeenAt).toBe("2023-11-14T22:13:20.000Z");
  });
});
