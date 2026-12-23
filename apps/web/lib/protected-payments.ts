import type { LinkWithRequest } from "./api";

export interface SellerRecord {
  paid: number;
  refunded: number;
  reclaimed: number;
}

/**
 * Runtime check so server routes and tests see env changes immediately.
 * Literal NEXT_PUBLIC_ access preserves Next.js build-time inlining.
 */
export function protectedPaymentsEnabled(): boolean {
  return (
    process.env.NEXT_PUBLIC_PROTECTED_PAYMENTS_ENABLED === "true" ||
    process.env.PROTECTED_PAYMENTS_ENABLED === "true"
  );
}

function isValidRecord(value: unknown): value is SellerRecord {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.paid === "number" &&
    Number.isFinite(rec.paid) &&
    typeof rec.refunded === "number" &&
    Number.isFinite(rec.refunded) &&
    typeof rec.reclaimed === "number" &&
    Number.isFinite(rec.reclaimed)
  );
}

/** Returns the seller's on-chain counts only when the link carries protection data. */
export function getProtectedSellerRecord(data: LinkWithRequest): SellerRecord | null {
  if (data.protection?.enabled === false) return null;
  const record = data.protection?.sellerRecord ?? data.sellerRecord;
  if (!isValidRecord(record)) return null;
  return {
    paid: record.paid,
    refunded: record.refunded,
    reclaimed: record.reclaimed,
  };
}

/** Shortens a Stellar address to `GABC…WXYZ` for public preview cards. */
export function shortenAddress(address: string): string {
  if (address.length <= 10) return address;
  return `${address.slice(0, 4)}\u2026${address.slice(-4)}`;
}
