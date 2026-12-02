import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";
import { LOCAL_API_URL } from "../urls";

/**
 * The invoice loop against the locally-composed stack (issue 5.55), the gate
 * for turning INVOICES_ENABLED on: a seller drafts, edits and issues an
 * invoice, the client opens the public page and pays it, and the page says
 * Paid and links the receipt; an invoice past its due date reads Overdue and
 * can still be paid; a voided invoice cannot be paid.
 *
 * Same split as payment-loop.spec.ts. The client-facing surfaces (the public
 * invoice page, the checkout inside it, the receipt) are driven in a real
 * browser. The seller's actions go through the API with a session minted by
 * /__test__/session, because the dashboard's SessionGate is a live SEP-10
 * wallet flow with no wallet in a headless browser. The sheet that makes and
 * issues an invoice in the dashboard is covered by its component tests. The
 * payment is injected by /__test__/pay at the watcher's applyMatch boundary
 * (see apps/api/src/routes/test-only.ts for what that does and does not
 * prove).
 *
 * What this suite cannot cover: the ledger watcher is off under E2E_TEST_MODE,
 * so the overdue sweep (the `invoice.overdue` webhook, fired exactly once)
 * is covered on the API side in apps/api/test/invoice-lifecycle.test.ts, with
 * the real watcher loop. Here "overdue" is what the client and the seller see.
 *
 * Every test is its own seller, so each one issues INV-0001, whatever ran
 * before it and whether the API process is fresh or reused.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

let api: APIRequestContext;
let seller: APIRequestContext;

test.beforeEach(async () => {
  // `next dev` compiles each page the first time it is opened (/invoice, the
  // checkout, the receipt), which on a cold or busy runner is most of a test.
  test.slow();
  api = await playwrightRequest.newContext({ baseURL: LOCAL_API_URL });
  const minted = await api.post("/__test__/session", {
    data: { wallet: Keypair.random().publicKey(), name: "Invoice E2E Seller" },
  });
  expect(minted.ok(), "e2e session minting must succeed (is E2E_TEST_MODE=1 set?)").toBeTruthy();
  const { token } = (await minted.json()) as { token: string };
  seller = await playwrightRequest.newContext({
    baseURL: LOCAL_API_URL,
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  });
});

test.afterEach(async () => {
  await api?.dispose();
  await seller?.dispose();
});

interface InvoiceJson {
  id: string;
  number: string | null;
  status: string;
  total: string;
  linkId: string | null;
}

async function createDraft(over: Record<string, unknown> = {}): Promise<InvoiceJson> {
  const created = await seller.post("/invoices", {
    data: {
      clientName: "Acme Client",
      assetCode: "USDC",
      lineItems: [
        { description: "Development", quantity: 2, unitPrice: "50.00" },
        { description: "Hosting", quantity: 1, unitPrice: "25.00" },
      ],
      dueAt: Date.now() + 14 * DAY_MS,
      ...over,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  return ((await created.json()) as { invoice: InvoiceJson }).invoice;
}

async function issue(id: string): Promise<InvoiceJson> {
  const issued = await seller.post(`/invoices/${id}/issue`);
  expect(issued.status(), await issued.text()).toBe(200);
  return ((await issued.json()) as { invoice: InvoiceJson }).invoice;
}

async function publicStatus(id: string): Promise<string> {
  const res = await api.get(`/invoices/${id}/public`);
  expect(res.ok(), await res.text()).toBeTruthy();
  return ((await res.json()) as { status: string }).status;
}

test("create draft with 2 line items → edit → issue (INV-0001) → pay → paid → receipt", async ({ page }) => {
  // 1. A draft with two line items has a total and no number yet.
  const draft = await createDraft();
  expect(draft).toMatchObject({ status: "draft", number: null, total: "125" });

  // 2. Editing it re-prices it.
  const edited = await seller.patch(`/invoices/${draft.id}`, {
    data: {
      lineItems: [
        { description: "Development", quantity: 3, unitPrice: "50.00" },
        { description: "Hosting", quantity: 1, unitPrice: "25.00" },
      ],
    },
  });
  expect(edited.ok(), await edited.text()).toBeTruthy();
  expect(((await edited.json()) as { invoice: InvoiceJson }).invoice.total).toBe("175");

  // 3. Issuing gives it its number and a payable link.
  const invoice = await issue(draft.id);
  expect(invoice).toMatchObject({ number: "INV-0001", status: "open", total: "175" });
  expect(invoice.linkId).toBeTruthy();

  // 4. The client's page shows the invoice, as open, with a checkout to pay it.
  await page.goto(`/invoice/${invoice.id}`);
  await expect(page.getByRole("heading", { level: 1, name: "INV-0001" })).toBeVisible();
  await expect(page.locator(".invoice-header .pill")).toHaveText("Open");
  await expect(page.getByText("Acme Client")).toBeVisible();
  await expect(page.locator(".invoice-table tbody tr")).toHaveCount(2);
  await expect(page.locator(".invoice-total-row")).toContainText("175 USDC");
  await expect(page.locator(".qr-wrap svg")).toBeVisible();
  await expect(page.getByRole("link", { name: "View receipt" })).toHaveCount(0);

  // 5. The client's payment arrives (the watcher's applyMatch boundary).
  const paid = await api.post("/__test__/pay", { data: { linkId: invoice.linkId } });
  expect(paid.ok(), await paid.text()).toBeTruthy();
  expect(await paid.json()).toMatchObject({ outcome: "paid", becamePaid: true });

  // 6. The invoice page now says Paid and no longer offers to pay.
  await page.reload();
  await expect(page.locator(".invoice-header .pill")).toHaveText("Paid");
  await expect(page.locator(".qr-wrap")).toHaveCount(0);
  const seen = await seller.get("/invoices");
  const listed = ((await seen.json()) as { invoices: InvoiceJson[] }).invoices.find((i) => i.id === invoice.id);
  expect(listed?.status).toBe("paid");

  // 7. And it links the receipt, which shows what was paid for it.
  await page.getByRole("link", { name: "View receipt" }).click();
  await expect(page).toHaveURL(/\/r\/[^/]+$/);
  await expect(page.getByText("Invoice INV-0001")).toBeVisible();
  await expect(page.getByText("175 USDC")).toBeVisible();
});

test("an invoice past its due date reads Overdue, and can still be paid", async ({ page }) => {
  // A due date must be in the future when the invoice is made, so it is a few
  // seconds out and the test waits for the clock to pass it.
  const draft = await createDraft({ dueAt: Date.now() + 8_000 });
  const invoice = await issue(draft.id);

  await expect
    .poll(() => publicStatus(invoice.id), { timeout: 30_000, intervals: [1_000], message: "the invoice should become overdue once its due date passes" })
    .toBe("overdue");

  // The seller's list says so.
  const listRes = await seller.get("/invoices?status=overdue");
  const { invoices } = (await listRes.json()) as { invoices: InvoiceJson[] };
  expect(invoices.map((i) => i.id)).toEqual([invoice.id]);

  // So does the client's page, which still has the checkout.
  await page.goto(`/invoice/${invoice.id}`);
  await expect(page.locator(".invoice-header .pill")).toHaveText("Overdue");
  await expect(page.locator(".qr-wrap svg")).toBeVisible();

  // Paying it settles it.
  const paid = await api.post("/__test__/pay", { data: { linkId: invoice.linkId } });
  expect(await paid.json()).toMatchObject({ outcome: "paid", becamePaid: true });
  await page.reload();
  await expect(page.locator(".invoice-header .pill")).toHaveText("Paid");
  await expect(page.getByRole("link", { name: "View receipt" })).toBeVisible();
});

test("voiding an open invoice hides the pay controls and it cannot be paid", async ({ page }) => {
  const invoice = await issue((await createDraft({ clientName: "Cancelled Project" })).id);

  // Open: the client can pay it.
  await page.goto(`/invoice/${invoice.id}`);
  await expect(page.locator(".invoice-header .pill")).toHaveText("Open");
  await expect(page.locator(".qr-wrap svg")).toBeVisible();

  // The seller voids it.
  const voided = await seller.post(`/invoices/${invoice.id}/void`);
  expect(voided.ok(), await voided.text()).toBeTruthy();
  expect(((await voided.json()) as { invoice: InvoiceJson }).invoice.status).toBe("void");

  // The page says it was cancelled and offers nothing to pay with.
  await page.reload();
  await expect(page.locator(".invoice-header .pill")).toHaveText("Void");
  await expect(page.getByText("This invoice was cancelled")).toBeVisible();
  await expect(page.locator(".qr-wrap")).toHaveCount(0);

  // Its link is cancelled too, so the checkout it used to open refuses it.
  await page.goto(`/pay/${invoice.linkId}`);
  await expect(page.getByText("This payment link has been cancelled")).toBeVisible();
  await expect(page.locator(".qr-wrap")).toHaveCount(0);

  // Even a payment pushed at the dead link does not settle it or revive the invoice.
  const pushed = await api.post("/__test__/pay", { data: { linkId: invoice.linkId } });
  expect(await pushed.json()).toMatchObject({ becamePaid: false });
  expect(await publicStatus(invoice.id)).toBe("void");
  const link = await api.get(`/links/${invoice.linkId}`);
  expect(((await link.json()) as { link: { status: string } }).link.status).toBe("cancelled");

  // A voided invoice is not edited back to life either.
  const edit = await seller.patch(`/invoices/${invoice.id}`, { data: { clientName: "Someone else" } });
  expect(edit.status()).toBe(409);
});
