import { Address, nativeToScVal, rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import { verifySellerRecord } from "../scripts/verify-seller-record";
import { provenanceOf, recoveredProvenance, verifyProvenance } from "../src/event-provenance";

const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 1));
const ORDER = "07".repeat(32);
const source = {
  orderId: ORDER,
  eventId: "1-1",
  txHash: "ab".repeat(32),
  ledger: 42,
  closedAt: 2_000_000,
};

function contractEvent(order = ORDER) {
  return {
    contractId: () => StrKey.decodeContract(CONTRACT),
    body: () => ({
      v0: () => ({
        topics: () => [
          nativeToScVal("paid", { type: "symbol" }),
          new Address(CONTRACT).toScVal(),
          xdr.ScVal.scvBytes(Buffer.from(order, "hex")),
        ],
      }),
    }),
  };
}

const server = (response: object) =>
  ({ getTransaction: vi.fn().mockResolvedValue(response) }) as unknown as rpc.Server;
const success = (order = ORDER) =>
  server({ status: "SUCCESS", ledger: 42, events: { contractEventsXdr: [[contractEvent(order)]] } });
const verify = (s: rpc.Server) => verifyProvenance(s, source, { contractId: CONTRACT });

describe("event provenance", () => {
  it("copies hash, ledger and close time from the event", () => {
    expect(provenanceOf({ ...source, id: "1-1" })).toEqual(source);
  });

  it("never invents a hash for a recovered order", () => {
    expect(recoveredProvenance(ORDER)).toEqual({
      orderId: ORDER,
      eventId: null,
      txHash: null,
      reason: "recovered_after_gap",
    });
  });

  it("verifies a matching transaction and rejects another order", async () => {
    expect(await verify(success())).toBe("verified");
    expect(await verify(success("08".repeat(32)))).toBe("mismatch");
  });

  it("treats a missing transaction as fine only outside retention", async () => {
    expect(await verify(server({ status: "NOT_FOUND", oldestLedgerCloseTime: 3000 }))).toBe(
      "outside_retention",
    );
    expect(await verify(server({ status: "NOT_FOUND", oldestLedgerCloseTime: 1000 }))).toBe(
      "mismatch",
    );
  });

  it("makes the script exit 1 on a mismatch", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ paid: { count: 1, sources: [source] }, accepted: { count: 1, sources: [source] } })));
    const code = await verifySellerRecord({
      apiBase: "http://api",
      seller: CONTRACT,
      contractId: CONTRACT,
      server: success("08".repeat(32)),
      fetcher,
      log: () => {},
    });
    expect(code).toBe(1);
  });
});
