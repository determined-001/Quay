import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { invoices } from "../src/db/schema";
import { DrizzleInvoiceCounterRepository } from "../src/repos/index";
import { DrizzleInvoiceRepository, REDACTED_CLIENT_NAME } from "../src/repos/invoices";
import { invoiceRoutes } from "../src/routes/invoices";
import { generateApiKey, hashApiKey } from "../src/services/api-keys";
import { InvoiceService } from "../src/services/invoice-service";
import type { PiiAuditEntry } from "../src/services/pii-audit";
import { createTestContainer, type TestContainer } from "./setup";

// Issue #616: client-specific erasure for invoice personal data.

const DAY = 24 * 60 * 60 * 1000;
const CLIENT_NAME = "Ada Obi";
const CLIENT_EMAIL = "ada@example.test";
const CLIENT_ADDRESS = "12 Marina Road, Lagos";

let container: TestContainer;
let repo: DrizzleInvoiceRepository;
let counter: DrizzleInvoiceCounterRepository;
let app: Hono;
let token = "";
let otherToken = "";
const flag = { invoicesEnabled: true };
const audit: PiiAuditEntry[] = [];

beforeAll(async () => {
  container = await createTestContainer();
  repo = new DrizzleInvoiceRepository(container.db);
  counter = new DrizzleInvoiceCounterRepository(container.db);
  container.rail.assertCanReceive = async () => {};
  (container as { piiAudit?: unknown }).piiAudit = {
    record: async (entry: PiiAuditEntry) => void audit.push(entry),
  };
  const service = new InvoiceService({
    invoices: repo,
    links: container.links,
    sellers: container.sellers,
    linkService: container.service,
    numbers: { next: (sellerId) => counter.next(sellerId) },
    pdf: { webUrl: "https://quay.example/", network: "testnet" },
  });
  const pass = async (_c: unknown, next: () => Promise<void>) => next();
  app = new Hono();
  app.route("/invoices", invoiceRoutes(container, service, { strict: pass, publicRead: pass }, flag));
  token = await container.tokenFor(container.seller.id, container.seller.wallet);
  const other = await container.sellers.createIfAbsent("GOTHERSELLERWALLETFORERASURETESTS");
  otherToken = await container.tokenFor(other.id, other.wallet);
});

beforeEach(() => {
  flag.invoicesEnabled = true;
  audit.length = 0;
});

afterAll(() => {
  container.client.close();
});

async function call(method: string, path: string, opts: { json?: unknown; auth?: string | null } = {}) {
  const headers: Record<string, string> = {};
  const auth = opts.auth === undefined ? token : opts.auth;
  if (auth !== null) headers.authorization = `Bearer ${auth}`;
  if (opts.json !== undefined) headers["content-type"] = "application/json";
  const res = await app.request(`/invoices${path}`, {
    method,
    headers,
    body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function createDraft() {
  const res = await call("POST", "", {
    json: {
      clientName: CLIENT_NAME,
      clientEmail: CLIENT_EMAIL,
      clientAddress: CLIENT_ADDRESS,
      assetCode: "USDC",
      lineItems: [{ description: "Consulting", quantity: 2, unitPrice: "25" }],
      dueAt: Date.now() + 7 * DAY,
    },
  });
  expect(res.status).toBe(201);
  return res.body.invoice as {
    id: string;
    total: string;
    assetCode: string;
    number: string | null;
    linkId: string | null;
    state: string;
  };
}

describe("DELETE /invoices/:id/client-data (#616)", () => {
  it("anonymizes client PII on an issued invoice while preserving accounting fields", async () => {
    const draft = await createDraft();
    const issued = await call("POST", `/${draft.id}/issue`);
    expect(issued.status).toBe(200);
    const { number, linkId, total, assetCode, issuedAt, dueAt, createdAt } = issued.body.invoice;

    audit.length = 0;
    const erased = await call("DELETE", `/${draft.id}/client-data`);
    expect(erased.status).toBe(200);
    expect(erased.body.invoice.clientName).toBe(REDACTED_CLIENT_NAME);
    expect(erased.body.invoice.clientEmail).toBeNull();
    expect(erased.body.invoice.clientAddress).toBeNull();
    expect(erased.body.invoice.number).toBe(number);
    expect(erased.body.invoice.linkId).toBe(linkId);
    expect(erased.body.invoice.total).toBe(total);
    expect(erased.body.invoice.assetCode).toBe(assetCode);
    expect(erased.body.invoice.issuedAt).toBe(issuedAt);
    expect(erased.body.invoice.dueAt).toBe(dueAt);
    expect(erased.body.invoice.createdAt).toBe(createdAt);
    expect(erased.body.invoice.state).toBe("open");

    // Verify raw DB columns are actually cleared.
    const [row] = await container.db.select().from(invoices).where(eq(invoices.id, draft.id));
    expect(row).toBeDefined();
    expect(row!.clientName).toBe(REDACTED_CLIENT_NAME);
    expect(row!.clientEmailEncrypted).toBeNull();
    expect(row!.clientAddressEncrypted).toBeNull();
    expect(row!.total).toBe("50");
    expect(row!.number).toBe(number);

    // Public view reflects the anonymized name and never exposes email or address.
    const pub = await call("GET", `/${draft.id}/public`, { auth: null });
    expect(pub.status).toBe(200);
    expect(pub.body.clientName).toBe(REDACTED_CLIENT_NAME);
    expect(pub.body.number).toBe(number);
    expect("clientEmail" in pub.body).toBe(false);
    expect("clientAddress" in pub.body).toBe(false);

    // Audit log records field names only, never values.
    expect(audit).toHaveLength(1);
    expect(audit[0]!.action).toBe("invoice.client.erase");
    expect(audit[0]!.fields).toEqual(["client_name", "client_email", "client_address"]);
    expect(JSON.stringify(audit[0])).not.toContain(CLIENT_NAME);
    expect(JSON.stringify(audit[0])).not.toContain(CLIENT_EMAIL);
    expect(JSON.stringify(audit[0])).not.toContain(CLIENT_ADDRESS);
  });

  it("works on drafts and voided invoices, and is idempotent", async () => {
    const draft = await createDraft();
    const first = await call("DELETE", `/${draft.id}/client-data`);
    expect(first.status).toBe(200);
    expect(first.body.invoice.clientName).toBe(REDACTED_CLIENT_NAME);

    const second = await call("DELETE", `/${draft.id}/client-data`);
    expect(second.status).toBe(200);
    expect(second.body.invoice.clientName).toBe(REDACTED_CLIENT_NAME);

    const issuedDraft = await createDraft();
    await call("POST", `/${issuedDraft.id}/issue`);
    const voided = await call("POST", `/${issuedDraft.id}/void`);
    expect(voided.status).toBe(200);
    const erasedVoid = await call("DELETE", `/${issuedDraft.id}/client-data`);
    expect(erasedVoid.status).toBe(200);
    expect(erasedVoid.body.invoice.state).toBe("void");
    expect(erasedVoid.body.invoice.clientName).toBe(REDACTED_CLIENT_NAME);
    expect(erasedVoid.body.invoice.clientEmail).toBeNull();
    expect(erasedVoid.body.invoice.clientAddress).toBeNull();
  });

  it("returns 404 for another seller's invoice and unknown ids", async () => {
    const draft = await createDraft();
    const foreign = await call("DELETE", `/${draft.id}/client-data`, { auth: otherToken });
    expect(foreign.status).toBe(404);
    const missing = await call("DELETE", "/inv_does_not_exist/client-data");
    expect(missing.status).toBe(404);
  });

  it("requires invoices:write scope and respects INVOICES_ENABLED", async () => {
    const draft = await createDraft();
    const { plaintext, prefix } = generateApiKey("test");
    await container.apiKeys.create({
      sellerId: container.seller.id,
      name: "read-only",
      prefix,
      hash: await hashApiKey(plaintext),
      scopes: ["invoices:read"],
    });
    const forbidden = await call("DELETE", `/${draft.id}/client-data`, { auth: plaintext });
    expect(forbidden.status).toBe(403);

    flag.invoicesEnabled = false;
    const disabled = await call("DELETE", `/${draft.id}/client-data`);
    expect(disabled.status).toBe(501);
  });
});
