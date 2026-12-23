/**
 * What the browser checks before it asks a wallet to sign a `quay-protect`
 * contract call (issue 5.57 / #702). Reused by reclaim (#707), accept (#708),
 * refund (#709), and release (#710).
 *
 * The server builds and simulates the unsigned transaction; this decodes the
 * XDR and compares every field with what the user was shown so the wallet is
 * only ever asked to sign the exact call on screen.
 */

import { NETWORK_PASSPHRASE } from "./wallet";

export interface ExpectedPayArgs {
  buyer: string;
  seller: string;
  /** 64 lowercase hex chars (32 bytes). */
  orderId: string;
  /** Amount in 7-decimal stroops (integer bigint or decimal string). */
  amountStroops: bigint | string;
  acceptSecs: number | bigint;
  releaseSecs: number | bigint;
}

export interface ExpectedContractCall {
  /** The connected wallet address (must equal transaction source). */
  source: string;
  /** Deployed `quay-protect` contract ID (C-address). */
  contractId: string;
  /** Expected contract function name (`pay`, `accept`, `refund`, `reclaim`, `confirm`, `release`). */
  functionName: string;
  /** Required when `functionName === "pay"`. */
  payArgs?: ExpectedPayArgs;
  /** Required for every other function: the order the user is acting on. */
  orderId?: string;
  /** Required for `refund`, in stroops. */
  amountStroops?: bigint | string;
  /** Optional override for tests. Defaults to `NETWORK_PASSPHRASE`. */
  networkPassphrase?: string;
}

/** 10 XLM: far above any real `quay-protect` call, so a padded fee is never signed. */
export const MAX_FEE_STROOPS = 100_000_000n;

const ORDER_ONLY = new Set(["accept", "confirm", "reclaim", "release"]);

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Returns `null` when the prepared XDR matches `expected`, or a short string
 * naming the first field that differs.
 */
export async function checkPreparedContractCall(
  prepared: { xdr: string; networkPassphrase: string },
  expected: ExpectedContractCall,
): Promise<string | null> {
  const passphrase = expected.networkPassphrase ?? NETWORK_PASSPHRASE;
  if (prepared.networkPassphrase !== passphrase) return "network";

  const { StrKey, Transaction, TransactionBuilder, scValToNative } = await import(
    "@stellar/stellar-sdk"
  );

  try {
    const tx = TransactionBuilder.fromXDR(prepared.xdr, passphrase);
    if (!(tx instanceof Transaction)) return "transaction type";
    if (tx.source !== expected.source) return "source account";
    if (BigInt(tx.fee) > MAX_FEE_STROOPS) return "fee";

    const [op, ...rest] = tx.operations;
    if (!op || rest.length > 0 || op.type !== "invokeHostFunction") return "operations";
    if (op.source !== undefined) return "source account";

    const fn = op.func;
    if (fn.switch().name !== "hostFunctionTypeInvokeContract") return "function";

    const invoke = fn.invokeContract();
    const contractIdBytes = invoke.contractAddress().contractId();
    const contractAddr = StrKey.encodeContract(
      contractIdBytes as unknown as Parameters<typeof StrKey.encodeContract>[0],
    );
    if (contractAddr !== expected.contractId) return "contract";

    const fnName = invoke.functionName().toString();
    if (fnName !== expected.functionName) return "function";

    const args = invoke.args();
    const sameOrder = (value: unknown, orderId: string) => {
      const native: unknown = value;
      const hex = native instanceof Uint8Array ? bytesToHex(native) : String(native);
      return hex.toLowerCase() === orderId.toLowerCase();
    };

    // Every argument is compared; a call this file cannot fully check is refused.
    if (expected.functionName !== "pay") {
      const isRefund = expected.functionName === "refund";
      if (!isRefund && !ORDER_ONLY.has(expected.functionName)) return "function";
      if (args.length !== (isRefund ? 2 : 1)) return "arguments";
      if (!expected.orderId || !sameOrder(scValToNative(args[0]!), expected.orderId)) return "orderId";
      if (isRefund) {
        if (expected.amountStroops === undefined) return "amount";
        if (BigInt(scValToNative(args[1]!)) !== BigInt(expected.amountStroops)) return "amount";
      }
      return null;
    }

    if (!expected.payArgs || args.length !== 6) return "arguments";
    const pay = expected.payArgs;
    if (scValToNative(args[0]!) !== pay.buyer) return "buyer";
    if (scValToNative(args[1]!) !== pay.seller) return "seller";
    if (!sameOrder(scValToNative(args[2]!), pay.orderId)) return "orderId";
    if (BigInt(scValToNative(args[3]!)) !== BigInt(pay.amountStroops)) return "amount";
    if (BigInt(scValToNative(args[4]!)) !== BigInt(pay.acceptSecs)) return "acceptSecs";
    if (BigInt(scValToNative(args[5]!)) !== BigInt(pay.releaseSecs)) return "releaseSecs";

    return null;
  } catch {
    return "transaction";
  }
}
