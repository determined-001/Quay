import { Contract, Keypair, nativeToScVal, type rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { decodeProtectEvent, PROTECT_EVENT_KINDS } from "../src/protect-events";

const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 1));
const SELLER = Keypair.random().publicKey();
const BUYER = Keypair.random().publicKey();
const ORDER = Buffer.alloc(32, 7);

const address = (a: string) => nativeToScVal(a, { type: "address" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" });
const map = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.entries(fields)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([key, val]) =>
          new xdr.ScMapEntry({ key: nativeToScVal(key, { type: "symbol" }), val }),
      ),
  );

function fields(kind: string): Record<string, xdr.ScVal> {
  const amount = kind === "accepted" ? 0n : 125_000_000n;
  const remaining = kind === "paid" ? amount : kind === "accepted" || kind === "refunded" ? 5n : 0n;
  return {
    buyer: address(BUYER),
    amount: i128(amount),
    remaining: i128(remaining),
    ...(kind === "paid" ? { accept_deadline: u64(1_800_000_000n) } : {}),
    ...(kind === "accepted" ? { release_at: u64(1_800_100_000n) } : {}),
  };
}

function event(kind: string, over: Partial<rpc.Api.EventResponse> = {}): rpc.Api.EventResponse {
  return {
    id: "0001-1",
    type: "contract",
    ledger: 42,
    ledgerClosedAt: "2026-12-01T00:00:00Z",
    txHash: "ab".repeat(32),
    transactionIndex: 0,
    operationIndex: 0,
    inSuccessfulContractCall: true,
    contractId: new Contract(CONTRACT),
    topic: [nativeToScVal(kind, { type: "symbol" }), address(SELLER), xdr.ScVal.scvBytes(ORDER)],
    value: map(fields(kind)),
    ...over,
  };
}

const decode = (e: rpc.Api.EventResponse) => decodeProtectEvent(e, { contractIds: [CONTRACT] });

describe("decodeProtectEvent", () => {
  it.each(PROTECT_EVENT_KINDS)("decodes %s", (kind) => {
    expect(decode(event(kind))).toMatchObject({
      kind,
      seller: SELLER,
      buyer: BUYER,
      orderId: "07".repeat(32),
      closedAt: Date.UTC(2026, 11, 1),
    });
  });

  it("converts amounts and times", () => {
    expect(decode(event("paid"))).toMatchObject({
      amount: "12.5",
      remaining: "12.5",
      acceptDeadline: 1_800_000_000,
    });
    expect(decode(event("accepted"))).toMatchObject({ releaseAt: 1_800_100_000 });
  });

  const topics = event("paid").topic;
  const { remaining: _, ...withoutRemaining } = fields("paid");
  it.each([
    ["orderId", event("paid", { topic: [topics[0]!, topics[1]!, xdr.ScVal.scvBytes(Buffer.alloc(31))] })],
    ["seller", event("paid", { topic: [topics[0]!, topics[0]!, topics[2]!] })],
    ["remaining", event("paid", { value: map(withoutRemaining) })],
    ["amount", event("paid", { value: map({ ...fields("paid"), amount: u64(1n) }) })],
    ["extra", event("paid", { value: map({ ...fields("paid"), extra: u64(1n) }) })],
    ["amount", event("accepted", { value: map({ ...fields("accepted"), amount: i128(1n) }) })],
    ["remaining", event("released", { value: map({ ...fields("released"), remaining: i128(1n) }) })],
    ["ledgerClosedAt", event("paid", { ledgerClosedAt: "soon" })],
    ["contractId", event("paid", { contractId: new Contract(StrKey.encodeContract(Buffer.alloc(32, 2))) })],
  ])("throws naming %s", (field, bad) => {
    expect(() => decode(bad)).toThrow(expect.objectContaining({ field }));
  });

  it("skips unknown names and events from failed calls", () => {
    expect(decode(event("disputed"))).toBeNull();
    expect(decode(event("paid", { inSuccessfulContractCall: false }))).toBeNull();
  });
});
