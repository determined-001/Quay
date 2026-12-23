import { describe, expect, it, vi } from "vitest";
import type { ProtectEvent } from "@checkout/core";
import { ProtectEventPoller, type ProtectCursor } from "@checkout/stellar";
import { bootstrap, createDb } from "../src/db/client";
import {
  DrizzleLinkRepository,
  DrizzleProtectedOrderRepository,
  DrizzleProtectedPreparedTxRepository,
} from "../src/repos/index";
import { LinkService } from "../src/services/link-service";
import { ProtectWatcher, startProtectWatcher } from "../src/worker/protect-watcher";

const USDC = { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" };
const SELLER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const ORDER = "ab".repeat(32);
const cursorAt = (ledger: number) => `${BigInt(ledger) << 32n}-0`;

const base = {
  contractId: "CPROTECT",
  ledger: 10,
  closedAt: 1_700_000_000_000,
  orderId: ORDER,
  seller: SELLER,
  buyer: "GBUYER",
};
const paid = (over: Partial<ProtectEvent> = {}) =>
  ({
    ...base,
    id: "0001",
    txHash: "1".repeat(64),
    kind: "paid",
    amount: "10",
    remaining: "10",
    acceptDeadline: 1_700_000_600,
    ...over,
  }) as ProtectEvent;
const accepted: ProtectEvent = {
  ...base,
  id: "0002",
  txHash: "2".repeat(64),
  kind: "accepted",
  amount: "0",
  remaining: "10",
  releaseAt: 1_700_000_900,
};
const refunded: ProtectEvent = {
  ...base,
  id: "0003",
  txHash: "3".repeat(64),
  kind: "refunded",
  amount: "2",
  remaining: "8",
};
const released: ProtectEvent = {
  ...base,
  id: "0004",
  closedAt: 1_700_000_900_000,
  txHash: "4".repeat(64),
  kind: "released",
  amount: "8",
  remaining: "0",
};

async function setup(events: ProtectEvent[], options: { prepare?: string[] } = {}) {
  const { db, client } = createDb(":memory:");
  await bootstrap(client);
  const links = new DrizzleLinkRepository(db);
  const orders = new DrizzleProtectedOrderRepository(db);
  const prepared = new DrizzleProtectedPreparedTxRepository(db);
  await links.create({
    id: "lnk_1",
    reference: "ref_1",
    sellerId: "s_1",
    destination: SELLER,
    muxedId: null,
    title: "Chair",
    amount: "10.0000000",
    asset: USDC,
    expiresAt: null,
  });
  for (const [i, orderId] of (options.prepare ?? [ORDER]).entries()) {
    await prepared.create({
      id: `ppt_${i}`,
      linkId: "lnk_1",
      orderId,
      action: "pay",
      source: "GBUYER",
      amount: "10",
      unsignedTxHash: "f".repeat(64),
      expiresAt: 1_700_000_300_000,
      submittedTxHash: null,
      createdAt: 1,
    });
  }
  const service = new LinkService({
    links,
    webhooks: { listBySeller: async () => [] },
  } as unknown as ConstructorParameters<typeof LinkService>[0]);
  const webhook = vi
    .spyOn(service as unknown as { fireWebhook: () => Promise<void> }, "fireWebhook")
    .mockResolvedValue(undefined);

  let saved: ProtectCursor | null = null;
  let failSave = false;
  const poller = new ProtectEventPoller<ProtectEvent>({
    startLedger: 1,
    cursorStore: {
      get: async () => saved,
      set: async (cursor, ledger) => {
        if (failSave) throw new Error("db down");
        saved = { cursor, ledger };
      },
    },
    // Always the same page, as after a restart with a lost cursor.
    readPage: async () => ({ events, cursor: cursorAt(20), latestLedger: 20, oldestLedger: 1, skipped: 0 }),
  });
  let now = 0;
  const watcher = new ProtectWatcher({
    poller,
    orders,
    prepared,
    links,
    linkService: service,
    asset: USDC,
    now: () => now,
  });
  return {
    watcher,
    orders,
    links,
    webhook,
    db,
    saved: () => saved,
    failSaves: (v: boolean) => (failSave = v),
    advance: (ms: number) => (now += ms),
    link: async () => (await links.findById("lnk_1"))!,
  };
}

describe("ProtectWatcher (issue 679)", () => {
  it("moves an order to released and only then marks the link paid", async () => {
    const t = await setup([paid(), accepted, refunded]);
    await t.watcher.runOnce();
    expect(await t.orders.findByOrderId(ORDER)).toMatchObject({
      linkId: "lnk_1",
      state: "accepted",
      remaining: "8",
      releaseAt: 1_700_000_900,
    });
    expect((await t.link()).status).toBe("active");

    const t2 = await setup([paid(), accepted, refunded, released]);
    await t2.watcher.runOnce();
    await t2.watcher.runOnce();
    expect(await t2.link()).toMatchObject({ status: "paid", txHash: "4".repeat(64), paidAmount: "8" });
    expect(await t2.links.sumPaymentsForLink("lnk_1")).toBe("8");
    expect(t2.webhook).toHaveBeenCalledTimes(1);
    expect(t2.saved()).toEqual({ cursor: cursorAt(20), ledger: 20 });
    expect(t2.watcher.getLastLedger()).toBe(20);
  });

  it.each([
    ["never prepared", paid(), { prepare: [] }],
    ["wrong amount", paid({ amount: "9", remaining: "9" }), {}],
    ["wrong seller", paid({ seller: "GOTHER" }), {}],
  ])("stores but does not link: %s", async (_, event, options) => {
    const t = await setup([event], options);
    await t.watcher.runOnce();
    expect(await t.orders.findByOrderId(ORDER)).toMatchObject({ linkId: null, state: "held" });
  });

  it("marks a second order on the link as duplicate and leaves the link to the first", async () => {
    const other = "cd".repeat(32);
    const t = await setup(
      [
        paid(),
        paid({ id: "0002", orderId: other }),
        { ...accepted, id: "0003", orderId: other },
        { ...released, id: "0005", orderId: other, amount: "10" },
      ],
      { prepare: [ORDER, other] },
    );
    await t.watcher.runOnce();
    expect(await t.orders.isDuplicate(ORDER)).toBe(false);
    expect(await t.orders.isDuplicate(other)).toBe(true);
    expect((await t.orders.findByOrderId(other))!.state).toBe("released");
    expect((await t.link()).status).toBe("active");
  });

  it("replays safely when the cursor could not be saved", async () => {
    const t = await setup([paid()]);
    t.failSaves(true);
    await expect(t.watcher.runOnce()).rejects.toThrow("db down");
    t.failSaves(false);
    await t.watcher.runOnce();
    expect(await t.orders.listByLink("lnk_1")).toHaveLength(1);
    expect(await t.orders.isDuplicate(ORDER)).toBe(false);
  });

  it("keeps the cursor when an event cannot be applied, and lag grows", async () => {
    const t = await setup([accepted]);
    t.advance(30_000);
    await expect(t.watcher.runOnce()).rejects.toThrow("rejected: unknown_order");
    expect(t.saved()).toBeNull();
    expect(t.watcher.getLagSeconds()).toBe(30);
  });

  it("starts no timer when disabled, and stops the one it starts", () => {
    vi.useFakeTimers();
    const runOnce = vi.fn(async () => {});
    startProtectWatcher({ runOnce }, 10, { enabled: false })();
    vi.advanceTimersByTime(50);
    expect(runOnce).not.toHaveBeenCalled();

    const stop = startProtectWatcher({ runOnce }, 10, { enabled: true });
    vi.advanceTimersByTime(25);
    stop();
    vi.advanceTimersByTime(50);
    expect(runOnce).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
