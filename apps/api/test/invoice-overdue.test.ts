import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkStatus, PaymentLink } from "@checkout/core";
import { webhookQueue } from "../src/db/schema";
import { DrizzleInvoiceRepository, type StoredInvoice } from "../src/repos/invoices";
import { InvoiceService, OVERDUE_SWEEP_BATCH } from "../src/services/invoice-service";
import { encryptSecret } from "../src/services/secret-crypto";
import { WebhookSender } from "../src/services/webhook-sender";
import { WatcherLoop } from "../src/worker/watcher-loop";
import type { LinkService } from "../src/services/link-service";
import { withTestDb } from "./setup";

// Issue 4.70 (#562): the overdue sweep. It runs against a real in-memory
// database, so the claim, the join with the link and the queue are the real ones.

const DEST = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const CLIENT_NAME = "Alice Clientname";
const CLIENT_EMAIL = "alice.client@example.test";
const CLIENT_ADDRESS = "12 Marina Road, Lagos";

const DUE = 1_000;
const NOW = 2_000;

type Ctx = Awaited<ReturnType<typeof withTestDb>>;

let ctx: Ctx;
let invoices: DrizzleInvoiceRepository;
let sender: WebhookSender;
let service: InvoiceService;
let logs: string[];
let seq = 0;

function makeService(over: Partial<ConstructorParameters<typeof InvoiceService>[0]> = {}): InvoiceService {
  return new InvoiceService({
    invoices,
    links: ctx.links,
    sellers: ctx.sellers,
    // The sweep never issues or voids, so the link service is not reached.
    linkService: {} as never,
    numbers: { next: async () => 1 },
    pdf: { webUrl: "http://localhost:3000", network: "testnet" },
    webhooks: ctx.webhooks,
    webhookSender: sender,
    invoicesEnabled: true,
    log: (m) => logs.push(m),
    ...over,
  });
}

beforeEach(async () => {
  seq = 0;
  logs = [];
  ctx = await withTestDb();
  invoices = new DrizzleInvoiceRepository(ctx.db);
  sender = new WebhookSender(ctx.webhooks);
  service = makeService();
  await ctx.webhooks.create({
    sellerId: ctx.seller.id,
    url: "https://seller.example.com/webhooks",
    secret: "fixture",
  });
});

afterEach(() => {
  ctx.client.close();
  vi.restoreAllMocks();
});

/** A link in `linkStatus`, plus an invoice on it (issued, unless `state` says otherwise). */
async function invoiceOn(
  opts: {
    state?: StoredInvoice["state"];
    linkStatus?: LinkStatus;
    paidAmount?: string | null;
    dueAt?: number;
    sellerId?: string;
    withLink?: boolean;
  } = {},
): Promise<{ invoice: StoredInvoice; link: PaymentLink | null }> {
  seq += 1;
  const sellerId = opts.sellerId ?? ctx.seller.id;
  let link: PaymentLink | null = null;
  if (opts.withLink !== false) {
    link = await ctx.links.create({
      id: `lnk_${seq}`,
      reference: `ref_${seq}`,
      sellerId,
      destination: DEST,
      muxedId: null,
      title: `Invoice INV-000${seq}`,
      amount: "150.00",
      asset: { code: "USDC", issuer: ISSUER },
      expiresAt: null,
    });
    if ((opts.linkStatus && opts.linkStatus !== "active") || opts.paidAmount) {
      link = { ...link, status: opts.linkStatus ?? link.status, paidAmount: opts.paidAmount ?? link.paidAmount };
      await ctx.links.save(link);
    }
  }
  const state = opts.state ?? "open";
  const invoice: StoredInvoice = {
    id: `inv_${seq}`,
    sellerId,
    number: state === "draft" ? null : `INV-000${seq}`,
    linkId: link?.id ?? null,
    clientName: CLIENT_NAME,
    clientEmailEncrypted: encryptSecret(CLIENT_EMAIL),
    clientAddressEncrypted: encryptSecret(CLIENT_ADDRESS),
    notes: "Net 14",
    assetCode: "USDC",
    lineItems: [{ description: "Design work", quantity: 1, unitPrice: "150.00" }],
    total: "150.00",
    issuedAt: state === "draft" ? null : 500,
    dueAt: opts.dueAt ?? DUE,
    state,
    overdueNotifiedAt: null,
    createdAt: 100 + seq,
    updatedAt: 100 + seq,
  };
  await invoices.create(invoice);
  return { invoice, link };
}

async function queued() {
  return ctx.db.select().from(webhookQueue);
}

async function notifiedAt(id: string): Promise<number | null> {
  return (await invoices.findById(id))?.overdueNotifiedAt ?? null;
}

describe("InvoiceService.sweepOverdue", () => {
  it("an open, unpaid, past-due invoice fires exactly one invoice.overdue and records it", async () => {
    const { invoice, link } = await invoiceOn();

    expect(await service.sweepOverdue(NOW)).toBe(1);

    expect(await notifiedAt(invoice.id)).toBe(NOW);
    const rows = await queued();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.event).toBe("invoice.overdue");
    // Queued with the invoice's link, so it shows in that link's delivery history.
    expect(rows[0]!.linkId).toBe(link!.id);

    const body = JSON.parse(rows[0]!.payload);
    expect(body.event).toBe("invoice.overdue");
    expect(body.id).toBe(link!.id);
    expect(body.data).toEqual({
      invoiceId: invoice.id,
      number: invoice.number,
      linkId: link!.id,
      total: "150.00",
      paidAmount: "0",
      asset: { code: "USDC", issuer: ISSUER },
      dueAt: DUE,
    });
  });

  it("running the sweep again, now or later, never fires a second time", async () => {
    await invoiceOn();
    expect(await service.sweepOverdue(NOW)).toBe(1);
    expect(await service.sweepOverdue(NOW)).toBe(0);
    expect(await service.sweepOverdue(NOW + 86_400_000)).toBe(0);
    expect(await queued()).toHaveLength(1);
  });

  it("two sweepers running at the same moment fire exactly once", async () => {
    const { invoice } = await invoiceOn();
    const other = makeService();

    const results = await Promise.all([service.sweepOverdue(NOW), other.sweepOverdue(NOW)]);

    expect(results[0] + results[1]).toBe(1);
    expect(await queued()).toHaveLength(1);
    expect(await notifiedAt(invoice.id)).toBe(NOW);
  });

  it("many sweepers over many invoices fire once per invoice", async () => {
    for (let i = 0; i < 8; i += 1) await invoiceOn();
    const sweepers = Array.from({ length: 5 }, () => makeService());

    const results = await Promise.all(sweepers.map((s) => s.sweepOverdue(NOW)));

    expect(results.reduce((a, b) => a + b, 0)).toBe(8);
    const rows = await queued();
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map((r) => r.linkId)).size).toBe(8);
  });

  it("the claim is a single conditional write: the second claim of an invoice loses", async () => {
    const { invoice } = await invoiceOn();
    expect(await invoices.claimOverdueNotification(invoice.id, NOW)).toBe(true);
    expect(await invoices.claimOverdueNotification(invoice.id, NOW + 1)).toBe(false);
    expect(await notifiedAt(invoice.id)).toBe(NOW);
  });

  it("is not overdue until now is strictly past dueAt", async () => {
    await invoiceOn({ dueAt: 5_000 });

    expect(await service.sweepOverdue(4_999)).toBe(0);
    expect(await service.sweepOverdue(5_000)).toBe(0);
    expect(await queued()).toHaveLength(0);

    expect(await service.sweepOverdue(5_001)).toBe(1);
    expect(await queued()).toHaveLength(1);
  });

  it("never fires for a draft or a void invoice", async () => {
    const draft = await invoiceOn({ state: "draft", withLink: false });
    const voided = await invoiceOn({ state: "void", linkStatus: "cancelled" });
    // A void invoice whose link was somehow left active still does not fire.
    const voidedActiveLink = await invoiceOn({ state: "void" });

    expect(await service.sweepOverdue(NOW)).toBe(0);

    expect(await queued()).toHaveLength(0);
    for (const { invoice } of [draft, voided, voidedActiveLink]) expect(await notifiedAt(invoice.id)).toBeNull();
  });

  it.each(["paid", "offramp_pending", "offramp_settled", "offramp_failed"] as const)(
    "never fires when the link is %s, so the invoice is paid",
    async (linkStatus) => {
      const { invoice } = await invoiceOn({ linkStatus, paidAmount: "150.00" });
      expect(await service.sweepOverdue(NOW)).toBe(0);
      expect(await queued()).toHaveLength(0);
      expect(await notifiedAt(invoice.id)).toBeNull();
    },
  );

  it("never fires when the link was cancelled, so the invoice reads as void", async () => {
    const { invoice } = await invoiceOn({ linkStatus: "cancelled" });
    expect(await service.sweepOverdue(NOW)).toBe(0);
    expect(await notifiedAt(invoice.id)).toBeNull();
  });

  it("fires for an underpaid link and says how much was paid", async () => {
    await invoiceOn({ linkStatus: "underpaid", paidAmount: "40.00" });

    expect(await service.sweepOverdue(NOW)).toBe(1);

    const body = JSON.parse((await queued())[0]!.payload);
    expect(body.data.paidAmount).toBe("40.00");
  });

  it("a payment matched before the sweep, in the same tick, prevents the event", async () => {
    const { invoice, link } = await invoiceOn();
    // The watcher matched the payment first and the link is now paid.
    await ctx.links.save({ ...link!, status: "paid", paidAmount: "150.00" });

    expect(await service.sweepOverdue(NOW)).toBe(0);
    expect(await queued()).toHaveLength(0);
    expect(await notifiedAt(invoice.id)).toBeNull();
  });

  it("does not claim an invoice that was voided after the sweep read it", async () => {
    const { invoice } = await invoiceOn();
    const read = invoices.listOverdueCandidates.bind(invoices);
    vi.spyOn(invoices, "listOverdueCandidates").mockImplementation(async (...args) => {
      const rows = await read(...args);
      await invoices.update(invoice.id, { state: "void" });
      return rows;
    });

    expect(await service.sweepOverdue(NOW)).toBe(0);
    expect(await queued()).toHaveLength(0);
    expect(await notifiedAt(invoice.id)).toBeNull();
  });

  it("does not claim an invoice that was paid after the sweep read it", async () => {
    const { invoice, link } = await invoiceOn();
    const read = invoices.listOverdueCandidates.bind(invoices);
    vi.spyOn(invoices, "listOverdueCandidates").mockImplementation(async (...args) => {
      const rows = await read(...args);
      await ctx.links.save({ ...link!, status: "paid", paidAmount: "150.00" });
      return rows;
    });

    expect(await service.sweepOverdue(NOW)).toBe(0);
    expect(await notifiedAt(invoice.id)).toBeNull();
  });

  it("leaves out an invoice that has no link yet", async () => {
    // Issuing moves a draft to open before it has a number and a link.
    const { invoice } = await invoiceOn({ withLink: false });
    expect(await service.sweepOverdue(NOW)).toBe(0);
    expect(await notifiedAt(invoice.id)).toBeNull();
  });

  it("the payload has exactly the whitelisted keys and no client data", async () => {
    await invoiceOn({ paidAmount: "12.50" });

    await service.sweepOverdue(NOW);

    const rows = await queued();
    const body = JSON.parse(rows[0]!.payload);
    expect(Object.keys(body.data).sort()).toEqual([
      "asset",
      "dueAt",
      "invoiceId",
      "linkId",
      "number",
      "paidAmount",
      "total",
    ]);
    expect(body.data.paidAmount).toBe("12.50");
    // By value as well as by key: nothing about the client is anywhere in the body.
    for (const secret of [CLIENT_NAME, CLIENT_EMAIL, CLIENT_ADDRESS, "Net 14", "Design work"]) {
      expect(rows[0]!.payload).not.toContain(secret);
    }
  });

  it("only the invoice's own seller hears about it", async () => {
    const other = await ctx.sellers.createIfAbsent("GOTHERSELLERWALLETFORINVOICETESTS");
    await ctx.webhooks.create({
      sellerId: other.id,
      url: "https://other.example.com/webhooks",
      secret: "fixture",
    });
    const mine = (await ctx.webhooks.listBySeller(ctx.seller.id))[0]!;
    await invoiceOn();

    await service.sweepOverdue(NOW);

    const rows = await queued();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.webhookId).toBe(mine.id);
  });

  it("does nothing, and reads nothing, when INVOICES_ENABLED is off", async () => {
    const { invoice } = await invoiceOn();
    const off = makeService({ invoicesEnabled: false });
    const read = vi.spyOn(invoices, "listOverdueCandidates");

    expect(await off.sweepOverdue(NOW)).toBe(0);

    expect(read).not.toHaveBeenCalled();
    expect(await queued()).toHaveLength(0);
    expect(await notifiedAt(invoice.id)).toBeNull();
  });

  it("does nothing without a webhook queue to write to", async () => {
    const { invoice } = await invoiceOn();
    const bare = makeService({ webhooks: undefined, webhookSender: undefined });
    expect(await bare.sweepOverdue(NOW)).toBe(0);
    expect(await notifiedAt(invoice.id)).toBeNull();
  });

  describe("batch limit", () => {
    it("claims at most the batch size per sweep, oldest due first, and drains over the next ones", async () => {
      // Created in an order that is not the due order.
      for (const dueAt of [900, 100, 500, 300, 700]) await invoiceOn({ dueAt });
      const small = makeService({ overdueBatchSize: 2 });

      expect(await small.sweepOverdue(NOW)).toBe(2);
      expect((await queued()).map((r) => JSON.parse(r.payload).data.dueAt).sort((a, b) => a - b)).toEqual([100, 300]);

      expect(await small.sweepOverdue(NOW)).toBe(2);
      expect(await small.sweepOverdue(NOW)).toBe(1);
      expect(await small.sweepOverdue(NOW)).toBe(0);
      expect(await queued()).toHaveLength(5);
    });

    it("defaults to a bounded batch", () => {
      expect(OVERDUE_SWEEP_BATCH).toBeGreaterThan(0);
      expect(OVERDUE_SWEEP_BATCH).toBeLessThanOrEqual(1000);
    });

    it("invoices that can never fire do not fill the batch and starve the ones behind them", async () => {
      // Three paid and one cancelled-link invoices, all due long before the overdue one.
      for (let i = 0; i < 3; i += 1) await invoiceOn({ dueAt: 10 + i, linkStatus: "paid", paidAmount: "150.00" });
      await invoiceOn({ dueAt: 20, linkStatus: "cancelled" });
      const { invoice } = await invoiceOn({ dueAt: 900 });
      const small = makeService({ overdueBatchSize: 2 });

      expect(await small.sweepOverdue(NOW)).toBe(1);
      expect(await notifiedAt(invoice.id)).toBe(NOW);
    });
  });

  describe("failures", () => {
    it("gives the claim back when the queue write fails, and the next sweep retries", async () => {
      const { invoice } = await invoiceOn();
      const enqueue = vi.spyOn(sender, "enqueue").mockRejectedValueOnce(new Error("queue unavailable"));

      expect(await service.sweepOverdue(NOW)).toBe(0);
      expect(await notifiedAt(invoice.id)).toBeNull();
      expect(await queued()).toHaveLength(0);

      expect(await service.sweepOverdue(NOW + 1)).toBe(1);
      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(await queued()).toHaveLength(1);
      expect(await notifiedAt(invoice.id)).toBe(NOW + 1);
    });

    it("one failing invoice does not stop the others, and the log has no client data", async () => {
      const bad = await invoiceOn({ dueAt: 100 });
      const good = await invoiceOn({ dueAt: 200 });
      const real = sender.enqueue.bind(sender);
      vi.spyOn(sender, "enqueue").mockImplementation(async (hooks, linkId, event) => {
        if (linkId === bad.link!.id) throw new Error("queue write failed");
        return real(hooks, linkId, event);
      });

      expect(await service.sweepOverdue(NOW)).toBe(1);

      expect(await notifiedAt(bad.invoice.id)).toBeNull();
      expect(await notifiedAt(good.invoice.id)).toBe(NOW);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(bad.invoice.id);
      for (const secret of [CLIENT_NAME, CLIENT_EMAIL, CLIENT_ADDRESS]) expect(logs[0]).not.toContain(secret);
    });

    it("a release only undoes the claim it made", async () => {
      const { invoice } = await invoiceOn();
      await invoices.claimOverdueNotification(invoice.id, NOW);
      await invoices.releaseOverdueClaim(invoice.id, NOW + 5);
      expect(await notifiedAt(invoice.id)).toBe(NOW);
      await invoices.releaseOverdueClaim(invoice.id, NOW);
      expect(await notifiedAt(invoice.id)).toBeNull();
    });

    it("a seller with no webhook is claimed once and never comes back", async () => {
      const lonely = await ctx.sellers.createIfAbsent("GNOWEBHOOKSELLERWALLETFORINVOICETESTS");
      const { invoice } = await invoiceOn({ sellerId: lonely.id });

      expect(await service.sweepOverdue(NOW)).toBe(1);
      expect(await notifiedAt(invoice.id)).toBe(NOW);
      expect(await queued()).toHaveLength(0);

      // A webhook registered afterwards does not get the old event replayed.
      await ctx.webhooks.create({
        sellerId: lonely.id,
        url: "https://late.example.com/webhooks",
        secret: "fixture",
      });
      expect(await service.sweepOverdue(NOW + 1)).toBe(0);
      expect(await queued()).toHaveLength(0);
    });
  });
});

describe("WatcherLoop tick with sweepOverdue", () => {
  function loopWith(over: { invoiceService?: InvoiceService; invoicesEnabled?: boolean }) {
    const order: string[] = [];
    const sweepExpired = vi.fn(async () => {
      order.push("sweepExpired");
      return 0;
    });
    const log = vi.fn();
    const loop = new WatcherLoop({
      watcher: { fetchSince: vi.fn().mockResolvedValue([]) } as never,
      links: { activeDestinations: vi.fn().mockResolvedValue([]) } as never,
      state: {} as never,
      service: { sweepExpired } as unknown as LinkService,
      pollMs: 1000,
      log,
      ...over,
    });
    return { loop, sweepExpired, log, order };
  }

  it("runs after the expiry sweep, so after payment matching", async () => {
    let order: string[] = [];
    const sweepOverdue = vi.fn(async () => {
      order.push("sweepOverdue");
      return 2;
    });
    const built = loopWith({ invoicesEnabled: true, invoiceService: { sweepOverdue } as unknown as InvoiceService });
    order = built.order;

    await built.loop.runOnce();

    expect(order).toEqual(["sweepExpired", "sweepOverdue"]);
  });

  it("skips the sweep when invoices are disabled", async () => {
    const sweepOverdue = vi.fn().mockResolvedValue(0);
    const { loop, sweepExpired } = loopWith({
      invoicesEnabled: false,
      invoiceService: { sweepOverdue } as unknown as InvoiceService,
    });

    await loop.runOnce();

    expect(sweepExpired).toHaveBeenCalled();
    expect(sweepOverdue).not.toHaveBeenCalled();
  });

  it("a sweep that throws is logged and does not break the tick", async () => {
    const sweepOverdue = vi.fn().mockRejectedValue(new Error("database is locked"));
    const { loop, sweepExpired, log } = loopWith({
      invoicesEnabled: true,
      invoiceService: { sweepOverdue } as unknown as InvoiceService,
    });

    await expect(loop.runOnce()).resolves.toBeUndefined();
    await expect(loop.runOnce()).resolves.toBeUndefined();

    expect(sweepOverdue).toHaveBeenCalledTimes(2);
    expect(sweepExpired).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("overdue sweep error"));
  });

  it("a failing expiry sweep does not stop the overdue sweep", async () => {
    const sweepOverdue = vi.fn().mockResolvedValue(0);
    const { loop, sweepExpired } = loopWith({
      invoicesEnabled: true,
      invoiceService: { sweepOverdue } as unknown as InvoiceService,
    });
    sweepExpired.mockRejectedValue(new Error("boom"));

    await loop.runOnce();

    expect(sweepOverdue).toHaveBeenCalledTimes(1);
  });
});
