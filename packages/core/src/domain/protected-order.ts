// Protected orders: a buyer's USDC held by the `quay-protect` Soroban contract
// until the seller accepts and delivers, the seller refunds it, or the buyer
// reclaims it after the accept deadline.
//
// `quay-protect` is the source of truth; Quay's database mirrors it from
// contract events. The contract decides what state an order is in, and this
// model follows.
//
// There are no protected-order states in `LINK_STATUSES` (status.ts), for the
// same reasons refunds are kept separate (see refund.ts:9-24):
//
//  - The link's machine describes a buyer paying and a seller cashing out.
//    Putting escrow lifecycle states there would mix contract settlement with
//    the link/off-ramp path and overwrite whether a link had been cashed out.
//  - A protected order can take partial refunds while `held` or `accepted`
//    and has its own terminal outcomes (`refunded`, `reclaimed`, `released`)
//    that do not fit into a single link status field.
//
// There is deliberately NO dispute state: v1 has no arbiter or admin key that
// can resolve disputes or redirect held funds.

import { isValidAmount, toStroops } from "./money";
import type { AssetRef } from "./payment-link";

export const PROTECTED_ORDER_STATES = [
  "held", // USDC is locked in the contract; waiting for the seller to accept before acceptDeadline
  "accepted", // seller accepted before acceptDeadline; USDC awaits buyer confirm or releaseAt
  "refunded", // seller refunded the full amount back to the buyer; contract balance for the order is 0
  "reclaimed", // acceptDeadline passed with no accept and the remaining funds returned to the buyer
  "released", // remaining funds were released to the seller by buyer confirm or after releaseAt
] as const;

export type ProtectedOrderState = (typeof PROTECTED_ORDER_STATES)[number];

const PROTECTED_ORDER_TRANSITIONS: Record<ProtectedOrderState, readonly ProtectedOrderState[]> = {
  held: ["held", "accepted", "refunded", "reclaimed"], // held -> held is a partial refund
  accepted: ["accepted", "refunded", "released"], // accepted -> accepted is a partial refund
  refunded: [],
  reclaimed: [],
  released: [],
};

export function canTransitionProtected(from: ProtectedOrderState, to: ProtectedOrderState): boolean {
  return PROTECTED_ORDER_TRANSITIONS[from].includes(to);
}

export function assertProtectedTransition(from: ProtectedOrderState, to: ProtectedOrderState): void {
  if (!canTransitionProtected(from, to)) {
    throw new Error(`Illegal protected order transition: ${from} -> ${to}`);
  }
}

export function isProtectedTerminal(state: ProtectedOrderState): boolean {
  return PROTECTED_ORDER_TRANSITIONS[state].length === 0;
}

export interface ProtectedOrder {
  /** 64 lowercase hex chars derived from the link reference and a random nonce. */
  orderId: string;
  /** C-address of the deployed `quay-protect` contract holding this order. */
  contractId: string;
  /** Associated payment link ID, if this order was prepared for a Quay link. */
  linkId: string | null;
  /** Seller Stellar address stored in the contract. */
  seller: string;
  /** Buyer Stellar address that paid; the only destination a refund or reclaim can go to. */
  buyer: string;
  /** Asset held in protection (USDC SAC). */
  asset: AssetRef;
  /** Original amount moved into protection (canonical decimal string). */
  amount: string;
  /** Amount still held by the contract for this order (decimal string). */
  remaining: string;
  /** Cumulative amount refunded to the buyer so far (decimal string). */
  refundedTotal: string;
  /** Amount released to the seller (decimal string). */
  releasedAmount: string;
  /** Amount reclaimed by or on behalf of the buyer (decimal string). */
  reclaimedAmount: string;
  state: ProtectedOrderState;
  /**
   * Ledger timestamps below (`paidAt`, `acceptDeadline`, `acceptedAt`,
   * `releaseAt`, `closedAt`) are whole unix SECONDS — the same clock the
   * Soroban contract reads (`env.ledger().timestamp()`). Every other timestamp
   * in `@checkout/core` is epoch milliseconds.
   */
  paidAt: number;
  acceptDeadline: number;
  /**
   * Release window in seconds from the prepared pay call. The `paid` contract
   * event does not carry it, so it may be null for orders discovered only from
   * on-chain events. The `accepted` event carries `releaseAt`.
   */
  releaseSecs: number | null;
  acceptedAt: number | null;
  releaseAt: number | null;
  closedAt: number | null;
  /** Last contract event ID applied to this record, used to ignore replays. */
  lastEventId: string | null;
  /** Record creation timestamp (epoch ms). */
  createdAt: number;
  /** Record last-update timestamp (epoch ms). */
  updatedAt: number;
}

/**
 * Checks a `ProtectedOrder` for invariant violations. Returns an empty array
 * when the order is internally consistent. Money comparisons are done in
 * integer stroops, never floats.
 */
export function protectedOrderViolations(order: ProtectedOrder): string[] {
  const violations: string[] = [];

  const amountFields = [
    ["amount", order.amount],
    ["remaining", order.remaining],
    ["refundedTotal", order.refundedTotal],
    ["releasedAmount", order.releasedAmount],
    ["reclaimedAmount", order.reclaimedAmount],
  ] as const;

  let amountsValid = true;
  for (const [name, value] of amountFields) {
    if (!isValidAmount(value)) {
      violations.push(`Invalid Stellar amount for ${name}: "${value}"`);
      amountsValid = false;
    }
  }

  if (amountsValid) {
    const amount = toStroops(order.amount);
    const remaining = toStroops(order.remaining);
    const refundedTotal = toStroops(order.refundedTotal);
    const releasedAmount = toStroops(order.releasedAmount);
    const reclaimedAmount = toStroops(order.reclaimedAmount);

    if (amount !== remaining + refundedTotal + releasedAmount + reclaimedAmount) {
      violations.push("amount must equal remaining + refundedTotal + releasedAmount + reclaimedAmount");
    }

    const terminal = isProtectedTerminal(order.state);
    if (terminal && remaining !== 0n) {
      violations.push(`remaining must be 0 when state is terminal (${order.state})`);
    }
    if (!terminal && remaining === 0n) {
      violations.push(`remaining must be greater than 0 when state is non-terminal (${order.state})`);
    }

    if (order.state === "refunded" && refundedTotal !== amount) {
      violations.push("refunded state requires refundedTotal to equal amount");
    }
    if (order.state === "released") {
      if (releasedAmount <= 0n) {
        violations.push("released state requires releasedAmount > 0");
      }
      if (reclaimedAmount !== 0n) {
        violations.push("released state requires reclaimedAmount to be 0");
      }
    }
    if (order.state === "reclaimed") {
      if (order.acceptedAt !== null) {
        violations.push("reclaimed state requires acceptedAt to be null");
      }
      if (releasedAmount !== 0n) {
        violations.push("reclaimed state requires releasedAmount to be 0");
      }
    }
  }

  if (order.state === "accepted" || order.state === "released") {
    if (order.acceptedAt === null) {
      violations.push(`${order.state} state requires acceptedAt to be set`);
    }
    if (order.releaseAt === null) {
      violations.push(`${order.state} state requires releaseAt to be set`);
    }
    if (order.acceptedAt !== null && order.releaseAt !== null && order.releaseSecs !== null) {
      if (order.releaseAt !== order.acceptedAt + order.releaseSecs) {
        violations.push("releaseAt must equal acceptedAt + releaseSecs when releaseSecs is known");
      }
    }
  }

  return violations;
}
