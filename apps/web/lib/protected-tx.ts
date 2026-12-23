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
  /** Required argument checks when `functionName === "pay"`. */
  payArgs?: ExpectedPayArgs;
  /** Optional override for tests. Defaults to `NETWORK_PASSPHRASE`. */
  networkPassphrase?: string;
}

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

    if (expected.functionName === "pay" && expected.payArgs) {
      const args = invoke.args();
      if (args.length !== 6) return "arguments";

      const buyer = scValToNative(args[0]!);
      if (buyer !== expected.payArgs.buyer) return "buyer";

      const seller = scValToNative(args[1]!);
      if (seller !== expected.payArgs.seller) return "seller";

      const rawOrderId = scValToNative(args[2]!);
      const orderIdHex = rawOrderId instanceof Uint8Array ? bytesToHex(rawOrderId) : String(rawOrderId);
      if (orderIdHex.toLowerCase() !== expected.payArgs.orderId.toLowerCase()) return "orderId";

      const amount = BigInt(scValToNative(args[3]!));
      if (amount !== BigInt(expected.payArgs.amountStroops)) return "amount";

      const acceptSecs = BigInt(scValToNative(args[4]!));
      if (acceptSecs !== BigInt(expected.payArgs.acceptSecs)) return "acceptSecs";

      const releaseSecs = BigInt(scValToNative(args[5]!));
      if (releaseSecs !== BigInt(expected.payArgs.releaseSecs)) return "releaseSecs";
    }

    return null;
  } catch {
    return "transaction";
  }
}
