import { describe, it, expect } from "vitest";
import {
  assetCodeSchema,
  submitPaymentSchema,
  createLinkSchema,
  linkProtectionSchema,
  registerWebhookSchema,
  listWebhookDeliveriesQuerySchema,
  cashOutSchema,
  cashOutQuoteQuerySchema,
  currencyCodeSchema,
  transferSentSchema,
  orderIdSchema,
  accountAddressSchema,
  contractIdSchema,
  decimalAmountSchema,
  txHashSchema,
  protectedOrderSchema,
  sellerRecordSchema,
  type ProtectedOrderWire,
  type SellerRecordWire,
} from "../src/schemas";
import type { SellerRecord } from "../src/domain/seller-record";
import type { ProtectedOrder } from "../src/domain/protected-order";

// ── assetCodeSchema ──────────────────────────────────────────────────────────

describe("assetCodeSchema", () => {
  it("accepts the two MVP assets", () => {
    expect(assetCodeSchema.safeParse("USDC").success).toBe(true);
    expect(assetCodeSchema.safeParse("XLM").success).toBe(true);
  });

  it("rejects anything outside the allowlist, case-sensitively", () => {
    for (const code of ["BTC", "usdc", "xlm", "", "USDC "]) {
      expect(assetCodeSchema.safeParse(code).success).toBe(false);
    }
  });
});

// ── submitPaymentSchema ──────────────────────────────────────────────────────

describe("submitPaymentSchema", () => {
  it("accepts a body at the 64,000-character bound", () => {
    const parsed = submitPaymentSchema.safeParse({ signedXdr: "a".repeat(64_000) });
    expect(parsed.success).toBe(true);
  });

  it("trims before measuring, so padding does not spend the bound", () => {
    const parsed = submitPaymentSchema.safeParse({ signedXdr: "  abc  " });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.signedXdr).toBe("abc");
  });

  it("rejects 64,001 characters and anything empty after trimming", () => {
    expect(submitPaymentSchema.safeParse({ signedXdr: "a".repeat(64_001) }).success).toBe(false);
    expect(submitPaymentSchema.safeParse({ signedXdr: "" }).success).toBe(false);
    expect(submitPaymentSchema.safeParse({ signedXdr: "   " }).success).toBe(false);
    expect(submitPaymentSchema.safeParse({}).success).toBe(false);
  });
});

// ── createLinkSchema ─────────────────────────────────────────────────────────

describe("createLinkSchema", () => {
  it("trims the title and pins its bounds", () => {
    const parsed = createLinkSchema.safeParse({ title: "  Coffee fund  ", amount: "1" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.title).toBe("Coffee fund");

    expect(createLinkSchema.safeParse({ title: "a".repeat(120), amount: "1" }).success).toBe(true);
    expect(createLinkSchema.safeParse({ title: "a".repeat(121), amount: "1" }).success).toBe(false);
    expect(createLinkSchema.safeParse({ title: "   ", amount: "1" }).success).toBe(false);
    expect(createLinkSchema.safeParse({ amount: "1" }).success).toBe(false);
  });

  it("accepts positive amounts the money regex accepts and rejects the rest", () => {
    for (const amount of ["1", "12.3456789", " 7 "]) {
      expect(createLinkSchema.safeParse({ title: "t", amount }).success).toBe(true);
    }
    // "0" is well-formed but not positive (issue 1.10).
    for (const amount of ["", "abc", "0", "1.12345678", "1.", ".5", "-1", "1e3", "   "]) {
      expect(createLinkSchema.safeParse({ title: "t", amount }).success).toBe(false);
    }
  });

  it("defaults assetCode to USDC and validates the allowlist", () => {
    const parsed = createLinkSchema.safeParse({ title: "t", amount: "1" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.assetCode).toBe("USDC");

    expect(createLinkSchema.safeParse({ title: "t", amount: "1", assetCode: "XLM" }).success).toBe(true);
    expect(createLinkSchema.safeParse({ title: "t", amount: "1", assetCode: "BTC" }).success).toBe(false);
  });

  it("pins expiresInMinutes to 43,200 minutes (30 days)", () => {
    expect(createLinkSchema.safeParse({ title: "t", amount: "1", expiresInMinutes: 43_200 }).success).toBe(true);
    expect(createLinkSchema.safeParse({ title: "t", amount: "1", expiresInMinutes: 43_201 }).success).toBe(false);
    for (const minutes of [0, -1, 1.5, Number.NaN, "60"]) {
      expect(createLinkSchema.safeParse({ title: "t", amount: "1", expiresInMinutes: minutes }).success).toBe(false);
    }
  });

  it("leaves expiresInMinutes and isDemo undefined when omitted, and types isDemo", () => {
    const parsed = createLinkSchema.safeParse({ title: "t", amount: "1" });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.expiresInMinutes).toBeUndefined();
      expect(parsed.data.isDemo).toBeUndefined();
    }

    expect(createLinkSchema.safeParse({ title: "t", amount: "1", isDemo: true }).success).toBe(true);
    expect(createLinkSchema.safeParse({ title: "t", amount: "1", isDemo: "true" }).success).toBe(false);
  });

  it("parses a link without protection to exactly the object it did before 1.18", () => {
    const parsed = createLinkSchema.parse({ title: "t", amount: "1", expiresInMinutes: 60 });
    expect(parsed).toStrictEqual({ title: "t", amount: "1", assetCode: "USDC", expiresInMinutes: 60 });
    expect("protection" in parsed).toBe(false);
  });

  it("accepts a protection option and passes it through unchanged", () => {
    const protection = { acceptSecs: 86_400, releaseSecs: 604_800 };
    const parsed = createLinkSchema.parse({ title: "t", amount: "1", protection });
    expect(parsed.protection).toStrictEqual(protection);
  });
});

// ── linkProtectionSchema ─────────────────────────────────────────────────────

describe("linkProtectionSchema", () => {
  const NINETY_DAYS = 90 * 24 * 60 * 60;
  const ok = { acceptSecs: 3600, releaseSecs: 3600 };

  it.each([
    ["zero", 0],
    ["negative", -1],
    ["fractional", 1.5],
    ["over 90 days", NINETY_DAYS + 1],
    ["a string", "3600"],
  ])("refuses a %s window, for either field", (_label, value) => {
    expect(linkProtectionSchema.safeParse({ ...ok, acceptSecs: value }).success).toBe(false);
    expect(linkProtectionSchema.safeParse({ ...ok, releaseSecs: value }).success).toBe(false);
  });

  it("accepts 1 second and exactly 90 days", () => {
    expect(linkProtectionSchema.safeParse({ acceptSecs: 1, releaseSecs: NINETY_DAYS }).success).toBe(true);
  });

  it("refuses an extra key and a missing one", () => {
    expect(linkProtectionSchema.safeParse({ ...ok, asset: "XLM" }).success).toBe(false);
    expect(linkProtectionSchema.safeParse({ acceptSecs: 3600 }).success).toBe(false);
  });

  it("fails createLinkSchema when the protection option is malformed", () => {
    const body = { title: "t", amount: "1", protection: { acceptSecs: 0, releaseSecs: 3600 } };
    expect(createLinkSchema.safeParse(body).success).toBe(false);
  });
});

// ── registerWebhookSchema ────────────────────────────────────────────────────

describe("registerWebhookSchema", () => {
  it("accepts absolute http(s) URLs", () => {
    expect(registerWebhookSchema.safeParse({ url: "https://example.com/hooks/pay" }).success).toBe(true);
    expect(registerWebhookSchema.safeParse({ url: "http://localhost:3000/hook" }).success).toBe(true);
  });

  it("rejects anything that is not a URL", () => {
    for (const url of ["example.com", "/hooks/pay", "", "not a url"]) {
      expect(registerWebhookSchema.safeParse({ url }).success).toBe(false);
    }
    expect(registerWebhookSchema.safeParse({}).success).toBe(false);
  });
});

// ── listWebhookDeliveriesQuerySchema ─────────────────────────────────────────

describe("listWebhookDeliveriesQuerySchema", () => {
  it("applies the limit default and leaves cursor undefined", () => {
    const parsed = listWebhookDeliveriesQuerySchema.safeParse({});
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.limit).toBe(20);
      expect(parsed.data.cursor).toBeUndefined();
    }
  });

  it("coerces the query string the URL gives it", () => {
    const parsed = listWebhookDeliveriesQuerySchema.safeParse({ limit: "25" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.limit).toBe(25);
  });

  it("pins the limit to 100 and rejects nonsense", () => {
    expect(listWebhookDeliveriesQuerySchema.safeParse({ limit: "100" }).success).toBe(true);
    expect(listWebhookDeliveriesQuerySchema.safeParse({ limit: 100 }).success).toBe(true);
    for (const limit of ["101", 101, "0", 0, "-1", "20.5", "abc"]) {
      expect(listWebhookDeliveriesQuerySchema.safeParse({ limit }).success).toBe(false);
    }
  });

  it("requires a non-empty cursor when one is given", () => {
    expect(listWebhookDeliveriesQuerySchema.safeParse({ cursor: "abc" }).success).toBe(true);
    expect(listWebhookDeliveriesQuerySchema.safeParse({ cursor: "" }).success).toBe(false);
    expect(listWebhookDeliveriesQuerySchema.safeParse({ cursor: "   " }).success).toBe(false);
  });
});

// ── cashOutSchema ────────────────────────────────────────────────────────────

describe("cashOutSchema", () => {
  it("defaults targetCurrency to NGN and payoutFields to {}", () => {
    const parsed = cashOutSchema.safeParse({});
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.targetCurrency).toBe("NGN");
      expect(parsed.data.payoutFields).toEqual({});
    }
  });

  it("upper-cases targetCurrency after trimming", () => {
    for (const [input, want] of [["ngn", "NGN"], [" ngn ", "NGN"]] as const) {
      const parsed = cashOutSchema.safeParse({ targetCurrency: input });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.targetCurrency).toBe(want);
    }
  });

  it("rejects targetCurrency that is not exactly three characters", () => {
    for (const targetCurrency of ["ng", "ngnn", "", "   "]) {
      expect(cashOutSchema.safeParse({ targetCurrency }).success).toBe(false);
    }
  });

  it("takes string payout fields and rejects other value types", () => {
    const parsed = cashOutSchema.safeParse({ payoutFields: { bank: "GTB", account: "0123456" } });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.payoutFields).toEqual({ bank: "GTB", account: "0123456" });

    expect(cashOutSchema.safeParse({ payoutFields: { bank: 1 } }).success).toBe(false);
  });

  it("keeps withdrawType optional but non-empty when present", () => {
    expect(cashOutSchema.safeParse({ withdrawType: "cash" }).success).toBe(true);
    const parsed = cashOutSchema.safeParse({});
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.withdrawType).toBeUndefined();

    expect(cashOutSchema.safeParse({ withdrawType: "" }).success).toBe(false);
    expect(cashOutSchema.safeParse({ withdrawType: "   " }).success).toBe(false);
  });
});

// ── transferSentSchema ───────────────────────────────────────────────────────

describe("transferSentSchema", () => {
  const hash = "AB".repeat(32);

  it("accepts a 64-character hex hash and lower-cases it", () => {
    const parsed = transferSentSchema.safeParse({ hash });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.hash).toBe(hash.toLowerCase());
  });

  it("trims before validating", () => {
    const parsed = transferSentSchema.safeParse({ hash: `  ${hash}  ` });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.hash).toBe(hash.toLowerCase());
  });

  it("rejects 63 and 65 characters, and non-hex of the right length", () => {
    expect(transferSentSchema.safeParse({ hash: "a".repeat(63) }).success).toBe(false);
    expect(transferSentSchema.safeParse({ hash: "a".repeat(65) }).success).toBe(false);
    expect(transferSentSchema.safeParse({ hash: "g".repeat(64) }).success).toBe(false);
    expect(transferSentSchema.safeParse({ hash: "" }).success).toBe(false);
    expect(transferSentSchema.safeParse({}).success).toBe(false);
  });
});

// ── currencyCodeSchema / cashOutQuoteQuerySchema (issue 4.53) ───────────────

describe("currencyCodeSchema", () => {
  it("normalises lower-case 3-letter codes to upper-case and trims whitespace", () => {
    expect(currencyCodeSchema.parse("ngn")).toBe("NGN");
    expect(currencyCodeSchema.parse("  usd  ")).toBe("USD");
    expect(currencyCodeSchema.parse("EUR")).toBe("EUR");
  });

  it("rejects codes that are not 3 ASCII letters", () => {
    for (const code of ["", "NG", "NGNN", "N N", "123", "$$$"]) {
      expect(currencyCodeSchema.safeParse(code).success).toBe(false);
    }
  });
});

describe("cashOutQuoteQuerySchema", () => {
  it("normalises targetCurrency and accepts an optional withdrawType", () => {
    const res = cashOutQuoteQuerySchema.parse({ targetCurrency: "ngn", withdrawType: "bank_account" });
    expect(res).toEqual({ targetCurrency: "NGN", withdrawType: "bank_account" });
  });

  it("rejects missing or malformed targetCurrency", () => {
    expect(cashOutQuoteQuerySchema.safeParse({}).success).toBe(false);
    expect(cashOutQuoteQuerySchema.safeParse({ targetCurrency: "123" }).success).toBe(false);
  });
});

// ── Protected order and seller record schemas (issue 1.24) ────────────────

const VALID_ORDER_ID = "a".repeat(64);
const VALID_CONTRACT_ID = "C" + "A".repeat(55);
const VALID_SELLER = "G" + "A".repeat(55);
const VALID_BUYER = "G" + "B".repeat(55);

describe("orderIdSchema", () => {
  it("accepts 64 lowercase hex chars", () => {
    expect(orderIdSchema.safeParse(VALID_ORDER_ID).success).toBe(true);
  });

  it("rejects uppercase and wrong lengths", () => {
    expect(orderIdSchema.safeParse("A".repeat(64)).success).toBe(false);
    expect(orderIdSchema.safeParse("a".repeat(63)).success).toBe(false);
    expect(orderIdSchema.safeParse("a".repeat(65)).success).toBe(false);
    expect(orderIdSchema.safeParse("g".repeat(64)).success).toBe(false);
    expect(orderIdSchema.safeParse("").success).toBe(false);
  });
});

describe("accountAddressSchema", () => {
  it("accepts a G-address of 56 chars", () => {
    expect(accountAddressSchema.safeParse(VALID_SELLER).success).toBe(true);
  });

  it("rejects other prefixes and lengths", () => {
    expect(accountAddressSchema.safeParse("C" + "A".repeat(55)).success).toBe(false);
    expect(accountAddressSchema.safeParse("G" + "A".repeat(54)).success).toBe(false);
    expect(accountAddressSchema.safeParse("G" + "A".repeat(56)).success).toBe(false);
    expect(accountAddressSchema.safeParse("").success).toBe(false);
  });
});

describe("contractIdSchema", () => {
  it("accepts a C-address of 56 chars", () => {
    expect(contractIdSchema.safeParse(VALID_CONTRACT_ID).success).toBe(true);
  });

  it("rejects other prefixes and lengths", () => {
    expect(contractIdSchema.safeParse(VALID_SELLER).success).toBe(false);
    expect(contractIdSchema.safeParse("C" + "A".repeat(54)).success).toBe(false);
    expect(contractIdSchema.safeParse("").success).toBe(false);
  });
});

describe("decimalAmountSchema", () => {
  it("accepts decimal strings up to 7 places and rejects the rest", () => {
    for (const amount of ["1", "12.3456789", "0.5", "100"]) {
      expect(decimalAmountSchema.safeParse(amount).success).toBe(true);
    }
    for (const amount of ["1.12345678", "abc", "", "1.", ".5", "-1", 12.34, null]) {
      expect(decimalAmountSchema.safeParse(amount).success).toBe(false);
    }
  });
});

describe("txHashSchema", () => {
  it("accepts 64 lowercase hex chars", () => {
    expect(txHashSchema.safeParse("b".repeat(64)).success).toBe(true);
  });

  it("rejects uppercase, non-hex and wrong lengths", () => {
    expect(txHashSchema.safeParse("B".repeat(64)).success).toBe(false);
    expect(txHashSchema.safeParse("g".repeat(64)).success).toBe(false);
    expect(txHashSchema.safeParse("b".repeat(63)).success).toBe(false);
    expect(txHashSchema.safeParse("").success).toBe(false);
  });
});

const validProtectedOrder = {
  orderId: VALID_ORDER_ID,
  contractId: VALID_CONTRACT_ID,
  linkId: "lnk_123",
  seller: VALID_SELLER,
  buyer: VALID_BUYER,
  asset: { code: "USDC", issuer: "G" + "I".repeat(55) },
  amount: "10",
  remaining: "10",
  refundedTotal: "0",
  releasedAmount: "0",
  reclaimedAmount: "0",
  state: "held",
  paidAt: 1700000000,
  acceptDeadline: 1700003600,
  releaseSecs: null,
  acceptedAt: null,
  releaseAt: null,
  closedAt: null,
  lastEventId: null,
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
};

describe("protectedOrderSchema", () => {
  it("round trips a valid order through JSON", () => {
    const parsed = protectedOrderSchema.parse(JSON.parse(JSON.stringify(validProtectedOrder)));
    expect(parsed).toEqual(validProtectedOrder);
  });

  it("rejects an unknown state, an amount as a number and an extra key", () => {
    expect(protectedOrderSchema.safeParse({ ...validProtectedOrder, state: "unknown" }).success).toBe(false);
    expect(protectedOrderSchema.safeParse({ ...validProtectedOrder, amount: 10 }).success).toBe(false);
    expect(protectedOrderSchema.safeParse({ ...validProtectedOrder, extra: true }).success).toBe(false);
  });

  it("rejects a G-address where a contract id belongs and an uppercase order id", () => {
    expect(protectedOrderSchema.safeParse({ ...validProtectedOrder, contractId: VALID_SELLER }).success).toBe(false);
    expect(protectedOrderSchema.safeParse({ ...validProtectedOrder, orderId: "A".repeat(64) }).success).toBe(false);
  });

  it("accepts a null linkId and a null lastEventId", () => {
    const order = { ...validProtectedOrder, linkId: null, lastEventId: null };
    expect(protectedOrderSchema.safeParse(order).success).toBe(true);
  });
});

const validSellerRecord = {
  seller: VALID_SELLER,
  contractIds: [VALID_CONTRACT_ID],
  paid: {
    count: 5,
    sources: [
      { orderId: VALID_ORDER_ID, eventId: "b".repeat(64), txHash: "c".repeat(64), ledger: 123, closedAt: 1700000000 },
    ],
  },
  accepted: { count: 0, sources: [] },
  released: { count: 0, sources: [] },
  refunded: { count: 0, sources: [] },
  confirmedByBuyer: { count: 0, sources: [] },
  refundedInFull: { count: 0, sources: [] },
  reclaimed: { count: 0, sources: [] },
  open: 5,
  firstAt: 1700000000,
  lastAt: 1700000000,
  complete: true,
  gaps: [],
};

describe("sellerRecordSchema", () => {
  it("round trips a valid record through JSON", () => {
    const parsed = sellerRecordSchema.parse(JSON.parse(JSON.stringify(validSellerRecord)));
    expect(parsed).toEqual(validSellerRecord);
  });

  it("rejects an extra key, a negative count and an invalid seller address", () => {
    expect(sellerRecordSchema.safeParse({ ...validSellerRecord, extra: 1 }).success).toBe(false);
    expect(sellerRecordSchema.safeParse({ ...validSellerRecord, open: -1 }).success).toBe(false);
    expect(sellerRecordSchema.safeParse({ ...validSellerRecord, seller: "not-an-address" }).success).toBe(false);
  });

  it("rejects sources with an invalid orderId or txHash", () => {
    const badSource = {
      ...validSellerRecord,
      paid: {
        count: 1,
        sources: [{ orderId: "short", eventId: "b".repeat(64), txHash: "c".repeat(64), ledger: 1, closedAt: 1700000000 }],
      },
    };
    expect(sellerRecordSchema.safeParse(badSource).success).toBe(false);
  });
});

// Compile-time type equality between the zod inferred types and the domain
// types this schema is meant to mirror (issue 1.24). Adding a field to one
// and not the other must fail typecheck.
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const _protectedOrderTypeCheck: Equals<ProtectedOrderWire, ProtectedOrder> = true;
const _sellerRecordTypeCheck: Equals<SellerRecordWire, SellerRecord> = true;
