import { Hono } from "hono";
import { z } from "zod";
import type { AuthVariables } from "../middleware/auth";
import { sessionOnly } from "../middleware/session-only";
import type { Container } from "../services/container";
import type { AlertError } from "../services/seller-alerts";

const addressBody = z.object({ email: z.string().trim().email().max(254) }).strict();
const codeBody = z.object({ code: z.string().trim().regex(/^\d{6}$/) }).strict();

const STATUS: Record<AlertError, 400 | 410 | 429 | 502> = {
  wrong_code: 400,
  code_expired: 410,
  too_many_codes: 429,
  send_failed: 502,
};

/** Where the seller's email alerts go. Session only. 501 where the operator has no email service. */
export function sellerAlertRoutes(c: Container): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const alerts = c.alerts;
  app.use("*", ...sessionOnly(c));
  if (!alerts) {
    app.all("*", (ctx) => ctx.json({ error: "alerts_disabled" }, 501));
    return app;
  }

  app.get("/", async (ctx) => ctx.json(await alerts.state(ctx.get("seller").id)));

  app.put("/", async (ctx) => {
    const parsed = addressBody.safeParse(await ctx.req.json().catch(() => null));
    if (!parsed.success) return ctx.json({ error: "invalid_email" }, 400);
    const { id } = ctx.get("seller");
    const error = await alerts.requestCode(id, parsed.data.email);
    return error ? ctx.json({ error }, STATUS[error]) : ctx.json(await alerts.state(id));
  });

  app.post("/confirm", async (ctx) => {
    const parsed = codeBody.safeParse(await ctx.req.json().catch(() => null));
    if (!parsed.success) return ctx.json({ error: "wrong_code" }, 400);
    const { id } = ctx.get("seller");
    const error = await alerts.confirm(id, parsed.data.code);
    return error ? ctx.json({ error }, STATUS[error]) : ctx.json(await alerts.state(id));
  });

  app.delete("/", async (ctx) => {
    await alerts.remove(ctx.get("seller").id);
    return ctx.json({ email: null, pendingEmail: null });
  });

  return app;
}
