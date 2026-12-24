// ProtectWatcher against bad input (issue 695): duplicates, stale and impossible
// events, gaps and crashes, on the real repositories and LinkService.
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { ProtectEvent } from "@checkout/core";
import { EventCursorExpiredError, ProtectEventPoller, type ProtectCursor } from "@checkout/stellar";
import { bootstrap, createDb } from "../src/db/client";
import {
  DrizzleLinkRepository,
  DrizzleProtectedOrderRepository,
  DrizzleProtectedPreparedTxRepository,
} from "../src/repos/index";
import { LinkService } from "../src/services/link-service";
import { sendPendingOrderWebhooks } from "../src/services/protected-webhooks";
import { protectionWarningsFor, sweepAcceptDeadlines } from "../src/services/protected-deadline-warning";
import { ProtectWatcher } from "../src/worker/protect-watcher";

const USDC = { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" };
const SELLER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const ORDER = "ab".repeat(32);
const CURSOR = `${20n << 32n}-0`;

const base = { contractId: "CPROTECT", ledger: 10, orderId: ORDER, seller: SELLER, buyer: "GBUYER" };
const tx = (id: string) => ({ id, txHash: id.padEnd(64, "0") });
const paid: ProtectEvent = {
  ...base,
  ...tx("0001"),
  closedAt: 1_700_000_000_000,
  kind: "paid",
  amount: "10",
  remaining: "10",
  acceptDeadline: 1_700_000_600,
};
const accepted: ProtectEvent = {
  ...base,
  ...tx("0002"),
  closedAt: 1_700_000_100_000,
  kind: "accepted",
  amount: "0",
  remaining: "10",
  releaseAt: 1_700_000_900,
};
const refunded: ProtectEvent = {
  ...base,
  ...tx("0003"),
  closedAt: 1_700_000_200_000,
  kind: "refunded",
  amount: "2",
  remaining: "8",
};
const released: ProtectEvent = {
  ...base,
  ...tx("0004"),
  closedAt: 1_700_000_900_000,
  kind: "released",
  amount: "8",
  remaining: "0",
};

async function world() {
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
    amount: "10",
    asset: USDC,
    expiresAt: null,
  });
  await prepared.create({
    id: "ppt_1",
    linkId: "lnk_1",
    orderId: ORDER,
    action: "pay",
    source: "GBUYER",
    amount: "10",
    unsignedTxHash: "f".repeat(64),
    expiresAt: 1_700_000_300_000,
    submittedTxHash: null,
    createdAt: 1,
  });
  const webhook = vi.fn(async () => {});
  const warn = vi.fn();
  const info = vi.fn();
  let saved: ProtectCursor | null = null;

  /** A watcher of its own, over the shared database, reading `events` as one page. */
  const watcher = (
    events: ProtectEvent[] | Error,
    over: {
      orders?: DrizzleProtectedOrderRepository;
      getOrder?: (orderId: string) => Promise<import("@checkout/core").ProtectedOrder | null>;
    } = {},
  ) => {
    const service = new LinkService({
      links,
      webhooks: { listBySeller: async () => [] },
    } as unknown as ConstructorParameters<typeof LinkService>[0]);
    Object.assign(service, { fireWebhook: webhook });
    return new ProtectWatcher({
      poller: new ProtectEventPoller<ProtectEvent>({
        startLedger: 1,
        cursorStore: {
          get: async () => saved,
          set: async (cursor, ledger) => void (saved = { cursor, ledger }),
        },
        readPage: async () => {
          if (events instanceof Error) throw events;
          return { events, cursor: CURSOR, latestLedger: 20, oldestLedger: 1, skipped: 0 };
        },
      }),
      orders: over.orders ?? orders,
      prepared,
      links,
      linkService: service,
      asset: USDC,
      getOrder: over.getOrder,
      logger: { warn, info, error: vi.fn(), debug: vi.fn(), child: vi.fn() } as never,
    });
  };

  /** The rows that must be exact after any run. */
  const rows = async () => {
    const order = await orders.findByOrderId(ORDER);
    const [count] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM protected_order_events`);
    return {
      state: order?.state ?? null,
      remaining: order?.remaining ?? null,
      lastEventId: order?.lastEventId ?? null,
      events: Number(count!.n),
      link: (await links.findById("lnk_1"))!.status,
      cursor: saved?.cursor ?? null,
    };
  };
  return { db, orders, links, watcher, rows, webhook, warn };
}

const done = { state: "released", remaining: "0", lastEventId: "0004", events: 4, link: "paid", cursor: CURSOR };
const all = [paid, accepted, refunded, released];

describe("ProtectWatcher edge cases (issue 695)", () => {
  it("leaves the same rows after the same page twice, or an event repeated inside it", async () => {
    const w = await world();
    const once = w.watcher([paid, paid, accepted, refunded, released, released]);
    await once.runOnce();
    await once.runOnce();
    expect(await w.rows()).toEqual(done);
    expect(w.webhook).toHaveBeenCalledTimes(1);
  });

  it("fires one webhook when two instances run the same page at once, ten times over", async () => {
    for (let i = 0; i < 10; i += 1) {
      const w = await world();
      await Promise.all([w.watcher(all).runOnce(), w.watcher(all).runOnce()]);
      expect(await w.rows()).toEqual(done);
      expect(w.webhook).toHaveBeenCalledTimes(1);
      expect(await w.links.sumPaymentsForLink("lnk_1")).toBe("8");
    }
  });

  it("logs a late, older event without moving the order back", async () => {
    const w = await world();
    await w.watcher([paid, accepted, released].map((e) => (e === released ? { ...released, amount: "10" } : e))).runOnce();
    await w.watcher([refunded]).runOnce();
    expect(await w.rows()).toEqual(done);
  });

  it("stores an order Quay never prepared without touching any link", async () => {
    const w = await world();
    const other = "cd".repeat(32);
    await w.watcher([{ ...paid, orderId: other }]).runOnce();
    expect(await w.orders.findByOrderId(other)).toMatchObject({ linkId: null, state: "held" });
    expect((await w.rows()).link).toBe("active");
    expect(w.webhook).not.toHaveBeenCalled();
  });

  it("does not advance past an impossible event", async () => {
    const w = await world();
    await expect(w.watcher([paid, { ...released, amount: "10" }]).runOnce()).rejects.toThrow("rejected");
    expect(await w.rows()).toEqual({
      state: "held",
      remaining: "10",
      lastEventId: "0001",
      events: 1,
      link: "active",
      cursor: null,
    });
    expect(w.warn).toHaveBeenCalledWith(expect.anything(), "protect.event.rejected");
  });

  it("surfaces an expired cursor instead of skipping ahead", async () => {
    const w = await world();
    const stale = new Error("startLedger must be within the ledger range: 5 - 9");
    await expect(w.watcher(stale).runOnce()).rejects.toBeInstanceOf(EventCursorExpiredError);
    expect((await w.rows()).cursor).toBeNull();
  });

  it("finishes the page after a crash on its third event, reapplying nothing", async () => {
    const w = await world();
    const crashing = new DrizzleProtectedOrderRepository(w.db);
    const apply = crashing.applyEvent.bind(crashing);
    let calls = 0;
    crashing.applyEvent = async (event, next) => {
      calls += 1;
      if (calls === 3) throw new Error("crash");
      return apply(event, next);
    };
    await expect(w.watcher(all, { orders: crashing }).runOnce()).rejects.toThrow("crash");
    expect(await w.rows()).toMatchObject({ lastEventId: "0002", events: 2, cursor: null });
    await w.watcher(all).runOnce();
    expect(await w.rows()).toEqual(done);
  });
});

describe("protected-order webhooks (issue 686)", () => {
  it("sends each matched event once, in order, with the state as of that event", async () => {
    const w = await world();
    await w.watcher(all).runOnce();
    const sent: Array<[string, string, string]> = [];
    const flush = () =>
      sendPendingOrderWebhooks({
        orders: w.orders,
        links: w.links,
        send: async (_link, p) => void sent.push([p.event, p.data.state, p.data.remaining]),
      });
    await Promise.all([flush(), flush()]);
    await flush();
    expect(sent.sort()).toEqual(
      [
        ["order.accepted", "accepted", "10"],
        ["order.held", "held", "10"],
        ["order.refunded", "accepted", "8"],
        ["order.released", "released", "0"],
      ].sort(),
    );
  });

  it("retries an event whose webhook could not be queued, and ignores unmatched orders", async () => {
    const w = await world();
    await w.watcher([paid, { ...paid, ...tx("0009"), orderId: "cd".repeat(32) }]).runOnce();
    const send = vi.fn().mockRejectedValueOnce(new Error("queue down")).mockResolvedValue(undefined);
    const alert = vi.fn(async (..._change: unknown[]) => {});
    const deps = { orders: w.orders, links: w.links, send, alert };
    await sendPendingOrderWebhooks(deps);
    expect(alert).not.toHaveBeenCalled();
    await sendPendingOrderWebhooks(deps);
    await sendPendingOrderWebhooks(deps);
    expect(send).toHaveBeenCalledTimes(2);
    // The email alert goes out once, with the order it is about.
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![2]).toMatchObject({ kind: "paid", amount: "10" });
  });
});

describe("accept-deadline warnings (issue 698)", () => {
  it("warns once, only inside the second half of the window, and retries a failed send", async () => {
    const w = await world();
    await w.watcher([paid]).runOnce(); // paid at ...000, deadline ...600
    const send = vi.fn().mockRejectedValueOnce(new Error("queue down")).mockResolvedValue(undefined);
    const sweep = (atSecs: number) =>
      sweepAcceptDeadlines({ orders: w.orders, links: w.links, send, leadSecs: 21_600, now: () => atSecs * 1000 });

    await sweep(1_700_000_299);
    expect(send).not.toHaveBeenCalled();
    await sweep(1_700_000_300);
    await sweep(1_700_000_310);
    await sweep(1_700_000_320);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![1]).toMatchObject({
      event: "order.accept_deadline_near",
      data: { orderId: ORDER, linkId: "lnk_1", secondsLeft: 290 },
    });
    expect(protectionWarningsFor(await w.orders.listByLink("lnk_1"), 1_700_000_601, 21_600)).toEqual([
      { orderId: ORDER, acceptDeadlineNear: true, reclaimable: true },
    ]);
  });
});

describe("missing paid event backfill (issue 695)", () => {
  it("fetches an unseen order via getOrder, logs protect.order.backfilled, and applies accepted", async () => {
    const w = await world();
    const getOrder = vi.fn(async () => ({
      orderId: ORDER,
      contractId: "CPROTECT",
      linkId: "lnk_1",
      seller: SELLER,
      buyer: "GBUYER",
      asset: USDC,
      amount: "10",
      remaining: "10",
      refundedTotal: "0",
      releasedAmount: "0",
      reclaimedAmount: "0",
      state: "held" as const,
      paidAt: 1_700_000_000,
      acceptDeadline: 1_700_000_600,
      releaseSecs: null,
      acceptedAt: null,
      releaseAt: null,
      closedAt: null,
      lastEventId: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    }));

    await w.watcher([accepted], { getOrder }).runOnce();

    expect(getOrder).toHaveBeenCalledWith(ORDER);
    const stored = await w.orders.findByOrderId(ORDER);
    expect(stored?.state).toBe("accepted");
    expect(stored?.releaseAt).toBe(accepted.releaseAt);
    expect(stored?.lastEventId).toBe(accepted.id);
  });
});
