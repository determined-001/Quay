import { describe, expect, it } from "vitest";
import * as core from "../src/index";

// What @checkout/core must keep exporting, so a refactor of index.ts cannot
// silently drop a name the API (apps/api) or the web app (apps/web) imports.

/** Runtime names the apps import from @checkout/core. */
const APP_RUNTIME_EXPORTS = [
  "AnchorAuthRequiredError",
  "CannotReceiveError",
  "ISO3166_ALPHA3_CODES",
  "InvalidCursorError",
  "LINK_STATUSES",
  "NOOP_LOGGER",
  "OffRampDisabledError",
  "OffRampJobNotFoundError",
  "ProfileFieldRejectedError",
  "SEP9_NATURAL_PERSON_FIELDS",
  "SEP9_ORGANIZATION_FIELDS",
  "SEP9_SENSITIVE_FIELD_NAMES",
  "XLM",
  "assertRefundTransition",
  "assetEquals",
  "buildSep7PayUri",
  "createInvoiceSchema",
  "fromStroops",
  "invoiceTotal",
  "isPositiveAmount",
  "linkRefundSummary",
  "listWebhookDeliveriesQuerySchema",
  "matchPayment",
  "registerWebhookSchema",
  "sep9Field",
  "toStroops",
  "txMaxTime",
  "updateInvoiceSchema",
  "validateLinkProtection",
  "validateSep9Value",
] as const;

/**
 * Type-only names the apps import. A namespace import has no runtime value for
 * a type, so these are checked by `pnpm typecheck` (tsconfig includes test/):
 * a name dropped from index.ts fails to compile here.
 */
export type AppTypeExports = [
  core.AnchorCustomer,
  core.AssetRef,
  core.CannotReceiveReason,
  core.InvoiceLineItem,
  core.InvoiceStatus,
  core.KycConsent,
  core.KycConsentRepository,
  core.KycPort,
  core.KycRecord,
  core.LinkRefundSummary,
  core.LinkStatus,
  core.Logger,
  core.MemoType,
  core.NormalizedPayment,
  core.OffRampInitiation,
  core.OffRampJob,
  core.OffRampPort,
  core.PaymentLink,
  core.ProfileField,
  core.RailPort,
  core.Refund,
  core.RefundMemoType,
  core.RefundRepository,
  core.Seller,
  core.SellerRepository,
  core.Sep9Field,
  core.TokenRevocationRepository,
  core.WithdrawTransfer,
];

/**
 * The protected-payment names the API and web will need. Their modules come
 * from #649–#658 and #661, which index.ts exports once each under a
 * `// Protected payments` comment. Move a name into APP_RUNTIME_EXPORTS when
 * its module lands.
 */
const PROTECTED_PAYMENT_EXPORTS = [
  "PROTECTED_ORDER_STATES",
  "applyProtectEvent",
  "reduceProtectEvents",
  "protectedOrderId",
  "buildSellerRecord",
  "sellerRecordLines",
  "deadlineView",
  "InMemoryProtectedPayments",
] as const;

describe("@checkout/core public exports", () => {
  it.each(APP_RUNTIME_EXPORTS)("exports %s", (name) => {
    expect(core).toHaveProperty(name);
    expect((core as Record<string, unknown>)[name]).toBeDefined();
  });

  it("exports nothing whose name starts with _ (a test-only or internal helper)", () => {
    expect(Object.keys(core).filter((name) => name.startsWith("_"))).toEqual([]);
  });

  for (const name of PROTECTED_PAYMENT_EXPORTS) {
    it.todo(`exports ${name} (lands with its protected-payment module)`);
  }
});
