import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { NOOP_LOGGER, type PaymentLink, type ProtectedOrder, type ProtectEvent } from "@checkout/core";
import { sellerAlerts } from "../src/db/schema";
import { sellerAlertRoutes } from "../src/routes/seller-alerts";
import { deadlineAlert, orderAlert, renderEmail } from "../src/services/alert-messages";
import { createResendMailer, type Email } from "../src/services/email";
import { eraseSellerIdentityLocal } from "../src/services/kyc-retention";
import { buildSellerExport } from "../src/services/privacy-export";
import { SellerAlerts } from "../src/services/seller-alerts";
import { createTestContainer, type TestContainer } from "./setup";

let container: TestContainer;
let sent: Email[];
let failing: boolean;
let clock: number;
let alerts: SellerAlerts;
let headers: Record<string, string>;
const code = () => /\d{6}/.exec(sent.at(-1)!.text)![0];

beforeEach(async () => {
  container = await createTestContainer();
  sent = [];
  failing = false;
  clock = Date.UTC(2026, 11, 24, 12);
  alerts = new SellerAlerts({
    db: container.db,
    send: async (email) => {
      if (failing) throw new Error("down");
      sent.push(email);
    },
    webUrl: "https://quay.test",
    testnet: true,
    logger: NOOP_LOGGER,
    now: () => clock,
  });
  const { seller } = container;
  headers = {
    authorization: `Bearer ${await container.tokenFor(seller.id, seller.wallet)}`,
    "content-type": "application/json",
  };
});
afterEach(() => container.client.close());

const call = (method: string, path: string, body?: unknown, on: SellerAlerts | null = alerts) =>
  sellerAlertRoutes({ ...container, alerts: on }).request(path, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const subscribe = async (email = "ada@example.com") => {
  await call("PUT", "/", { email });
  await call("POST", "/confirm", { code: code() });
};
const link = (over: Partial<PaymentLink> = {}) =>
  ({
    id: "lnk_1",
    sellerId: container.seller.id,
    title: "Leather sandals",
    amount: "5",
    paidAmount: "5",
    asset: { code: "USDC", issuer: "G" },
    protection: null,
    ...over,
  }) as PaymentLink;

describe("choosing where alerts go", () => {
  it("sends nothing but the code until the code is typed back", async () => {
    const res = await call("PUT", "/", { email: "ada@example.com" });
    expect(await res.json()).toEqual({ email: null, pendingEmail: "ada@example.com" });
    await alerts.linkPaid(link());
    expect(sent).toHaveLength(1);

    const confirmed = await call("POST", "/confirm", { code: code() });
    expect(await confirmed.json()).toEqual({ email: "ada@example.com", pendingEmail: null });
    await alerts.linkPaid(link());
    expect(sent.at(-1)).toMatchObject({ to: "ada@example.com", subject: "[Testnet] You've been paid 5.00 USDC: Leather sandals" });
  });

  it("stores the address encrypted", async () => {
    await subscribe();
    const [row] = await container.db.select().from(sellerAlerts);
    expect(JSON.stringify(row)).not.toContain("ada@");
  });

  it("stops accepting guesses after five, even the right one", async () => {
    await call("PUT", "/", { email: "ada@example.com" });
    const right = code();
    const wrong = right === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) expect((await call("POST", "/confirm", { code: wrong })).status).toBe(400);
    expect((await call("POST", "/confirm", { code: right })).status).toBe(410);
  });

  it("refuses a code after 15 minutes", async () => {
    await call("PUT", "/", { email: "ada@example.com" });
    clock += 15 * 60_000;
    expect((await call("POST", "/confirm", { code: code() })).status).toBe(410);
  });

  it("limits how many codes a seller can send", async () => {
    for (let i = 0; i < 5; i++) expect((await call("PUT", "/", { email: `a${i}@example.com` })).status).toBe(200);
    expect((await call("PUT", "/", { email: "a6@example.com" })).status).toBe(429);
    expect(sent).toHaveLength(5);
  });

  it("limits how many codes one address gets, whoever asks", async () => {
    for (let i = 0; i < 5; i++) expect(await alerts.requestCode(`seller${i}`, "Victim@example.com")).toBeNull();
    expect(await alerts.requestCode("another", "victim@example.com")).toBe("too_many_codes");
  });

  it("keeps the old address until the new one is confirmed", async () => {
    await subscribe("old@example.com");
    await call("PUT", "/", { email: "new@example.com" });
    await alerts.linkPaid(link());
    expect(sent.at(-1)!.to).toBe("old@example.com");
  });

  it("forgets the address on request, and when the seller erases their data", async () => {
    await subscribe();
    expect((await call("DELETE", "/")).status).toBe(200);
    expect(await container.db.select().from(sellerAlerts)).toEqual([]);

    await subscribe();
    expect((await buildSellerExport({ ...container, alerts } as never, container.seller)).alerts?.email).toBe("ada@example.com");
    await eraseSellerIdentityLocal(container.db, container.seller.id);
    expect(await container.db.select().from(sellerAlerts).where(eq(sellerAlerts.sellerId, container.seller.id))).toEqual([]);
  });

  it("says so when the email could not be sent, the address is bad, or alerts are off", async () => {
    expect((await call("PUT", "/", { email: "nope" })).status).toBe(400);
    failing = true;
    expect((await call("PUT", "/", { email: "ada@example.com" })).status).toBe(502);
    expect((await call("GET", "/", undefined, null)).status).toBe(501);
  });

  it("never fails the payment that caused an alert", async () => {
    await subscribe();
    failing = true;
    await expect(alerts.linkPaid(link())).resolves.toBeUndefined();
  });
});

describe("what alerts say", () => {
  const NOW = Date.UTC(2026, 11, 24, 12);
  const order = { acceptDeadline: NOW / 1000 + 3600 } as ProtectedOrder;
  const said = (kind: ProtectEvent["kind"], amount = "5", remaining = "0", now = NOW) =>
    orderAlert(link(), order, { kind, amount, remaining }, now);

  it("tells the seller when to accept a new order by", () => {
    const alert = said("paid", "5", "5")!;
    expect(alert.subject).toBe("New order: Leather sandals, 5.00 USDC");
    expect(alert.lines.join(" ")).toContain("before 24 Dec, 13:00 UTC");
  });

  it("does not ask the seller to accept an order whose time is already up", () => {
    const alert = said("paid", "5", "5", NOW + 2 * 3_600_000)!;
    expect(alert.subject).toBe("You missed an order: Leather sandals");
    expect(alert.lines.join(" ")).not.toContain("Accept the order");
  });

  it("gives the amount that reached the wallet, not the order's original amount", () => {
    expect(said("confirmed", "3")!.subject).toBe("You've been paid 3.00 USDC: Leather sandals");
  });

  it("only says the buyer confirmed when they did", () => {
    expect(said("confirmed")!.lines.join()).toContain("The buyer confirmed");
    expect(said("released")!.lines.join()).not.toContain("confirmed");
  });

  it("says what is left after a part refund", () => {
    expect(said("refunded", "2", "3")!.lines.join()).toContain("still holds 3.00 USDC");
  });

  it("stays quiet about a step the seller just took, and a deadline too close to act on", () => {
    expect(said("accepted")).toBeNull();
    const data = { amount: "5", acceptDeadline: new Date(NOW).toISOString() };
    expect(deadlineAlert(link(), { ...data, secondsLeft: 30 })).toBeNull();
    expect(deadlineAlert(link(), { ...data, secondsLeft: 3000 })!.subject).toBe("50 minutes left to accept: Leather sandals");
  });

  it("escapes a title in the HTML and keeps it on one line in the subject", () => {
    const email = renderEmail({ subject: "a\r\nBcc: x", lines: ['<img src=x onerror="1">'], footer: "f", testnet: false });
    expect(email.subject).toBe("a Bcc: x");
    expect(email.html).not.toContain("<img");
  });
});

describe("createResendMailer", () => {
  const email: Email = { to: "ada@example.com", subject: "s", text: "t", html: "h", key: "k1" };
  const mailer = (...statuses: number[]) => {
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(null, { status: statuses.shift()! }));
    return { fetcher, send: createResendMailer({ apiKey: "re_1", from: "Quay <a@b.c>", fetcher, sleep: async () => {} }) };
  };

  it("retries a temporary failure with the same key, so nothing is sent twice", async () => {
    const { fetcher, send } = mailer(503, 200);
    await send(email);
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [, init] of fetcher.mock.calls) {
      expect((init!.headers as Record<string, string>)["idempotency-key"]).toBe("k1");
      expect(JSON.parse(init!.body as string)).toEqual({ from: "Quay <a@b.c>", to: "ada@example.com", subject: "s", text: "t", html: "h" });
    }
  });

  it("gives up at once on a refusal, without repeating the address", async () => {
    const { fetcher, send } = mailer(422);
    await expect(send(email)).rejects.toThrow("email not sent (status 422)");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
