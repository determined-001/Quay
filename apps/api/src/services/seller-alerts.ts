import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import type { Logger, PaymentLink, ProtectedOrder, ProtectEvent } from "@checkout/core";
import type { DB } from "../db/client";
import { sellerAlerts } from "../db/schema";
import { MemoryStore, type RateLimitStore } from "../middleware/rate-limit";
import { deadlineAlert, orderAlert, paidAlert, renderEmail, type Alert } from "./alert-messages";
import type { SendEmail } from "./email";
import type { AcceptDeadlineNearPayload } from "./protected-deadline-warning";
import { decryptSecret, encryptSecret } from "./secret-crypto";

const CODE_TTL_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;
const HOUR_MS = 3_600_000;
/** Codes one seller can ask for in an hour, and codes one address can be sent in a day. */
const MAX_PER_SELLER = 5;
const MAX_PER_ADDRESS = 5;

export type AlertError = "too_many_codes" | "send_failed" | "wrong_code" | "code_expired";

export interface AlertState {
  /** Where alerts go now. */
  email: string | null;
  /** An address waiting for its code. */
  pendingEmail: string | null;
}

/**
 * Email alerts for sellers. An address gets nothing but its own code until its owner types that
 * code back, so Quay cannot be used to write to strangers.
 *
 * Alerts are best effort: they never hold up or fail the work that caused them. Webhooks are the
 * channel with a queue and retries.
 */
export class SellerAlerts {
  private readonly limits: RateLimitStore;
  private readonly now: () => number;

  constructor(
    private readonly deps: {
      db: DB;
      send: SendEmail;
      webUrl: string;
      testnet: boolean;
      logger: Logger;
      limits?: RateLimitStore;
      now?: () => number;
    },
  ) {
    this.limits = deps.limits ?? new MemoryStore();
    this.now = deps.now ?? Date.now;
  }

  private async row(sellerId: string) {
    const [row] = await this.deps.db.select().from(sellerAlerts).where(eq(sellerAlerts.sellerId, sellerId)).limit(1);
    return row ?? null;
  }

  async state(sellerId: string): Promise<AlertState> {
    const row = await this.row(sellerId);
    const waiting = row?.pendingEncrypted && (row.codeExpiresAt ?? 0) > this.now();
    return {
      email: row?.emailEncrypted ? decryptSecret(row.emailEncrypted) : null,
      pendingEmail: waiting ? decryptSecret(row.pendingEncrypted!) : null,
    };
  }

  /** Sends a code to `email`. Alerts keep going to the old address, if any, until it is typed back. */
  async requestCode(sellerId: string, email: string): Promise<AlertError | null> {
    const address = createHash("sha256").update(email.toLowerCase()).digest("hex");
    const bySeller = await this.limits.increment(`alert-code:seller:${sellerId}`, HOUR_MS);
    if (bySeller.count > MAX_PER_SELLER) return "too_many_codes";
    const byAddress = await this.limits.increment(`alert-code:address:${address}`, 24 * HOUR_MS);
    if (byAddress.count > MAX_PER_ADDRESS) return "too_many_codes";

    const code = String(randomInt(1_000_000)).padStart(6, "0");
    const now = this.now();
    const waiting = {
      pendingEncrypted: encryptSecret(email),
      codeEncrypted: encryptSecret(code),
      codeExpiresAt: now + CODE_TTL_MS,
      codeAttempts: 0,
      updatedAt: now,
    };
    await this.deps.db
      .insert(sellerAlerts)
      .values({ sellerId, ...waiting })
      .onConflictDoUpdate({ target: sellerAlerts.sellerId, set: waiting });
    try {
      await this.deps.send({
        to: email,
        key: `alert-code-${sellerId}-${now}`,
        ...renderEmail({
          subject: `${code} is your Quay code`,
          lines: [`Your code is ${code}. Type it into Quay's settings to get alerts here.`, "It works for 15 minutes."],
          footer: "If you didn't ask for this, ignore it. Nothing else will be sent to you.",
          testnet: this.deps.testnet,
        }),
      });
      return null;
    } catch (err) {
      this.deps.logger.error({ err, sellerId }, "alerts.code.failed");
      return "send_failed";
    }
  }

  async confirm(sellerId: string, code: string): Promise<AlertError | null> {
    const now = this.now();
    // Counting the attempt and reading the code are one statement, so guesses sent at once all count.
    const [row] = await this.deps.db
      .update(sellerAlerts)
      .set({ codeAttempts: sql`${sellerAlerts.codeAttempts} + 1` })
      .where(
        and(
          eq(sellerAlerts.sellerId, sellerId),
          isNotNull(sellerAlerts.pendingEncrypted),
          lt(sellerAlerts.codeAttempts, MAX_ATTEMPTS),
        ),
      )
      .returning();
    if (!row?.codeEncrypted || (row.codeExpiresAt ?? 0) <= now) return "code_expired";
    const expected = Buffer.from(decryptSecret(row.codeEncrypted));
    const given = Buffer.from(code);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "wrong_code";
    // Only the address this code was sent to: a newer request replaces the code with it.
    const [moved] = await this.deps.db
      .update(sellerAlerts)
      .set({
        emailEncrypted: row.pendingEncrypted,
        pendingEncrypted: null,
        codeEncrypted: null,
        codeExpiresAt: null,
        codeAttempts: 0,
        updatedAt: now,
      })
      .where(and(eq(sellerAlerts.sellerId, sellerId), eq(sellerAlerts.codeEncrypted, row.codeEncrypted)))
      .returning({ sellerId: sellerAlerts.sellerId });
    return moved ? null : "code_expired";
  }

  /** Stops alerts and forgets the address. */
  async remove(sellerId: string): Promise<void> {
    await this.deps.db.delete(sellerAlerts).where(eq(sellerAlerts.sellerId, sellerId));
  }

  orderChanged(link: PaymentLink, order: ProtectedOrder, event: ProtectEvent, duplicate: boolean): Promise<void> {
    return this.alert(link, orderAlert(link, order, event, this.now(), duplicate), event.id);
  }

  deadlineNear(link: PaymentLink, { data }: AcceptDeadlineNearPayload): Promise<void> {
    return this.alert(link, deadlineAlert(link, data), `deadline-${data.orderId}`);
  }

  /** An ordinary link was paid. A protected one is covered by its order's own alerts. */
  linkPaid(link: PaymentLink): Promise<void> {
    return this.alert(link, link.protection ? null : paidAlert(link), `paid-${link.id}`);
  }

  /** Never rejects: see the class note. */
  private async alert(link: PaymentLink, alert: Alert | null, key: string): Promise<void> {
    if (!alert) return;
    try {
      const row = await this.row(link.sellerId);
      if (!row?.emailEncrypted) return;
      await this.deps.send({
        to: decryptSecret(row.emailEncrypted),
        key: `alert-${key}`,
        ...renderEmail({
          subject: alert.subject,
          lines: alert.lines,
          button: { label: alert.action, url: `${this.deps.webUrl}/links/${encodeURIComponent(link.id)}` },
          footer: "You asked Quay for these alerts. You can stop them in Settings.",
          testnet: this.deps.testnet,
        }),
      });
    } catch (err) {
      this.deps.logger.error({ err, linkId: link.id, key }, "alerts.send.failed");
    }
  }
}
