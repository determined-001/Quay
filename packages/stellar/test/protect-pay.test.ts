import {
  Account,
  Address,
  Keypair,
  nativeToScVal,
  Networks,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { prepareProtectedPay, type ProtectPayDeps } from "../src/protect-pay";

const BUYER = Keypair.random().publicKey();
const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 1));
const USDC = StrKey.encodeContract(Buffer.alloc(32, 2));
const input = {
  buyer: BUYER,
  seller: Keypair.random().publicKey(),
  orderId: "07".repeat(32),
  amount: "10",
  acceptSecs: 100,
  releaseSecs: 200,
  maxTime: 2_000_000_000,
  contractId: CONTRACT,
  usdc: USDC,
  networkPassphrase: Networks.TESTNET,
};

function node(
  contract: string,
  name: string,
  args: xdr.ScVal[],
  subs: xdr.SorobanAuthorizedInvocation[] = [],
) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(contract).toScAddress(),
        functionName: name,
        args,
      }),
    ),
    subInvocations: subs,
  });
}

const transfer = (amount: bigint, token = USDC) =>
  node(token, "transfer", [
    new Address(BUYER).toScVal(),
    new Address(CONTRACT).toScVal(),
    nativeToScVal(amount, { type: "i128" }),
  ]);
const entry = (subs: xdr.SorobanAuthorizedInvocation[]) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: node(CONTRACT, "pay", [], subs),
  });

function deps(over: Partial<ProtectPayDeps> = {}, auth = [entry([transfer(100_000_000n)])]) {
  return {
    getAccount: async () => new Account(BUYER, "1"),
    buildPayInvocation: () =>
      Operation.invokeContractFunction({ contract: CONTRACT, function: "pay", args: [] }),
    simulateAndAssemble: async (tx: Transaction) => ({ transaction: tx, auth }),
    ...over,
  } satisfies ProtectPayDeps;
}

describe("prepareProtectedPay", () => {
  it("returns an unsigned call with the deadline as maxTime", async () => {
    const prepared = await prepareProtectedPay(deps(), input);
    expect(prepared).toMatchObject({ fn: "pay", maxTime: input.maxTime, feeStroops: 100 });
    const tx = TransactionBuilder.fromXDR(prepared.xdr, Networks.TESTNET) as Transaction;
    expect(tx.operations).toHaveLength(1);
    expect(tx.memo.type).toBe("none");
    expect(tx.timeBounds).toEqual({ minTime: "0", maxTime: String(input.maxTime) });
    expect(prepared.hash).toBe(tx.hash().toString("hex"));
  });

  it.each([
    ["no auth", []],
    ["a larger transfer", [entry([transfer(100_000_001n)])]],
    ["another token", [entry([transfer(100_000_000n, CONTRACT)])]],
    ["a second sub-call", [entry([transfer(100_000_000n), transfer(1n)])]],
  ])("refuses %s", async (_, auth) => {
    await expect(prepareProtectedPay(deps({}, auth), input)).rejects.toMatchObject({
      reason: "unexpected_auth",
    });
  });

  it("passes on the contract's error code", async () => {
    const failing = deps({ simulateAndAssemble: async () => ({ contractError: 6 }) });
    await expect(prepareProtectedPay(failing, input)).rejects.toMatchObject({
      reason: "contract_error",
      contractCode: 6,
    });
  });

  it("refuses a fee above the cap", async () => {
    await expect(prepareProtectedPay(deps({ maxFeeStroops: 50 }), input)).rejects.toMatchObject({
      reason: "fee_too_high",
    });
  });
});
