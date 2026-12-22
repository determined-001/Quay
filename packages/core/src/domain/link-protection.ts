import { assetEquals, type AssetRef } from "./payment-link";
import { toStroops } from "./money";

export interface ProtectionBounds {
  maxAmount: string;
  minAcceptSecs: number;
  maxAcceptSecs: number;
  minReleaseSecs: number;
  maxReleaseSecs: number;
}

export type LinkProtectionValidationReason =
  | "asset_not_supported"
  | "amount_above_cap"
  | "accept_window_out_of_bounds"
  | "release_window_out_of_bounds";

/**
 * Validate a link protection choice against the immutable contract bounds.
 * A protected order is paid once for exactly its amount; it cannot be split or
 * topped up, and path payments into another asset are not supported.
 */
export function validateLinkProtection(
  input: {
    protection: { acceptSecs: number; releaseSecs: number } | null | undefined;
    amount: string;
    asset: AssetRef;
    usdc: AssetRef;
  },
  bounds: ProtectionBounds,
): { ok: true } | { ok: false; reason: LinkProtectionValidationReason } {
  if (input.protection == null) return { ok: true };
  if (!assetEquals(input.asset, input.usdc)) {
    return { ok: false, reason: "asset_not_supported" };
  }
  if (toStroops(input.amount) > toStroops(bounds.maxAmount)) {
    return { ok: false, reason: "amount_above_cap" };
  }
  if (input.protection.acceptSecs < bounds.minAcceptSecs ||
      input.protection.acceptSecs > bounds.maxAcceptSecs) {
    return { ok: false, reason: "accept_window_out_of_bounds" };
  }
  if (input.protection.releaseSecs < bounds.minReleaseSecs ||
      input.protection.releaseSecs > bounds.maxReleaseSecs) {
    return { ok: false, reason: "release_window_out_of_bounds" };
  }
  return { ok: true };
}
