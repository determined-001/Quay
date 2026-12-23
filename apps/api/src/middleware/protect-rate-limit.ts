import { rateLimit, type RateLimitStore } from "./rate-limit";

/** Limiters for protected payments (4.90). Each has its own bucket name, so reading
 *  seller records can never use up the strict sign-in and link-creation budget. */

export function sellerRecordLimit(options: {
  windowMs: number;
  max: number;
  store: RateLimitStore;
  trustProxyHops: number;
}) {
  return rateLimit({ ...options, name: "seller_record" });
}

/** Keyed per link, not per IP: every prepare call costs a simulation, however many
 *  addresses it comes from. Mount in addition to the strict limiter. */
export function protectPrepareLimit(options: {
  windowMs: number;
  max: number;
  store: RateLimitStore;
  param?: string;
}) {
  const { param = "id", ...limits } = options;
  return rateLimit({
    ...limits,
    name: "protect_prepare",
    keyFor: (ctx) => `protect-prepare:${ctx.req.param(param)}`,
  });
}
