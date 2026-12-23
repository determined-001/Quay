import { fromStroops, MAX_STROOPS, toStroops } from "@checkout/core";
import { nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";

// Conversion between Stellar decimal amounts and the i128 that `quay-protect`
// and the Stellar Asset Contract take. Classic assets wrapped by the SAC have 7
// decimals, so one contract unit is one stroop.
//
// No `Number` anywhere on this path: a double holds integers exactly only up to
// 2^53, well below the int64 range of a Stellar balance, so a value that passed
// through one could be silently rounded.

/** Decimal amount ("12.5") to contract units. Throws if invalid or above MAX_STROOPS. */
export function toContractAmount(decimal: string): bigint {
  const units = toStroops(decimal);
  if (units > MAX_STROOPS) {
    throw new Error(`Amount exceeds the Stellar maximum: "${decimal}"`);
  }
  return units;
}

/**
 * Contract units to a decimal amount. A classic balance cannot exceed int64, so
 * a value outside [0, MAX_STROOPS] is a decoding bug and throws.
 */
export function fromContractAmount(value: bigint): string {
  if (value < 0n || value > MAX_STROOPS) {
    throw new Error(`Contract amount out of range: ${value}`);
  }
  return fromStroops(value);
}

/** Decimal amount to an `i128` ScVal. */
export function toI128ScVal(decimal: string): xdr.ScVal {
  return nativeToScVal(toContractAmount(decimal), { type: "i128" });
}

/** `i128` ScVal to a decimal amount. Any other ScVal type throws. */
export function fromI128ScVal(value: xdr.ScVal): string {
  if (value.switch() !== xdr.ScValType.scvI128()) {
    throw new Error(`Expected an i128 ScVal, got ${value.switch().name}`);
  }
  return fromContractAmount(scValToNative(value) as bigint);
}
