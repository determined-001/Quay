// One page of quay-protect events from Soroban RPC (9.21). No storage and no loop:
// the caller owns the cursor and the schedule (`ProtectEventPoller`, 2.20).
import type { ProtectEvent } from "@checkout/core";
import { decodeProtectEvent } from "@checkout/stellar";
import { Address, type rpc } from "@stellar/stellar-sdk";

export type ProtectEventsRpc = Pick<rpc.Server, "getEvents">;

export interface ReadProtectEventsOptions {
  rpc: ProtectEventsRpc;
  contractId: string;
  from: { cursor: string } | { startLedger: number };
  /** Only these sellers' events. */
  sellers?: readonly string[];
  /** Default 200, at most 10000. */
  limit?: number;
}

export interface ProtectEventsPage {
  events: ProtectEvent[];
  /** Returned even when the page is empty, so progress can be stored. */
  cursor: string;
  latestLedger: number;
  oldestLedger: number;
  /** Events this reader does not know, or from failed calls. */
  skipped: number;
}

/** The start is older than what RPC keeps. Nothing was skipped; recovery is 2.21. */
export class CursorTooOldError extends Error {
  constructor(options?: { cause?: unknown }) {
    super("Event read start is out of range of what RPC retains", options);
    this.name = "CursorTooOldError";
  }
}

/** RPC allows 5 filters per request. */
const MAX_FILTERS = 5;

export async function readProtectEvents(opts: ReadProtectEventsOptions): Promise<ProtectEventsPage> {
  const limit = opts.limit ?? 200;
  const filter = (seller: string): rpc.Api.EventFilter => ({
    type: "contract",
    contractIds: [opts.contractId],
    topics: [["*", seller, "*"]],
  });
  const all = opts.sellers?.length
    ? opts.sellers.map((s) => filter(new Address(s).toScVal().toXDR("base64")))
    : [filter("*")];

  const responses: rpc.Api.GetEventsResponse[] = [];
  for (let i = 0; i < all.length; i += MAX_FILTERS) {
    const filters = all.slice(i, i + MAX_FILTERS);
    try {
      responses.push(await opts.rpc.getEvents({ ...opts.from, filters, limit }));
    } catch (error) {
      if (isOutOfRange(error)) throw new CursorTooOldError({ cause: error });
      throw error;
    }
  }

  const byId = new Map(responses.flatMap((r) => r.events).map((e) => [e.id, e]));
  // With several requests, resume from the least advanced one: a repeat is harmless, a gap is not.
  const cursor = responses.map((r) => r.cursor).sort()[0]!;
  const events: ProtectEvent[] = [];
  let skipped = 0;
  for (const raw of [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    // Throws on an event of our contract it cannot read: skipping it would lose money state.
    const event = decodeProtectEvent(raw, { contractIds: [opts.contractId] });
    if (event) events.push(event);
    else skipped += 1;
  }
  const last = responses.at(-1)!;
  return { events, cursor, latestLedger: last.latestLedger, oldestLedger: last.oldestLedger, skipped };
}

function isOutOfRange(error: unknown): boolean {
  const message = (error as { message?: unknown } | null)?.message;
  return /ledger range|cursor.{0,20}expired|out of range/i.test(String(message ?? error));
}
