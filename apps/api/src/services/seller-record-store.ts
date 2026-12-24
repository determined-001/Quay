// The public seller record (4.81), built by 1.21's buildSellerRecord from the
// stored contract events and cached briefly (4.82).
import { buildSellerRecord, type ProtectedOrderRepository, type SellerRecord } from "@checkout/core";
import type { RecordKind, SellerRecordStore } from "../routes/sellers";
import { SellerRecordCache } from "./seller-record-cache";

const ALL = 100_000;
const EVENT_KINDS = ["paid", "accepted", "refunded", "reclaimed", "confirmed", "released"] as const;

export function createSellerRecordStore(
  orders: ProtectedOrderRepository,
  contractId: string,
  cache = new SellerRecordCache<SellerRecord>(),
): SellerRecordStore & { invalidate(seller: string): void } {
  const record = (seller: string) =>
    cache.getOrBuild(seller, async () => {
      const [own, events] = await Promise.all([
        orders.listBySeller(seller, { limit: ALL }),
        Promise.all(EVENT_KINDS.map((kind) => orders.listMatchedEvents(seller, kind, { limit: ALL }))),
      ]);
      return buildSellerRecord(
        seller,
        own,
        events.flat().map((e) => ({ ...e, eventId: e.id, type: e.kind })),
        { contractIds: [contractId] },
      );
    });

  return {
    invalidate: (seller) => cache.invalidate(seller),

    async matchedEvents(seller, kind: RecordKind, { before, limit }) {
      const { sources } = (await record(seller))[kind];
      return sources
        .flatMap((s) => (s.eventId === null ? [] : [s]))
        .reverse()
        .filter((s) => !before || s.eventId < before)
        .slice(0, limit)
        .map((s) => ({ ...s, closedAt: new Date(s.closedAt).toISOString() }));
    },

    async countMatched(seller) {
      const r = await record(seller);
      return {
        paid: r.paid.count,
        accepted: r.accepted.count,
        refunded: r.refunded.count,
        reclaimed: r.reclaimed.count,
        released: r.released.count,
        confirmedByBuyer: r.confirmedByBuyer.count,
      };
    },

    async seenRange(seller) {
      const { firstAt, lastAt } = await record(seller);
      const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
      return { first: iso(firstAt), last: iso(lastAt) };
    },
  };
}
