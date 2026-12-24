import { Hono, type Context, type MiddlewareHandler } from "hono";
import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";
import { env } from "../env";
import { buildAuthMiddleware, requireScope, type AuthVariables } from "../middleware/auth";
import { idempotency } from "../middleware/idempotency";
import { protectedPaymentsGate } from "../middleware/protected-gate";
import type { Container } from "../services/container";
import { HttpError } from "../services/link-service";

const payBody = z.object({
  buyer: z.string().refine((v) => StrKey.isValidEd25519PublicKey(v), "buyer must be a G address"),
});
const submitBody = z.object({ preparedId: z.string().min(1).max(64), signedXdr: z.string().min(1).max(64_000) });
const address = z.string().refine((v) => StrKey.isValidEd25519PublicKey(v), "must be a G address");
const orderId = z.string().regex(/^[0-9a-f]{64}$/);
const reclaimBody = z.object({ orderId, source: address });
const confirmBody = z.object({ orderId, buyer: address });
const sellerBody = z.object({ orderId: z.string().regex(/^[0-9a-f]{64}$/).optional() });
const refundBody = sellerBody.extend({ amount: z.string().min(1).max(32) });

export function protectedRoutes(c: Container, strictRateLimit: MiddlewareHandler) {
  const app = new Hono<{ Variables: AuthVariables }>();
  const gate = protectedPaymentsGate(env.protectedPaymentsEnabled);
  const auth = buildAuthMiddleware({
    session: c.auth.session,
    sellers: c.sellers,
    revocations: c.auth.revocations,
    apiKeyRepo: c.apiKeys,
    allowedOrigins: c.auth.allowedOrigins,
  });
  const idempotent = idempotency(c.db);

  const handle = async <T>(
    ctx: Context,
    schema: z.ZodType<T>,
    run: (service: NonNullable<Container["protectedPayments"]>, body: T) => Promise<object>,
    status: 200 | 202 = 200,
  ) => {
    const parsed = schema.safeParse(await ctx.req.json().catch(() => null));
    if (!parsed.success) return ctx.json({ error: "invalid_body", issues: parsed.error.issues }, 400);
    if (!c.protectedPayments) return ctx.json({ error: "protection_unavailable" }, 503);
    try {
      return ctx.json(await run(c.protectedPayments, parsed.data), status);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      const retryAfter = err.extra?.retryAfter;
      if (typeof retryAfter === "number") ctx.header("Retry-After", String(retryAfter));
      return ctx.json({ error: err.message, ...err.extra }, err.status as 400);
    }
  };

  // Public: the buyer's signature is what proves who is paying.
  app.post("/:id/protected/pay", gate, strictRateLimit, (ctx) =>
    handle(ctx, payBody, (s, body) => s.preparePay(ctx.req.param("id"), body.buyer)),
  );
  // Public too. Accepts only the exact transaction prepared earlier, and changes
  // no order state: that happens when the contract's event is ingested (4.73).
  app.post("/:id/protected/submit", gate, strictRateLimit, (ctx) =>
    handle(ctx, submitBody, (s, body) => s.submitPrepared(ctx.req.param("id"), body.preparedId, body.signedXdr), 202),
  );

  // Public: the page never learns the buyer's address, so the server checks it (4.79).
  app.post("/:id/protected/reclaim", gate, strictRateLimit, (ctx) =>
    handle(ctx, reclaimBody, (s, body) => s.prepareReclaim(ctx.req.param("id"), body.orderId, body.source)),
  );
  app.post("/:id/protected/confirm", gate, strictRateLimit, (ctx) =>
    handle(ctx, confirmBody, (s, body) => s.prepareConfirm(ctx.req.param("id"), body.orderId, body.buyer)),
  );

  const seller = [gate, strictRateLimit, auth, requireScope("protected:manage"), idempotent] as const;
  app.post("/:id/protected/accept", ...seller, (ctx) =>
    handle(ctx, sellerBody, (s, body) => s.prepareAccept(ctx.get("seller").id, ctx.req.param("id"), body)),
  );
  app.post("/:id/protected/refund", ...seller, (ctx) =>
    handle(ctx, refundBody, (s, body) => s.prepareRefund(ctx.get("seller").id, ctx.req.param("id"), body)),
  );
  app.post("/:id/protected/release", ...seller, (ctx) =>
    handle(ctx, sellerBody, (s, body) => s.prepareRelease(ctx.get("seller").id, ctx.req.param("id"), body)),
  );

  return app;
}
