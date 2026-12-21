import { Hono, type Context, type MiddlewareHandler } from "hono";
import { createInvoiceSchema, updateInvoiceSchema, type InvoiceStatus } from "@checkout/core";
import type { Container } from "../services/container";
import { decodeInvoiceCursor, INVOICE_PAGE_MAX, type InvoiceService } from "../services/invoice-service";
import { HttpError } from "../services/link-service";
import { auditActor } from "../services/pii-audit";
import { buildAuthMiddleware, requireScope, type AuthVariables } from "../middleware/auth";
import { renderInvoicePdf } from "../services/invoice-pdf";
import { idempotency } from "../middleware/idempotency";
import { INVOICES_DISABLED_BODY, requireInvoices } from "../middleware/require-invoices";

export { INVOICES_DISABLED_BODY, requireInvoices };

const STATUSES: readonly InvoiceStatus[] = ["draft", "open", "paid", "overdue", "void"];

/** The client fields a body carries, by column name, for the audit log. Names only, never values. */
function clientFields(body: { clientName?: unknown; clientEmail?: unknown; clientAddress?: unknown }): string[] {
  const fields: string[] = [];
  if (body.clientName !== undefined) fields.push("client_name");
  if (body.clientEmail !== undefined) fields.push("client_email");
  if (body.clientAddress !== undefined) fields.push("client_address");
  return fields;
}

/** The client fields an invoice view actually carries, by column name, for the audit log. */
function clientFieldsRead(view: { clientEmail: string | null; clientAddress: string | null }): string[] {
  const fields = ["client_name"];
  if (view.clientEmail !== null) fields.push("client_email");
  if (view.clientAddress !== null) fields.push("client_address");
  return fields;
}

/**
 * Invoices (issue 4.67 / #560). Every route sits behind `requireInvoices`.
 * Seller routes take a session or an API key with `invoices:read` or
 * `invoices:write`, and 404 for another seller's invoice, the rule `/links`
 * uses. `GET /:id/public` takes no credentials and has its own rate limit.
 */
export function invoiceRoutes(
  c: Container,
  service: InvoiceService,
  limits: { strict: MiddlewareHandler; publicRead: MiddlewareHandler },
  flag: { invoicesEnabled: boolean },
): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use("*", requireInvoices(flag));

  // Per route, not app.use("*"): the public read below takes no credentials.
  const auth = buildAuthMiddleware({
    session: c.auth.session,
    sellers: c.sellers,
    revocations: c.auth.revocations,
    apiKeyRepo: c.apiKeys,
    allowedOrigins: c.auth.allowedOrigins,
  });
  // The 201 carries the client's email and address, so the stored copy is encrypted.
  const idempotent = idempotency(c.db, { encryptBody: true });
  const read = requireScope("invoices:read");
  const write = requireScope("invoices:write");

  // Every response that carries the decrypted client email or address is one audited read.
  const auditRead = (
    ctx: Context<{ Variables: AuthVariables }>,
    view: { clientEmail: string | null; clientAddress: string | null },
  ) => c.piiAudit?.record({ ...auditActor(ctx), action: "invoice.client.read", fields: clientFieldsRead(view) });

  const fail = (ctx: Context, err: unknown) => {
    if (err instanceof HttpError) {
      return ctx.json({ error: err.message, ...(err.extra ?? {}) }, err.status as 400 | 404 | 409 | 422);
    }
    throw err;
  };

  // Create a draft. No link and no number yet.
  app.post("/", limits.strict, auth, write, idempotent, async (ctx) => {
    const parsed = createInvoiceSchema.safeParse(await safeJson(ctx));
    if (!parsed.success) return ctx.json({ error: "invalid_body", issues: parsed.error.issues }, 400);
    try {
      const invoice = await service.createDraft(ctx.get("seller").id, parsed.data);
      await c.piiAudit?.record({ ...auditActor(ctx), action: "invoice.client.write", fields: clientFields(parsed.data) });
      return ctx.json({ invoice }, 201);
    } catch (err) {
      return fail(ctx, err);
    }
  });

  app.get("/", auth, read, async (ctx) => {
    const status = ctx.req.query("status");
    if (status !== undefined && !STATUSES.includes(status as InvoiceStatus)) {
      return ctx.json({ error: "invalid_query", message: `status must be one of ${STATUSES.join(", ")}` }, 400);
    }
    const rawCursor = ctx.req.query("cursor");
    const cursor = rawCursor === undefined ? undefined : decodeInvoiceCursor(rawCursor);
    if (cursor === null) return ctx.json({ error: "invalid_query", message: "cursor is not valid" }, 400);
    const rawLimit = ctx.req.query("limit");
    const limit = rawLimit === undefined ? undefined : Number(rawLimit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > INVOICE_PAGE_MAX)) {
      return ctx.json({ error: "invalid_query", message: `limit must be 1 to ${INVOICE_PAGE_MAX}` }, 400);
    }
    const page = await service.list(ctx.get("seller").id, { status: status as InvoiceStatus | undefined, cursor, limit });
    // The page carries decrypted client email and address: one audit row for the read.
    if (page.invoices.length > 0) {
      const fields = [...new Set(page.invoices.flatMap(clientFieldsRead))];
      await c.piiAudit?.record({ ...auditActor(ctx), action: "invoice.client.read", fields });
    }
    return ctx.json(page);
  });

  // The whitelist view for whoever holds the id. Never the client's email or
  // address, so there is nothing to decrypt and nothing to audit.
  app.get("/:id/public", limits.publicRead, async (ctx) => {
    try {
      return ctx.json(await service.getPublic(ctx.req.param("id")));
    } catch (err) {
      return fail(ctx, err);
    }
  });

  app.get("/:id", auth, read, async (ctx) => {
    try {
      const invoice = await service.get(ctx.get("seller").id, ctx.req.param("id"));
      await auditRead(ctx, invoice);
      return ctx.json({ invoice });
    } catch (err) {
      return fail(ctx, err);
    }
  });

  // The invoice as a PDF, for the seller. It prints the client's name and
  // address, so it is an audited read; the email is never printed. Rendering
  // costs CPU, so it takes the strict limit.
  app.get("/:id/pdf", limits.strict, auth, read, async (ctx) => {
    try {
      const view = await service.pdfView(ctx.get("seller").id, ctx.req.param("id"));
      const pdf = await renderInvoicePdf(view);
      await c.piiAudit?.record({
        ...auditActor(ctx),
        action: "invoice.client.read",
        fields: view.clientAddress === null ? ["client_name"] : ["client_name", "client_address"],
      });
      return ctx.body(new Uint8Array(pdf), 200, {
        "content-type": "application/pdf",
        // The number is INV- and digits, so it is safe in a header.
        "content-disposition": `attachment; filename="${view.number}.pdf"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      });
    } catch (err) {
      return fail(ctx, err);
    }
  });

  app.patch("/:id", auth, write, async (ctx) => {
    const parsed = updateInvoiceSchema.safeParse(await safeJson(ctx));
    if (!parsed.success) return ctx.json({ error: "invalid_body", issues: parsed.error.issues }, 400);
    try {
      const invoice = await service.updateDraft(ctx.get("seller").id, ctx.req.param("id"), parsed.data);
      const fields = clientFields(parsed.data);
      if (fields.length > 0) {
        await c.piiAudit?.record({ ...auditActor(ctx), action: "invoice.client.write", fields });
      } else {
        await auditRead(ctx, invoice);
      }
      return ctx.json({ invoice });
    } catch (err) {
      return fail(ctx, err);
    }
  });

  app.delete("/:id", auth, write, async (ctx) => {
    try {
      await service.deleteDraft(ctx.get("seller").id, ctx.req.param("id"));
      return ctx.body(null, 204);
    } catch (err) {
      return fail(ctx, err);
    }
  });

  // Erase client personal data on one invoice while preserving accounting records (issue #616).
  app.delete("/:id/client-data", limits.strict, auth, write, async (ctx) => {
    try {
      const invoice = await service.eraseClientData(ctx.get("seller").id, ctx.req.param("id"));
      await c.piiAudit?.record({
        ...auditActor(ctx),
        action: "invoice.client.erase",
        fields: ["client_name", "client_email", "client_address"],
      });
      return ctx.json({ invoice });
    } catch (err) {
      return fail(ctx, err);
    }
  });

  app.post("/:id/issue", limits.strict, auth, write, async (ctx) => {
    try {
      const invoice = await service.issue(ctx.get("seller").id, ctx.req.param("id"));
      await auditRead(ctx, invoice);
      return ctx.json({ invoice });
    } catch (err) {
      return fail(ctx, err);
    }
  });

  app.post("/:id/void", auth, write, async (ctx) => {
    try {
      const invoice = await service.void(ctx.get("seller").id, ctx.req.param("id"));
      await auditRead(ctx, invoice);
      return ctx.json({ invoice });
    } catch (err) {
      return fail(ctx, err);
    }
  });

  return app;
}

async function safeJson(ctx: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await ctx.req.json();
  } catch {
    return null;
  }
}
