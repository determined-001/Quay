import { toStroops } from "@checkout/core";
import {
  type Account,
  Address,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

// Builds the buyer's `pay` call as an unsigned transaction (2.22). Nothing here holds a key.

export interface ProtectPayInput {
  buyer: string;
  seller: string;
  /** 64 hex chars. */
  orderId: string;
  amount: string;
  acceptSecs: number;
  releaseSecs: number;
  maxTime: number;
  contractId: string;
  /** The USDC Stellar Asset Contract. */
  usdc: string;
  networkPassphrase: string;
}

export interface SimulatedPay {
  /** The assembled transaction: footprint, resource fee and auth attached. */
  transaction: Transaction;
  auth: xdr.SorobanAuthorizationEntry[];
}

/** Injected so this package does not import `@checkout/soroban`. */
export interface ProtectPayDeps {
  getAccount(address: string): Promise<Account>;
  /** One `invokeHostFunction` operation for `contract.pay(...)` (9.20). */
  buildPayInvocation(args: {
    contractId: string;
    buyer: string;
    seller: string;
    orderId: string;
    amount: bigint;
    acceptSecs: number;
    releaseSecs: number;
  }): xdr.Operation;
  /** Resolves with a contract error code when the contract itself refuses (9.20). */
  simulateAndAssemble(
    tx: Transaction,
  ): Promise<SimulatedPay | { contractError: number } | { error: string }>;
  maxFeeStroops?: number;
}

export interface PreparedContractCall {
  fn: "pay";
  orderId: string;
  xdr: string;
  hash: string;
  maxTime: number;
  feeStroops: number;
}

export class ProtectedPaymentError extends Error {
  constructor(
    readonly reason: "contract_error" | "simulation_failed" | "unexpected_auth" | "fee_too_high",
    /** The contract's code, e.g. 6 `OrderExists`: prepare again with a new order id. */
    readonly contractCode?: number,
    detail?: string,
  ) {
    super(`Protected pay refused: ${reason}${detail ? ` (${detail})` : ""}`);
    this.name = "ProtectedPaymentError";
  }
}

const DEFAULT_MAX_FEE_STROOPS = 10_000_000;

export async function prepareProtectedPay(
  deps: ProtectPayDeps,
  input: ProtectPayInput,
): Promise<PreparedContractCall> {
  const amount = toStroops(input.amount);
  const account = await deps.getAccount(input.buyer);
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: input.networkPassphrase,
    timebounds: { minTime: 0, maxTime: input.maxTime },
  })
    .addOperation(deps.buildPayInvocation({ ...input, amount }))
    .build();

  const simulated = await deps.simulateAndAssemble(tx);
  if ("contractError" in simulated) {
    throw new ProtectedPaymentError("contract_error", simulated.contractError);
  }
  if ("error" in simulated) {
    throw new ProtectedPaymentError("simulation_failed", undefined, simulated.error);
  }
  assertExpectedAuth(simulated.auth, input, amount);

  const assembled = simulated.transaction;
  const feeStroops = Number(assembled.fee);
  const maxFee = deps.maxFeeStroops ?? DEFAULT_MAX_FEE_STROOPS;
  if (feeStroops > maxFee) {
    throw new ProtectedPaymentError("fee_too_high", undefined, `${feeStroops} > ${maxFee}`);
  }
  return {
    fn: "pay",
    orderId: input.orderId,
    xdr: assembled.toXDR(),
    hash: assembled.hash().toString("hex"),
    maxTime: input.maxTime,
    feeStroops,
  };
}

/**
 * The buyer signs only the envelope, so every auth entry must use source-account credentials, the
 * root call must be `contract.pay`, and its only sub-call the USDC transfer of exactly `amount`
 * from the buyer to the contract.
 */
function assertExpectedAuth(
  auth: xdr.SorobanAuthorizationEntry[],
  input: ProtectPayInput,
  amount: bigint,
): void {
  const refuse = (detail: string): never => {
    throw new ProtectedPaymentError("unexpected_auth", undefined, detail);
  };
  const call = (node: xdr.SorobanAuthorizedInvocation) => {
    const fn = node.function();
    if (
      fn.switch() !==
      xdr.SorobanAuthorizedFunctionType.sorobanAuthorizedFunctionTypeContractFn()
    ) {
      return refuse("not a contract call");
    }
    const args = fn.contractFn();
    return {
      contract: Address.fromScAddress(args.contractAddress()).toString(),
      name: args.functionName().toString(),
      args: args.args(),
    };
  };

  if (auth.length === 0) refuse("no auth entry");
  for (const entry of auth) {
    if (
      entry.credentials().switch() !==
      xdr.SorobanCredentialsType.sorobanCredentialsSourceAccount()
    ) {
      refuse("credentials are not the source account");
    }
    const root = entry.rootInvocation();
    const pay = call(root);
    if (pay.contract !== input.contractId || pay.name !== "pay") refuse("root is not pay");

    const subs = root.subInvocations();
    if (subs.length !== 1) refuse(`${subs.length} sub-calls`);
    const sub = subs[0]!;
    if (sub.subInvocations().length !== 0) refuse("nested sub-call");
    const transfer = call(sub);
    const expected = [input.buyer, input.contractId, amount];
    const actual = transfer.args.map((value) => scValToNative(value));
    if (
      transfer.contract !== input.usdc ||
      transfer.name !== "transfer" ||
      actual.length !== expected.length ||
      actual.some((value, i) => value !== expected[i])
    ) {
      refuse("sub-call is not the expected USDC transfer");
    }
  }
}
