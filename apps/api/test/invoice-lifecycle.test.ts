import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { NormalizedPayment } from "@checkout/core";
import { webhookQueue } from "../src/db/schema";
import { DrizzleInvoiceCounterRepository } from "../src/repos/index";
import { DrizzleInvoiceRepository } from "../src/repos/invoices";
import { invoiceRoutes } from "../src/routes/invoices";
import { InvoiceService } from "../src/services/invoice-service";
import { WebhookSender } from "../src/services/webhook-sender";
import { WatcherLoop } from "../src/worker/watcher-loop";
import { FakeWatcherPort, createTestContainer, type TestContainer } from "./setup";

// Issue 5.55 (#566): the invoice lifecycle end to end on the API side. Nothing
// here is stubbed that a deployment would not also swap: the HTTP routes, the
// invoice service, the number counter, the link service, the payment matcher,
// the watcher loop (with its overdue sweep) and the webhook queue are the real
// ones over a real in-memory database. Only the Stellar network is faked: the
// rail accepts any destination and the watcher is scripted with the payments
// a buyer would have made.
//
// `Date` is frozen (only `Date`, so no timer or I/O is touched) because the
// watcher hands the sweep `Date.now()` and a due date must be in the future
// when the invoice is created: time is moved past it, never slept through.

const MINUTE = 60 * 1000;

let container: TestContainer;
let app: Hono;
let loop: WatcherLoop;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  container = await createTestContainer();
  const invoices = new DrizzleInvoiceRepository(container.db);
  const counter = new DrizzleInvoiceCounterRepository(container.db);
  const service = new InvoiceService({
    invoices,
    links: container.links,
    sellers: container.sellers,
    linkService: container.service,
    numbers: counter,
    pdf: { webUrl: "https://quay.example", network: "testnet" },
    webhooks: container.webhooks,
    webhookSender: new WebhookSender(container.webhooks),
    invoicesEnabled: true,
  });
  const pass = async (_c: unknown, next: () => Promise<void>) => next();
  app = new Hono();
  app.route("/invoices", invoiceRoutes(container, service, { strict: pass, publicRead: pass }, { invoicesEnabled: true }));
  loop = new WatcherLoop({
    watcher: container.watcher,
    links: container.links,
    state: container.state,
    service: container.service,
    invoiceService: service,
    invoicesEnabled: true,
    pollMs: 1000,
  });
  // A seller with a webhook is what makes the sweep queue anything.
  await container.webhooks.create({
    sellerId: container.seller.id,
    url: "https://seller.example.com/webhooks",
    secret: "fixture",
  });
});

afterEach(() => {
  container.client.close();
  vi.useRealTimers();
});

/** `signedIn: false` is the public, credential-less read. */
async function call(method: string, path: string, json?: unknown, signedIn = true) {
  const headers: Record<string, string> = {};
  // Minted per call: a session is short-lived and these tests move the clock days ahead.
  if (signedIn) headers.authorization = `Bearer ${await container.tokenFor(container.seller.id, container.seller.wallet)}`;
  if (json !== undefined) headers["content-type"] = "application/json";
  const res = await app.request(`/invoices${path}`, {
    method,
    headers,
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> | null };
}

function draftBody(dueAt: number, over: Record<string, unknown> = {}) {
  return {
    clientName: "Acme Corp",
    assetCode: "USDC",
    lineItems: [
      { description: "Development", quantity: 2, unitPrice: "50.00" },
      { description: "Hosting", quantity: 1, unitPrice: "25.00" },
    ],
    dueAt,
    ...over,
  };
}

/** A draft with two line items, issued: what a seller does in the dashboard. */
async function issueInvoice(dueAt: number): Promise<Record<string, any>> {
  const created = await call("POST", "", draftBody(dueAt));
  expect(created.status).toBe(201);
  const issued = await call("POST", `/${created.body!.invoice.id}/issue`);
  expect(issued.status).toBe(200);
  return issued.body!.invoice;
}

/**
 * A tick of the real watcher loop. The first one on an account only seeds its
 * cursor, so a payment is delivered on a later tick, as it is in production.
 */
async function tick(...payments: NormalizedPayment[]): Promise<void> {
  container.watcher.setPayments(payments);
  await loop.runOnce();
}

/** The payment a buyer's wallet makes for the invoice's link: exact amount, the link's reference as memo. */
async function paymentFor(linkId: string, amount?: string): Promise<NormalizedPayment> {
  const link = (await container.links.findById(linkId))!;
  return FakeWatcherPort.payment({
    to: link.destination,
    amount: amount ?? link.amount,
    asset: link.asset,
    memo: link.reference,
  });
}

async function queuedEvents(event?: string) {
  const rows = await container.db.select().from(webhookQueue);
  return event === undefined ? rows : rows.filter((r) => r.event === event);
}

async function statusOf(id: string): Promise<string> {
  return (await call("GET", `/${id}`)).body!.invoice.status;
}

async function publicStatusOf(id: string): Promise<string> {
  return (await call("GET", `/${id}/public`, undefined, false)).body!.status;
}

describe("Invoice lifecycle integration (issue 5.55)", () => {
  it("runs issue -> matched payment -> derived paid", async () => {
    const dueAt = Date.now() + 14 * 24 * 60 * MINUTE;

    // A draft with two lines has a total and no number or link yet.
    const created = await call("POST", "", draftBody(dueAt));
    expect(created.status).toBe(201);
    const draft = created.body!.invoice;
    expect(draft).toMatchObject({ status: "draft", number: null, linkId: null, total: "125" });

    // Editing a line re-prices it.
    const edited = await call("PATCH", `/${draft.id}`, {
      lineItems: [
        { description: "Development", quantity: 3, unitPrice: "50.00" },
        { description: "Hosting", quantity: 1, unitPrice: "25.00" },
      ],
    });
    expect(edited.status).toBe(200);
    expect(edited.body!.invoice.total).toBe("175");

    // Issuing numbers it INV-0001 and makes a payable link for the exact total.
    const issued = await call("POST", `/${draft.id}/issue`);
    expect(issued.status).toBe(200);
    const invoice = issued.body!.invoice;
    expect(invoice).toMatchObject({ status: "open", number: "INV-0001", total: "175" });
    const link = (await container.links.findById(invoice.linkId))!;
    expect(link).toMatchObject({ status: "active", amount: "175", title: "Invoice INV-0001" });
    expect(await publicStatusOf(invoice.id)).toBe("open");

    // The buyer pays through the watcher, which matches the payment to the link.
    await tick();
    expect(await statusOf(invoice.id)).toBe("open");
    await tick(await paymentFor(invoice.linkId));

    expect((await container.links.findById(invoice.linkId))!.status).toBe("paid");
    expect(await statusOf(invoice.id)).toBe("paid");
    expect(await publicStatusOf(invoice.id)).toBe("paid");
    const paidList = await call("GET", "?status=paid");
    expect(paidList.body!.invoices.map((i: { id: string }) => i.id)).toEqual([invoice.id]);
    expect((await call("GET", "?status=open")).body!.invoices).toEqual([]);

    // Paid wins over a due date that passes afterwards: no overdue event, ever.
    vi.setSystemTime(dueAt + MINUTE);
    await tick();
    expect(await statusOf(invoice.id)).toBe("paid");
    expect(await queuedEvents("invoice.overdue")).toHaveLength(0);
  });

  it("runs issue -> overdue sweep -> exactly one invoice.overdue queued", async () => {
    const dueAt = Date.now() + 10 * MINUTE;
    const invoice = await issueInvoice(dueAt);
    await tick(); // seeds the watcher's cursor on the seller's account

    // Not overdue on its due date, nor before it: nothing is queued.
    vi.setSystemTime(dueAt);
    await tick();
    expect(await statusOf(invoice.id)).toBe("open");
    expect(await queuedEvents("invoice.overdue")).toHaveLength(0);

    // One millisecond later it is overdue, and the tick's own sweep fires it.
    vi.setSystemTime(dueAt + 1);
    await tick();
    expect(await statusOf(invoice.id)).toBe("overdue");
    expect(await publicStatusOf(invoice.id)).toBe("overdue");
    const overdue = await queuedEvents("invoice.overdue");
    expect(overdue).toHaveLength(1);
    expect(overdue[0]!.linkId).toBe(invoice.linkId);
    const event = JSON.parse(overdue[0]!.payload);
    expect(event.event).toBe("invoice.overdue");
    expect(event.data).toMatchObject({
      invoiceId: invoice.id,
      number: "INV-0001",
      linkId: invoice.linkId,
      total: "125",
      paidAmount: "0",
      dueAt,
    });
    expect(JSON.stringify(event)).not.toContain("Acme Corp");

    // Later ticks, even days later, do not queue it again.
    await tick();
    vi.setSystemTime(dueAt + 3 * 24 * 60 * MINUTE);
    await tick();
    await tick();
    expect(await queuedEvents("invoice.overdue")).toHaveLength(1);
    const listed = await call("GET", "?status=overdue");
    expect(listed.body!.invoices.map((i: { id: string }) => i.id)).toEqual([invoice.id]);

    // An overdue invoice is still payable, and paying it makes it paid.
    await tick(await paymentFor(invoice.linkId));
    expect(await statusOf(invoice.id)).toBe("paid");
    await tick();
    expect(await queuedEvents("invoice.overdue")).toHaveLength(1);
  });

  it("voiding an unpaid invoice cancels its link and it cannot be paid", async () => {
    const dueAt = Date.now() + 10 * MINUTE;
    const invoice = await issueInvoice(dueAt);
    // The watcher only polls accounts that have an open link, so another open
    // invoice keeps the seller's account watched after the first one is voided.
    const other = await issueInvoice(dueAt);
    expect(other.number).toBe("INV-0002");
    await tick(); // seeds the watcher's cursor on the seller's account

    const voided = await call("POST", `/${invoice.id}/void`);
    expect(voided.status).toBe(200);
    expect(voided.body!.invoice.status).toBe("void");
    expect((await container.links.findById(invoice.linkId))!.status).toBe("cancelled");
    expect(await publicStatusOf(invoice.id)).toBe("void");

    // Voiding again changes nothing.
    expect((await call("POST", `/${invoice.id}/void`)).status).toBe(200);

    // A buyer who pays the dead link anyway is not matched: the link stays
    // cancelled, the invoice stays void, and the seller is told about the
    // stray payment so it can be refunded.
    await tick(await paymentFor(invoice.linkId));
    expect((await container.links.findById(invoice.linkId))!.status).toBe("cancelled");
    expect(await statusOf(invoice.id)).toBe("void");
    expect(await queuedEvents("link.paid")).toHaveLength(0);
    expect(await queuedEvents("payment.unmatched")).toHaveLength(1);
    expect(await statusOf(other.id)).toBe("open");

    // A void invoice is never announced as overdue, however late it gets.
    vi.setSystemTime(dueAt + 7 * 24 * 60 * MINUTE);
    await tick();
    expect(await statusOf(invoice.id)).toBe("void");
    // The other, open invoice is the only one announced.
    const announced = (await queuedEvents("invoice.overdue")).map((r) => JSON.parse(r.payload).data.invoiceId);
    expect(announced).toEqual([other.id]);

    // An issued invoice is not edited back to life.
    const edit = await call("PATCH", `/${invoice.id}`, { clientName: "Someone else" });
    expect(edit.status).toBe(409);
    expect(edit.body!.error).toBe("invoice_not_draft");
  });

  it("a paid invoice cannot be voided", async () => {
    const invoice = await issueInvoice(Date.now() + 10 * MINUTE);
    await tick();
    await tick(await paymentFor(invoice.linkId));
    expect(await statusOf(invoice.id)).toBe("paid");

    const voided = await call("POST", `/${invoice.id}/void`);

    expect(voided.status).toBe(409);
    expect(voided.body!.error).toBe("invoice_already_paid");
    expect(await statusOf(invoice.id)).toBe("paid");
    expect((await container.links.findById(invoice.linkId))!.status).toBe("paid");
  });
});
