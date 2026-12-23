import { StrKey } from "@stellar/stellar-sdk";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { SELLER_RECORD_CACHE_CONTROL } from "../services/seller-record-cache";

// The public seller record (4.81). Only on-chain facts leave this route.

export const RECORD_KINDS = ["paid", "accepted", "refunded", "reclaimed", "released"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export interface RecordEntry {
  eventId: string;
  orderId: string;
  txHash: string;
  ledger: number;
  closedAt: string;
}

/** Events of the configured contract whose order is matched to a link, newest first. */
export interface SellerRecordStore {
  matchedEvents(
    seller: string,
    kind: RecordKind,
    page: { before?: string; limit: number },
  ): Promise<RecordEntry[]>;
  countMatched(seller: string): Promise<Record<RecordKind, number>>;
  seenRange(seller: string): Promise<{ first: string | null; last: string | null }>;
}

export const RECORD_METHOD =
  "Counts include only orders paid through the seller's own Quay links. A seller paying their " +
  "own links can still inflate them. Nothing here is a fraud guarantee.";

export function sellerRoutes(options: {
  store: SellerRecordStore;
  network: string;
  contractId: string;
  enabled: boolean;
}): Hono {
  const { store, network, contractId, enabled } = options;
  const app = new Hono();
  app.use("*", cors({ origin: "*", allowMethods: ["GET"] }));
  app.use("*", async (ctx, next) => {
    if (!enabled) return ctx.json({ error: "not_found" }, 404);
    await next();
    if (ctx.res.ok) ctx.header("Cache-Control", SELLER_RECORD_CACHE_CONTROL);
  });

  app.get("/:address/record", async (ctx) => {
    const seller = ctx.req.param("address");
    if (!StrKey.isValidEd25519PublicKey(seller)) {
      return ctx.json({ error: "invalid_address" }, 400);
    }
    const [counts, seen, recent] = await Promise.all([
      store.countMatched(seller),
      store.seenRange(seller),
      Promise.all(
        RECORD_KINDS.map(async (kind) => [
          kind,
          (await store.matchedEvents(seller, kind, { limit: 10 })).map(publicEntry),
        ]),
      ),
    ]);
    return ctx.json({
      seller,
      network,
      contractId,
      audited: false,
      counts,
      firstSeenAt: seen.first,
      lastSeenAt: seen.last,
      recent: Object.fromEntries(recent),
      method: RECORD_METHOD,
    });
  });

  app.get("/:address/record/:kind", async (ctx) => {
    const seller = ctx.req.param("address");
    const kind = ctx.req.param("kind") as RecordKind;
    if (!StrKey.isValidEd25519PublicKey(seller)) {
      return ctx.json({ error: "invalid_address" }, 400);
    }
    if (!RECORD_KINDS.includes(kind)) return ctx.json({ error: "not_found" }, 404);
    const limit = Number(ctx.req.query("limit") ?? 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return ctx.json({ error: "invalid_limit" }, 400);
    }
    const events = await store.matchedEvents(seller, kind, {
      before: ctx.req.query("before"),
      limit,
    });
    return ctx.json({
      events: events.map(publicEntry),
      nextBefore: events.length === limit ? events.at(-1)!.eventId : null,
    });
  });

  return app;
}

/** Copies named fields only, so a store row can never leak Quay's own data. */
function publicEntry({ eventId, orderId, txHash, ledger, closedAt }: RecordEntry): RecordEntry {
  return { eventId, orderId, txHash, ledger, closedAt };
}
