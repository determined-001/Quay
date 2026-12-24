// Seller record: factual, auditable counts of a seller's protected orders,
// derived strictly from on-chain events matched to the seller's own Quay links.
//
// Important honesty note: a seller who pays their own Quay links can still
// inflate their counts. Every surface that displays a SellerRecord (#656, #704,
// #737) repeats this fact.
//
// Privacy: no amounts, no buyer addresses, and no ratios, scores, or ratings
// ever appear in `SellerRecord`.

/**
 * Where a count came from. An order rebuilt with `get_order` after a retention
 * gap has no event, so it says why there is no transaction instead of guessing one.
 */
export type SellerRecordSource =
  | {
      orderId: string;
      eventId: string;
      txHash: string;
      ledger: number;
      /** Ledger close time, epoch ms. */
      closedAt: number;
    }
  | { orderId: string; eventId: null; txHash: null; reason: "recovered_after_gap" };

export interface SellerRecordCount {
  count: number;
  sources: SellerRecordSource[];
}

export interface SellerRecordGap {
  fromLedger: number;
  toLedger: number;
}

export interface SellerRecord {
  seller: string;
  contractIds: string[];
  paid: SellerRecordCount;
  accepted: SellerRecordCount;
  released: SellerRecordCount;
  /** The part of `released` where the buyer confirmed, rather than the window running out. */
  confirmedByBuyer: SellerRecordCount;
  refunded: SellerRecordCount;
  refundedInFull: SellerRecordCount;
  reclaimed: SellerRecordCount;
  /** paid - released - refundedInFull - reclaimed. */
  open: number;
  firstAt: number | null;
  lastAt: number | null;
  complete: boolean;
  gaps: SellerRecordGap[];
}

/**
 * Minimal order shape read by `buildSellerRecord`.
 * Compatible with `ProtectedOrder` (issue 1.15 / #649) once merged.
 */
export interface SellerRecordOrderInput {
  orderId: string;
  contractId: string;
  linkId: string | null;
  seller: string;
  state: "held" | "accepted" | "refunded" | "reclaimed" | "released";
}

/**
 * Minimal contract event shape read by `buildSellerRecord`.
 * Compatible with `ProtectEvent` (issue 1.16 / #650) once merged.
 */
export interface SellerRecordEventInput {
  eventId: string;
  contractId: string;
  orderId: string;
  seller: string;
  type: "paid" | "accepted" | "refunded" | "reclaimed" | "confirmed" | "released";
  txHash: string;
  ledger: number;
  closedAt: number;
}

export interface BuildSellerRecordOptions {
  /** Contract IDs for a single network (testnet and mainnet are never mixed). */
  contractIds: readonly string[];
  /** Known ledger retention/indexer gaps; any gap marks `complete: false`. */
  gaps?: readonly SellerRecordGap[];
}

function toSource(ev: SellerRecordEventInput): SellerRecordSource {
  return {
    orderId: ev.orderId,
    eventId: ev.eventId,
    txHash: ev.txHash,
    ledger: ev.ledger,
    closedAt: ev.closedAt,
  };
}

/**
 * Builds a factual `SellerRecord` for one seller on one network.
 *
 * Throws if `contractIds` is empty so a record can never silently mix or drop
 * networks.
 */
export function buildSellerRecord(
  seller: string,
  orders: readonly SellerRecordOrderInput[],
  events: readonly SellerRecordEventInput[],
  options: BuildSellerRecordOptions,
): SellerRecord {
  // A record belongs to one network; contractIds must be explicitly provided.
  if (options.contractIds.length === 0) {
    throw new Error("buildSellerRecord requires at least one contractId");
  }

  const allowedContracts = new Set(options.contractIds);
  const gaps = [...(options.gaps ?? [])];

  // Count only orders matched to the seller's own Quay links (`linkId !== null`).
  // Orders paid directly on the public contract are stored but never counted,
  // because anyone could pay 1 stroop and reclaim it to inflate "reclaimed".
  const matchedOrders = new Map<string, SellerRecordOrderInput>();
  for (const order of orders) {
    if (order.seller !== seller) continue;
    if (!allowedContracts.has(order.contractId)) continue;
    if (order.linkId === null) continue;
    matchedOrders.set(order.orderId, order);
  }

  // Filter events to this seller, allowed contracts, and matched orders.
  // Deduplicate repeated event IDs and sort deterministically by eventId so
  // input order never affects the result.
  const seenEventIds = new Set<string>();
  const filteredEvents: SellerRecordEventInput[] = [];
  for (const ev of events) {
    if (ev.seller !== seller) continue;
    if (!allowedContracts.has(ev.contractId)) continue;
    if (!matchedOrders.has(ev.orderId)) continue;
    if (seenEventIds.has(ev.eventId)) continue;
    seenEventIds.add(ev.eventId);
    filteredEvents.push(ev);
  }
  filteredEvents.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));

  const paidOrders = new Set<string>();
  const paidSources: SellerRecordSource[] = [];

  const acceptedOrders = new Set<string>();
  const acceptedSources: SellerRecordSource[] = [];

  // Count orders, not events: two partial refunds of one order yield
  // refunded.count === 1 with two sources.
  const refundedOrders = new Set<string>();
  const refundedSources: SellerRecordSource[] = [];

  const refundedInFullOrders = new Set<string>();
  const refundedInFullSources: SellerRecordSource[] = [];

  const releasedOrders = new Set<string>();
  const releasedSources: SellerRecordSource[] = [];

  const confirmedOrders = new Set<string>();
  const confirmedSources: SellerRecordSource[] = [];

  const reclaimedOrders = new Set<string>();
  const reclaimedSources: SellerRecordSource[] = [];

  let firstAt: number | null = null;
  let lastAt: number | null = null;

  for (const ev of filteredEvents) {
    if (firstAt === null || ev.closedAt < firstAt) firstAt = ev.closedAt;
    if (lastAt === null || ev.closedAt > lastAt) lastAt = ev.closedAt;

    const order = matchedOrders.get(ev.orderId);
    if (!order) continue;
    const source = toSource(ev);

    switch (ev.type) {
      case "paid":
        paidOrders.add(ev.orderId);
        paidSources.push(source);
        break;
      case "accepted":
        acceptedOrders.add(ev.orderId);
        acceptedSources.push(source);
        break;
      case "refunded":
        refundedOrders.add(ev.orderId);
        refundedSources.push(source);
        // refundedInFull counts orders that ended in state `refunded`.
        if (order.state === "refunded") {
          refundedInFullOrders.add(ev.orderId);
          refundedInFullSources.push(source);
        }
        break;
      case "confirmed":
      case "released":
        // released counts orders that ended `released` via confirmed or released.
        if (order.state === "released") {
          releasedOrders.add(ev.orderId);
          releasedSources.push(source);
          if (ev.type === "confirmed") {
            confirmedOrders.add(ev.orderId);
            confirmedSources.push(source);
          }
        }
        break;
      case "reclaimed":
        // reclaimed counts orders that ended `reclaimed` (never counted as a refund).
        if (order.state === "reclaimed") {
          reclaimedOrders.add(ev.orderId);
          reclaimedSources.push(source);
        }
        break;
    }
  }

  const paidCount = paidOrders.size;
  const releasedCount = releasedOrders.size;
  const refundedInFullCount = refundedInFullOrders.size;
  const reclaimedCount = reclaimedOrders.size;

  // open = paid - released - refundedInFull - reclaimed
  const open = paidCount - releasedCount - refundedInFullCount - reclaimedCount;

  return {
    seller,
    contractIds: [...options.contractIds],
    paid: { count: paidCount, sources: paidSources },
    accepted: { count: acceptedOrders.size, sources: acceptedSources },
    released: { count: releasedCount, sources: releasedSources },
    confirmedByBuyer: { count: confirmedOrders.size, sources: confirmedSources },
    refunded: { count: refundedOrders.size, sources: refundedSources },
    refundedInFull: { count: refundedInFullCount, sources: refundedInFullSources },
    reclaimed: { count: reclaimedCount, sources: reclaimedSources },
    open,
    firstAt,
    lastAt,
    // complete is false when any gap exists.
    complete: gaps.length === 0,
    gaps,
  };
}
