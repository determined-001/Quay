import { describe, expect, it } from "vitest";
import {
  buildTimeline,
  type ProtectedTimelineEvent,
} from "../app/links/[id]/LinkDetailClient";
import type { PaymentLink } from "../lib/api";

const BASE_LINK: PaymentLink = {
  id: "lnk_prot_1",
  sellerId: "sel_1",
  reference: "REF-PROT",
  amount: "50.00",
  asset: { code: "USDC", issuer: "GISSUER" },
  destination: "GDEST",
  status: "paid",
  title: "Protected Order",
  muxedId: null,
  payer: "GPAYER",
  txHash: "aaaa000000000000000000000000000000000000000000000000000000000001",
  paidAmount: "50.00",
  overpaidAmount: null,
  offrampJobId: null,
  offrampTargetCurrency: null,
  offrampStatus: null,
  offrampIndicativeRate: null,
  offrampRate: null,
  offrampRateDelta: null,
  offrampFeeAmount: null,
  offrampFeeCurrency: null,
  offrampFeeSource: null,
  offrampNetTargetAmount: null,
  isDemo: false,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_060_000,
  expiresAt: 1_700_003_600_000,
};

const EVENTS: ProtectedTimelineEvent[] = [
  { id: "e1", kind: "held", ledgerCloseTime: 1_700_000_060, txHash: "hash1" },
  { id: "e2", kind: "accepted", ledgerCloseTime: 1_700_000_120, txHash: "hash2" },
  { id: "e3", kind: "refunded", ledgerCloseTime: 1_700_000_180, txHash: "hash3", amount: "10.00", assetCode: "USDC" },
  { id: "e4", kind: "reclaimed", ledgerCloseTime: 1_700_000_240, txHash: "hash4" },
  { id: "e5", kind: "confirmed", ledgerCloseTime: 1_700_000_300, txHash: "hash5" },
  { id: "e6", kind: "released", ledgerCloseTime: 1_700_000_360, txHash: "hash6" },
];

describe("buildTimeline with protected events", () => {
  it("keeps plain links unchanged when protectedEvents is omitted", () => {
    const events = buildTimeline(BASE_LINK, []);
    expect(events.map((e) => e.type)).toEqual(["created", "paid"]);
  });

  it("adds all six protected events in ledger order with exact labels and refund meta", () => {
    const events = buildTimeline(BASE_LINK, [], null, [], EVENTS);
    const prot = events.filter((e) => e.type.startsWith("protected_"));

    expect(prot.map((e) => e.type)).toEqual([
      "protected_held",
      "protected_accepted",
      "protected_refunded",
      "protected_reclaimed",
      "protected_confirmed",
      "protected_released",
    ]);
    expect(prot.map((e) => e.label)).toEqual([
      "Buyer's payment held by the contract",
      "Accepted by you",
      "Refunded 10.00 USDC",
      "Taken back by the buyer",
      "Confirmed by the buyer",
      "Released to you",
    ]);
    expect(prot.map((e) => e.detail)).toEqual(["hash1", "hash2", "hash3", "hash4", "hash5", "hash6"]);
    expect(prot[2]?.meta?.amount).toBe("10.00 USDC");
  });

  it("emits exactly one payment event when protected_held exists", () => {
    const events = buildTimeline(BASE_LINK, [], null, [], [EVENTS[0]!]);
    expect(events.filter((e) => e.type === "paid")).toHaveLength(0);
    expect(events.filter((e) => e.type === "protected_held")).toHaveLength(1);
  });
});
