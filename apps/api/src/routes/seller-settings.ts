import { Hono } from "hono";
import { z } from "zod";
import { buildAuthMiddleware, type AuthVariables } from "../middleware/auth";
import type { SellerSettingsRepository } from "../repos/seller-settings";
import type { Container } from "../services/container";

const body = z.object({ showTransactions: z.boolean() }).strict();

/** The seller's own choices. Session only: an integrator's API key must not change what is public. */
export function sellerSettingsRoutes(
  c: Container,
  settings: SellerSettingsRepository,
): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use(
    "*",
    buildAuthMiddleware({
      session: c.auth.session,
      sellers: c.sellers,
      revocations: c.auth.revocations,
      apiKeyRepo: c.apiKeys,
      allowedOrigins: c.auth.allowedOrigins,
    }),
    async (ctx, next) => {
      if (ctx.get("authKind") !== "session") return ctx.json({ error: "forbidden" }, 403);
      return next();
    },
  );

  app.get("/", async (ctx) => ctx.json(await settings.get(ctx.get("seller").id)));

  app.put("/", async (ctx) => {
    const parsed = body.safeParse(await ctx.req.json().catch(() => null));
    if (!parsed.success) return ctx.json({ error: "invalid_body", issues: parsed.error.issues }, 400);
    await settings.save(ctx.get("seller").id, parsed.data);
    return ctx.json(parsed.data);
  });

  return app;
}
