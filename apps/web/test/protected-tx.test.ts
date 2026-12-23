import { describe, expect, it } from "vitest";
import {
  Account,
  Address,
  Contract,
  Keypair,
  Memo,
  Operation,
  TransactionBuilder,
  nativeToScVal,
} from "@stellar/stellar-sdk";
import { checkPreparedContractCall } from "../lib/protected-tx";
import { NETWORK_PASSPHRASE } from "../lib/wallet";

const BUYER = Keypair.random().publicKey();
const SELLER = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const CONTRACT = new Contract(
  "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
).contractId();
const OTHER_CONTRACT = new Contract(
  "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
).contractId();
const ORDER_ID_HEX = "ab".repeat(32);

function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
}

function buildPayXdr(opts: {
  source?: string;
  contractId?: string;
  fn?: string;
  buyer?: string;
  seller?: string;
  orderIdHex?: string;
  amountStroops?: bigint;
  acceptSecs?: bigint;
  releaseSecs?: bigint;
  extraOp?: boolean;
} = {}): string {
  const source = opts.source ?? BUYER;
  const contractId = opts.contractId ?? CONTRACT;
  const fn = opts.fn ?? "pay";
  const contract = new Contract(contractId);

  const builder = new TransactionBuilder(new Account(source, "1"), {
    fee: "1000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      contract.call(
        fn,
        new Address(opts.buyer ?? BUYER).toScVal(),
        new Address(opts.seller ?? SELLER).toScVal(),
        nativeToScVal(hexToBytes(opts.orderIdHex ?? ORDER_ID_HEX), { type: "bytes" }),
        nativeToScVal(opts.amountStroops ?? 500_000_000n, { type: "i128" }),
        nativeToScVal(opts.acceptSecs ?? 3_600n, { type: "u64" }),
        nativeToScVal(opts.releaseSecs ?? 86_400n, { type: "u64" }),
      ),
    )
    .setTimeout(60);

  if (opts.extraOp) {
    builder.addOperation(Operation.setOptions({}));
  }
  builder.addMemo(Memo.none());
  return builder.build().toXDR();
}

const EXPECTED = {
  source: BUYER,
  contractId: CONTRACT,
  functionName: "pay",
  payArgs: {
    buyer: BUYER,
    seller: SELLER,
    orderId: ORDER_ID_HEX,
    amountStroops: 500_000_000n,
    acceptSecs: 3_600n,
    releaseSecs: 86_400n,
  },
};

describe("checkPreparedContractCall", () => {
  it("returns null for a matching prepared pay call", async () => {
    const res = await checkPreparedContractCall(
      { xdr: buildPayXdr(), networkPassphrase: NETWORK_PASSPHRASE },
      EXPECTED,
    );
    expect(res).toBeNull();
  });

  it("rejects wrong network passphrase", async () => {
    const res = await checkPreparedContractCall(
      { xdr: buildPayXdr(), networkPassphrase: "wrong passphrase" },
      EXPECTED,
    );
    expect(res).toBe("network");
  });

  it("rejects wrong contract, function, source, amount, seller, and extra operation", async () => {
    expect(
      await checkPreparedContractCall(
        { xdr: buildPayXdr({ contractId: OTHER_CONTRACT }), networkPassphrase: NETWORK_PASSPHRASE },
        EXPECTED,
      ),
    ).toBe("contract");

    expect(
      await checkPreparedContractCall(
        { xdr: buildPayXdr({ fn: "accept" }), networkPassphrase: NETWORK_PASSPHRASE },
        EXPECTED,
      ),
    ).toBe("function");

    expect(
      await checkPreparedContractCall(
        { xdr: buildPayXdr({ source: OTHER }), networkPassphrase: NETWORK_PASSPHRASE },
        EXPECTED,
      ),
    ).toBe("source account");

    expect(
      await checkPreparedContractCall(
        { xdr: buildPayXdr({ amountStroops: 500_000_001n }), networkPassphrase: NETWORK_PASSPHRASE },
        EXPECTED,
      ),
    ).toBe("amount");

    expect(
      await checkPreparedContractCall(
        { xdr: buildPayXdr({ seller: OTHER }), networkPassphrase: NETWORK_PASSPHRASE },
        EXPECTED,
      ),
    ).toBe("seller");

    expect(
      await checkPreparedContractCall(
        { xdr: buildPayXdr({ extraOp: true }), networkPassphrase: NETWORK_PASSPHRASE },
        EXPECTED,
      ),
    ).toBe("operations");
  });

  it("checks the order id and refund amount of the other calls", async () => {
    const xdr = (fn: string, ...args: ReturnType<typeof nativeToScVal>[]) => ({
      networkPassphrase: NETWORK_PASSPHRASE,
      xdr: new TransactionBuilder(new Account(BUYER, "1"), { fee: "1000", networkPassphrase: NETWORK_PASSPHRASE })
        .addOperation(new Contract(CONTRACT).call(fn, ...args))
        .setTimeout(60)
        .build()
        .toXDR(),
    });
    const id = nativeToScVal(hexToBytes(ORDER_ID_HEX), { type: "bytes" });
    const base = { source: BUYER, contractId: CONTRACT };
    const reclaim = { ...base, functionName: "reclaim" };
    expect(await checkPreparedContractCall(xdr("reclaim", id), { ...reclaim, orderId: ORDER_ID_HEX })).toBeNull();
    expect(await checkPreparedContractCall(xdr("reclaim", id), { ...reclaim, orderId: "cd".repeat(32) })).toBe("orderId");
    expect(await checkPreparedContractCall(xdr("reclaim", id), reclaim)).toBe("orderId");

    const refund = { ...base, functionName: "refund", orderId: ORDER_ID_HEX, amountStroops: 5n };
    const five = nativeToScVal(5n, { type: "i128" });
    const six = nativeToScVal(6n, { type: "i128" });
    expect(await checkPreparedContractCall(xdr("refund", id, five), refund)).toBeNull();
    expect(await checkPreparedContractCall(xdr("refund", id, six), refund)).toBe("amount");
  });

  it("refuses a pay call with nothing to compare it to", async () => {
    const prepared = { xdr: buildPayXdr(), networkPassphrase: NETWORK_PASSPHRASE };
    expect(await checkPreparedContractCall(prepared, { ...EXPECTED, payArgs: undefined })).toBe("arguments");
  });
});
