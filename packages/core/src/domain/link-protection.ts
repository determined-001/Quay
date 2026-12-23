import { toStroops } from "./money";
import { assetEquals, type AssetRef } from "./payment-link";

/**
 * Pay-through-protection on a payment link (1.18).
 *
 * A protected payment is held by the quay-protect contract. The seller has
 * `acceptSecs` from the payment to accept it (`acceptDeadlineOf` in
 * protected-deadlines.ts). After the seller accepts, the money releases to
 * the seller `releaseSecs` later (`releaseAtOf`), unless the buyer confirms
 * earlier.
 *
 * Rules that follow from the contract, which a protected link inherits:
 * - An order is paid once, for exactly the link's `amount`: no split payments
 *   and no top-ups.
 * - It is paid in the deployment's USDC only, never in another asset through a
 *   path payment.
 * - Each prepare makes a new order id (1.17). If two buyers pay the same link,
 *   the second order stays held until the seller refunds it or its buyer
 *   reclaims it after the accept deadline (1.27 flags it).
 */
export interface LinkProtection {
  /** Seconds the seller has, from the payment, to accept. */
  acceptSecs: number;
  /** Seconds from acceptance until the money releases to the seller. */
  releaseSecs: number;
}

/**
 * The bounds quay-protect was constructed with (9.4). They are immutable on
 * chain, and 4.87 fills this from the contract's `config()`: never hard-code
 * them. `maxAmount` is a decimal string in the asset's units, like every
 * amount in core (mainnet's cap is "50").
 */
export interface ProtectionBounds {
  maxAmount: string;
  minAcceptSecs: number;
  maxAcceptSecs: number;
  minReleaseSecs: number;
  maxReleaseSecs: number;
}

export type LinkProtectionRejection =
  | "asset_not_supported"
  | "amount_above_cap"
  | "accept_window_out_of_bounds"
  | "release_window_out_of_bounds";

export type LinkProtectionResult =
  { ok: true } | { ok: false; reason: LinkProtectionRejection };

export interface LinkProtectionCandidate {
  protection: LinkProtection;
  /** The link's amount, a decimal string. */
  amount: string;
  /** The link's asset. */
  asset: AssetRef;
  /** The deployment's USDC, the only asset quay-protect holds. */
  usdc: AssetRef;
}

/**
 * Whether quay-protect would accept a payment for this link, so the API (4.74,
 * 4.87) and the create-link form (5.56) refuse what the contract would refuse
 * before a buyer pays. The first failing rule is reported, in the order the
 * reasons are listed. Bounds are inclusive at both ends, as in the contract.
 */
export function validateLinkProtection(
  { protection, amount, asset, usdc }: LinkProtectionCandidate,
  bounds: ProtectionBounds,
): LinkProtectionResult {
  if (!assetEquals(asset, usdc))
    return { ok: false, reason: "asset_not_supported" };
  if (toStroops(amount) > toStroops(bounds.maxAmount)) {
    return { ok: false, reason: "amount_above_cap" };
  }
  const { acceptSecs, releaseSecs } = protection;
  if (acceptSecs < bounds.minAcceptSecs || acceptSecs > bounds.maxAcceptSecs) {
    return { ok: false, reason: "accept_window_out_of_bounds" };
  }
  if (
    releaseSecs < bounds.minReleaseSecs ||
    releaseSecs > bounds.maxReleaseSecs
  ) {
    return { ok: false, reason: "release_window_out_of_bounds" };
  }
  return { ok: true };
}
