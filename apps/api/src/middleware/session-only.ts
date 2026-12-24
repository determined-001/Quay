import type { Context, Next } from "hono";
import type { Container } from "../services/container";
import { buildAuthMiddleware, type AuthVariables } from "./auth";

/** The seller themselves, signed in. An integrator's API key is refused, whatever its scopes. */
export function sessionOnly(c: Pick<Container, "auth" | "sellers" | "apiKeys">) {
  return [
    buildAuthMiddleware({
      session: c.auth.session,
      sellers: c.sellers,
      revocations: c.auth.revocations,
      apiKeyRepo: c.apiKeys,
      allowedOrigins: c.auth.allowedOrigins,
    }),
    async (ctx: Context<{ Variables: AuthVariables }>, next: Next) => {
      if (ctx.get("authKind") !== "session") return ctx.json({ error: "forbidden" }, 403);
      return next();
    },
  ] as const;
}
