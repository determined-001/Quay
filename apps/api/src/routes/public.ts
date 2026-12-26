import { Hono } from "hono";
import type { Container } from "../services/container";
import { linkRefundSummary } from "@checkout/core";
import { paidWithFor } from "../services/paid-with";
import { env } from "../env";
import { toReceiptOrders } from "./receipt-orders";

export function publicRoutes(c: Container): Hono {
  const app = new Hono();

  // Public receipt — no auth. Only returns fields safe to share with a buyer.
  app.get("/:reference", async (ctx) => {
    const link = await c.links.findByReference(ctx.req.param("reference"));
    if (!link) return ctx.json({ error: "not_found" }, 404);

    // A protected payment has a receipt from the moment the contract holds it: the link itself
    // stays `active` until the money reaches the seller, and forever if it goes back.
    const orders =
      link.protection && c.protectedOrders
        ? toReceiptOrders(
            await c.protectedOrders.listByLink(link.id),
            (await c.protectedOrders.listEventsByLink?.(link.id)) ?? [],
          )
        : [];

    // Only show settled states; an unpaid link is not a receipt.
    const settled = new Set(["paid", "offramp_pending", "offramp_settled", "offramp_failed"]);
    if (!settled.has(link.status) && orders.length === 0) {
      return ctx.json({ error: "not_found" }, 404);
    }

    const payments = await c.links.listPaymentsForLink(link.id);

    // What the buyer got back (issue 5.45). Only refunds that are on the
    // ledger: one still being signed or submitted may never arrive. Each is
    // its amount and transaction hash and nothing else, so the address it
    // was sent to never reaches a public page. Left out while refunds are off.
    let refundFields: { refundedAmount?: string; refunds?: Array<{ amount: string; txHash: string | null }> } = {};
    if (env.refundsEnabled) {
      const confirmed = (await c.refunds.listByLink(link.id))
        .filter((refund) => refund.status === "confirmed")
        .sort((a, b) => a.createdAt - b.createdAt);
      refundFields = {
        refundedAmount: linkRefundSummary(payments, confirmed).refundedAmount,
        refunds: confirmed.map((refund) => ({ amount: refund.amount, txHash: refund.txHash })),
      };
    }

    return ctx.json({
      reference: link.reference,
      title: link.title,
      amount: link.amount,
      asset: link.asset,
      status: link.status,
      txHash: link.txHash,
      // A protected link never ties a wallet to a purchase.
      payer: link.protection ? null : link.payer,
      paidAmount: link.paidAmount,
      // The source side of each path payment — what the buyer actually spent
      // (issue 4.66). Null when every payment was a plain payment.
      paidWith: paidWithFor(payments),
      ...refundFields,
      // When the money arrived. `updatedAt` moves again when the seller cashes out.
      paidAt: payments.length ? Math.max(...payments.map((p) => p.createdAt)) : null,
      orders,
      // Where the buyer acts on a protected order. An ordinary receipt has nothing to act on.
      linkId: orders.length ? link.id : null,
      createdAt: link.createdAt,
      updatedAt: link.updatedAt,
    });
  });

  return app;
}
