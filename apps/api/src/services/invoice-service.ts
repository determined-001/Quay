import {
  formatInvoiceNumber,
  invoiceStatus,
  invoiceTotal,
  type CreateInvoiceBody,
  type Invoice,
  type InvoiceLineItem,
  type InvoiceStatus,
  type LinkRepository,
  type LinkStatus,
  type SellerRepository,
  type UpdateInvoiceBody,
  type Webhook,
  type WebhookRepository,
} from "@checkout/core";
import { env } from "../env";
import type { InvoicePageCursor, InvoiceRepository, StoredInvoice, StoredInvoicePatch } from "../repos/invoices";
import type { InvoicePdfView } from "./invoice-pdf";
import { newId } from "./ids";
import { HttpError, type LinkService } from "./link-service";
import { decryptSecret, encryptSecret } from "./secret-crypto";
import type { WebhookSender } from "./webhook-sender";

/** The seller's own view of an invoice: everything, with the derived status. */
export type InvoiceView = Invoice & { status: InvoiceStatus };

/**
 * What anyone holding the invoice id may see (issue 4.67). A whitelist: the
 * client's email and address, the notes and the seller's id are never part of
 * it, so they cannot leak by a field being added to the invoice later.
 */
export interface PublicInvoiceView {
  number: string | null;
  sellerName: string;
  clientName: string;
  lineItems: InvoiceLineItem[];
  total: string;
  assetCode: Invoice["assetCode"];
  issuedAt: number | null;
  dueAt: number;
  status: InvoiceStatus;
  linkId: string | null;
}

/** Allocates the next invoice number of a seller. Issue 4.68 owns the real one. */
export interface InvoiceNumberAllocator {
  next(sellerId: string): Promise<number>;
}

export const INVOICE_PAGE_DEFAULT = 50;
export const INVOICE_PAGE_MAX = 200;

/**
 * The most invoices one overdue sweep claims. The sweep runs on every watcher
 * tick, so a backlog (the flag was off for a while, or many invoices fell due
 * together) drains over the next ticks instead of in one long burst.
 */
export const OVERDUE_SWEEP_BATCH = 100;

const PAID_LINK_STATUSES: ReadonlySet<LinkStatus> = new Set([
  "paid",
  "offramp_pending",
  "offramp_settled",
  "offramp_failed",
]);

/** Link statuses in which an open invoice can never be overdue: `invoiceStatus` reads them as paid or void. */
const SETTLED_OR_VOID_LINK_STATUSES: readonly LinkStatus[] = [...PAID_LINK_STATUSES, "cancelled"];

export function encodeInvoiceCursor(cursor: InvoicePageCursor): string {
  return Buffer.from(`${cursor.createdAt}:${cursor.id}`, "utf8").toString("base64url");
}

export function decodeInvoiceCursor(raw: string): InvoicePageCursor | null {
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const at = text.indexOf(":");
  if (at <= 0) return null;
  const createdAt = Number(text.slice(0, at));
  const id = text.slice(at + 1);
  if (!Number.isSafeInteger(createdAt) || id.length === 0) return null;
  return { createdAt, id };
}

const encryptOptional = (value: string | null | undefined): string | null =>
  value === null || value === undefined || value === "" ? null : encryptSecret(value);

export class InvoiceService {
  constructor(
    private readonly deps: {
      invoices: InvoiceRepository;
      links: Pick<LinkRepository, "findById">;
      sellers: Pick<SellerRepository, "findById">;
      linkService: Pick<LinkService, "createLink" | "cancelLink" | "assertSellerCanReceive">;
      numbers: InvoiceNumberAllocator;
      /** Where an invoice PDF points the client to pay: the web app's origin, and the network the invoice is payable on. */
      pdf: { webUrl: string; network: InvoicePdfView["network"] };
      now?: () => number;
      /** What the overdue sweep (issue 4.70) needs. Without both, the sweep does nothing. */
      webhooks?: Pick<WebhookRepository, "listBySeller">;
      webhookSender?: Pick<WebhookSender, "enqueue">;
      /** Defaults to `INVOICES_ENABLED`. */
      invoicesEnabled?: boolean;
      /** Most invoices claimed per sweep. Defaults to `OVERDUE_SWEEP_BATCH`. */
      overdueBatchSize?: number;
      /** Receives one line per failed invoice: ids and error text only, never client data. */
      log?: (message: string) => void;
    },
  ) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  /** The seller's invoice, or a 404 that does not say whether the id exists (issue #41). */
  private async owned(sellerId: string, id: string): Promise<StoredInvoice> {
    const invoice = await this.deps.invoices.findById(id);
    if (!invoice || invoice.sellerId !== sellerId) throw new HttpError(404, "not_found");
    return invoice;
  }

  private async linkStatus(invoice: Pick<StoredInvoice, "linkId">): Promise<LinkStatus | null> {
    if (!invoice.linkId) return null;
    return (await this.deps.links.findById(invoice.linkId))?.status ?? null;
  }

  private async view(invoice: StoredInvoice): Promise<InvoiceView> {
    const { clientEmailEncrypted, clientAddressEncrypted, ...rest } = invoice;
    return {
      ...rest,
      clientEmail: clientEmailEncrypted === null ? null : decryptSecret(clientEmailEncrypted),
      clientAddress: clientAddressEncrypted === null ? null : decryptSecret(clientAddressEncrypted),
      status: invoiceStatus(invoice, await this.linkStatus(invoice), this.now()),
    };
  }

  /** The exact total, or a 400: the schema bounds each line, not their sum. */
  private total(lineItems: InvoiceLineItem[]): string {
    try {
      return invoiceTotal(lineItems);
    } catch (err) {
      throw new HttpError(400, "invalid_body", { message: err instanceof Error ? err.message : "invalid line items" });
    }
  }

  /** Creates a draft. It has no number and no payment link until it is issued. */
  async createDraft(sellerId: string, body: CreateInvoiceBody): Promise<InvoiceView> {
    const now = this.now();
    const invoice: StoredInvoice = {
      id: newId("inv"),
      sellerId,
      number: null,
      linkId: null,
      clientName: body.clientName,
      clientEmailEncrypted: encryptOptional(body.clientEmail),
      clientAddressEncrypted: encryptOptional(body.clientAddress),
      notes: body.notes ? body.notes : null,
      assetCode: body.assetCode,
      lineItems: body.lineItems,
      total: this.total(body.lineItems),
      issuedAt: null,
      dueAt: body.dueAt,
      state: "draft",
      overdueNotifiedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.invoices.create(invoice);
    return this.view(invoice);
  }

  /** Edits a draft. An issued invoice is never edited: void it and issue a new one. */
  async updateDraft(sellerId: string, id: string, body: UpdateInvoiceBody): Promise<InvoiceView> {
    const invoice = await this.owned(sellerId, id);
    if (invoice.state !== "draft") throw new HttpError(409, "invoice_not_draft");

    const patch: StoredInvoicePatch = {};
    if (body.clientName !== undefined) patch.clientName = body.clientName;
    if (body.clientEmail !== undefined) patch.clientEmailEncrypted = encryptOptional(body.clientEmail);
    if (body.clientAddress !== undefined) patch.clientAddressEncrypted = encryptOptional(body.clientAddress);
    if (body.notes !== undefined) patch.notes = body.notes ? body.notes : null;
    if (body.assetCode !== undefined) patch.assetCode = body.assetCode;
    if (body.dueAt !== undefined) patch.dueAt = body.dueAt;
    if (body.lineItems !== undefined) {
      patch.lineItems = body.lineItems;
      patch.total = this.total(body.lineItems);
    }

    // Conditional on still being a draft, so an edit cannot land on an invoice
    // that was issued between the read above and this write.
    if (!(await this.deps.invoices.transition(id, "draft", patch, this.now()))) {
      throw new HttpError(409, "invoice_not_draft");
    }
    return this.view((await this.deps.invoices.findById(id)) ?? invoice);
  }

  async deleteDraft(sellerId: string, id: string): Promise<void> {
    const invoice = await this.owned(sellerId, id);
    if (invoice.state !== "draft" || !(await this.deps.invoices.deleteDraft(id))) {
      throw new HttpError(409, "invoice_not_draft");
    }
  }

  /**
   * Anonymizes client personal data on an invoice (issue #616) while keeping
   * all accounting and ledger fields intact (number, link, amounts, line items,
   * timestamps, state). Works on draft, open, and void invoices; repeating it
   * is safe and idempotent.
   */
  async eraseClientData(sellerId: string, id: string): Promise<InvoiceView> {
    const invoice = await this.owned(sellerId, id);
    await this.deps.invoices.redactClientData(id, sellerId, this.now());
    return this.view((await this.deps.invoices.findById(id)) ?? invoice);
  }

  /**
   * Issues a draft: it gets a payment link and a number, and becomes `open`.
   *
   * In this order, because the link's title carries the number and a link
   * cannot be renamed:
   *
   * 1. The trustline preflight. When the seller cannot receive the asset its
   *    422 passes through, the invoice is still a draft and no number was taken.
   * 2. The draft is claimed, as one conditional write. Of two requests that
   *    issue the same draft one loses here, before a number or a link exists.
   * 3. The number is allocated (4.68) and the link created, with no expiry:
   *    an overdue invoice must stay payable.
   *
   * If step 3 fails the invoice goes back to a draft. A number allocated
   * just before that failure is not handed out again.
   */
  async issue(sellerId: string, id: string): Promise<InvoiceView> {
    const invoice = await this.owned(sellerId, id);
    if (invoice.state !== "draft") throw new HttpError(409, "invoice_not_draft");

    await this.deps.linkService.assertSellerCanReceive(sellerId, invoice.assetCode, invoice.total);

    const issuedAt = this.now();
    if (!(await this.deps.invoices.transition(id, "draft", { state: "open", issuedAt }, issuedAt))) {
      throw new HttpError(409, "invoice_not_draft");
    }

    let linkId: string | null = null;
    try {
      const number = formatInvoiceNumber(await this.deps.numbers.next(sellerId));
      const { link } = await this.deps.linkService.createLink(sellerId, {
        title: `Invoice ${number}`,
        amount: invoice.total,
        assetCode: invoice.assetCode,
      });
      linkId = link.id;
      const issued = await this.deps.invoices.update(id, { number, linkId: link.id }, issuedAt);
      return this.view(issued ?? { ...invoice, state: "open", linkId: link.id, issuedAt, number });
    } catch (err) {
      // An open invoice without a number or a link must not stay: put the draft back.
      // A link that was created but could not be attached to the invoice is cancelled,
      // so no payable link is left behind that no invoice points at.
      if (linkId) await this.deps.linkService.cancelLink(linkId).catch(() => undefined);
      await this.deps.invoices.transition(id, "open", { state: "draft", linkId: null, issuedAt: null, number: null });
      throw err;
    }
  }

  /** Voids an issued invoice and cancels its link. Voiding twice is a no-op. */
  async void(sellerId: string, id: string): Promise<InvoiceView> {
    const invoice = await this.owned(sellerId, id);
    if (invoice.state === "void") return this.view(invoice);
    // A draft has nothing to void: it is edited or deleted.
    if (invoice.state === "draft") throw new HttpError(409, "invoice_not_issued");

    const status = await this.linkStatus(invoice);
    if (status !== null && PAID_LINK_STATUSES.has(status)) throw new HttpError(409, "invoice_already_paid");
    if (invoice.linkId) {
      try {
        await this.deps.linkService.cancelLink(invoice.linkId);
      } catch (err) {
        // The link was paid between the check above and the cancel.
        if (err instanceof HttpError && err.status === 409) throw new HttpError(409, "invoice_already_paid");
        throw err;
      }
    }
    const voided = await this.deps.invoices.update(id, { state: "void" }, this.now());
    return this.view(voided ?? { ...invoice, state: "void" });
  }

  /**
   * What the PDF of an issued invoice is drawn from. A draft has no number and
   * no link and is not rendered: 409 `invoice_not_issued`. Seller scoped like
   * every other read. It decrypts nothing but the address, the one client field
   * the PDF prints (the email is never printed).
   */
  async pdfView(sellerId: string, id: string): Promise<InvoicePdfView> {
    const invoice = await this.owned(sellerId, id);
    if (invoice.state === "draft" || invoice.number === null || invoice.linkId === null || invoice.issuedAt === null) {
      throw new HttpError(409, "invoice_not_issued");
    }
    const seller = await this.deps.sellers.findById(sellerId);
    return {
      number: invoice.number,
      sellerName: seller?.name ?? "",
      clientName: invoice.clientName,
      clientAddress: invoice.clientAddressEncrypted === null ? null : decryptSecret(invoice.clientAddressEncrypted),
      lineItems: invoice.lineItems,
      total: invoice.total,
      assetCode: invoice.assetCode,
      issuedAt: invoice.issuedAt,
      dueAt: invoice.dueAt,
      status: invoiceStatus(invoice, await this.linkStatus(invoice), this.now()),
      payUrl: `${this.deps.pdf.webUrl.replace(/\/+$/, "")}/pay/${encodeURIComponent(invoice.linkId)}`,
      network: this.deps.pdf.network,
    };
  }

  async get(sellerId: string, id: string): Promise<InvoiceView> {
    return this.view(await this.owned(sellerId, id));
  }

  /**
   * A page of the seller's invoices, newest first. The status is derived from
   * the link and the clock, so a `status` filter is applied after reading:
   * pages are read until `limit` invoices match or there are no more.
   */
  async list(
    sellerId: string,
    opts: { status?: InvoiceStatus; cursor?: InvoicePageCursor; limit?: number } = {},
  ): Promise<{ invoices: InvoiceView[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(opts.limit ?? INVOICE_PAGE_DEFAULT, 1), INVOICE_PAGE_MAX);
    const matched: InvoiceView[] = [];
    let before = opts.cursor;
    for (;;) {
      const page = await this.deps.invoices.listBySeller(sellerId, { limit: limit + 1, before });
      for (const row of page.slice(0, limit)) {
        const view = await this.view(row);
        if (opts.status === undefined || view.status === opts.status) matched.push(view);
        before = { createdAt: row.createdAt, id: row.id };
        if (matched.length === limit) {
          // More rows after this one may still match; the cursor says where to look.
          const more = page.length > page.indexOf(row) + 1;
          return { invoices: matched, nextCursor: more ? encodeInvoiceCursor(before) : null };
        }
      }
      if (page.length <= limit) return { invoices: matched, nextCursor: null };
    }
  }

  /** The public view. A draft is not public: it reads as not found. */
  async getPublic(id: string): Promise<PublicInvoiceView> {
    const invoice = await this.deps.invoices.findById(id);
    if (!invoice || invoice.state === "draft") throw new HttpError(404, "not_found");
    const seller = await this.deps.sellers.findById(invoice.sellerId);
    return {
      number: invoice.number,
      sellerName: seller?.name ?? "",
      clientName: invoice.clientName,
      lineItems: invoice.lineItems,
      total: invoice.total,
      assetCode: invoice.assetCode,
      issuedAt: invoice.issuedAt,
      dueAt: invoice.dueAt,
      status: invoiceStatus(invoice, await this.linkStatus(invoice), this.now()),
      linkId: invoice.linkId,
    };
  }

  /**
   * Fires `invoice.overdue` once for each issued invoice that is past its due
   * date and unpaid (issue 4.70). Returns how many invoices it claimed.
   *
   * It runs at the end of a watcher tick, after payment matching, so a payment
   * matched in the same tick makes the invoice `paid` and prevents the event.
   * "Overdue" is not stored; it is `invoiceStatus` (core) read against the
   * invoice's link, so a paid, void, cancelled or draft invoice never fires.
   * Paid-in-full invoices stay paid however much of them was refunded: a refund
   * does not change the link's status.
   *
   * Exactly-once rests on one conditional write per invoice,
   * `UPDATE ... WHERE overdue_notified_at IS NULL RETURNING`, made BEFORE the
   * event is queued (the `claimForCashOut` pattern): of two workers that try the
   * same invoice, one gets the row and the other skips it.
   *
   * Failure behaviour, stated honestly. The claim and the queue write are two
   * writes in two repositories, not one transaction. If the queue write fails
   * the claim is given back, so the next tick retries: the event is delayed, not
   * lost. If the queue write failed half way (a seller with several webhooks and
   * a database error between them) the retry can deliver the event twice to the
   * hooks that did get it, so delivery is at-least-once on that path and a
   * receiver should treat `invoiceId` as the idempotency key. If the process dies
   * between the claim and the queue write the event is lost (at-most-once on that
   * path); an invoice already claimed is never re-announced.
   *
   * Bounded: at most `overdueBatchSize` invoices per call, oldest due first. One
   * invoice failing does not stop the others.
   */
  async sweepOverdue(now: number = this.now()): Promise<number> {
    const { webhooks, webhookSender } = this.deps;
    if (!(this.deps.invoicesEnabled ?? env.invoicesEnabled) || !webhooks || !webhookSender) return 0;

    const limit = Math.max(1, this.deps.overdueBatchSize ?? OVERDUE_SWEEP_BATCH);
    const candidates = await this.deps.invoices.listOverdueCandidates(now, limit, SETTLED_OR_VOID_LINK_STATUSES);

    const hooksBySeller = new Map<string, Webhook[]>();
    let claimed = 0;
    for (const invoice of candidates) {
      try {
        const link = invoice.linkId ? await this.deps.links.findById(invoice.linkId) : null;
        // The candidate query already left out settled and cancelled links; this
        // is the authoritative check, and also covers a link that changed since.
        if (!link || invoiceStatus(invoice, link.status, now) !== "overdue") continue;

        let hooks = hooksBySeller.get(invoice.sellerId);
        if (!hooks) {
          hooks = await webhooks.listBySeller(invoice.sellerId);
          hooksBySeller.set(invoice.sellerId, hooks);
        }

        if (!(await this.deps.invoices.claimOverdueNotification(invoice.id, now))) continue;
        claimed += 1;
        // Claimed with no webhook registered: nothing to send. The claim stays so
        // the invoice does not come back every tick; like link events, an event is
        // not replayed to a webhook registered afterwards.
        if (hooks.length === 0) continue;

        try {
          await webhookSender.enqueue(hooks, link.id, {
            event: "invoice.overdue",
            // A whitelist. The client's name, email and address are never here.
            data: {
              invoiceId: invoice.id,
              number: invoice.number,
              linkId: link.id,
              total: invoice.total,
              paidAmount: link.paidAmount ?? "0",
              asset: link.asset,
              dueAt: invoice.dueAt,
            },
          });
        } catch (err) {
          claimed -= 1;
          await this.deps.invoices.releaseOverdueClaim(invoice.id, now);
          throw err;
        }
      } catch (err) {
        this.deps.log?.(`overdue sweep: invoice ${invoice.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return claimed;
  }
}
