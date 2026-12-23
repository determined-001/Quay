import { Address, Contract, nativeToScVal, type rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { CursorTooOldError, readProtectEvents } from "../src/event-reader";

const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 1));
const SELLER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
const BUYER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3));

function event(id: string, name: string): rpc.Api.EventResponse {
  const data = { amount: 10_000_000n, buyer: new Address(BUYER), remaining: 0n };
  return {
    id,
    contractId: new Contract(CONTRACT),
    topic: [
      xdr.ScVal.scvSymbol(name),
      new Address(SELLER).toScVal(),
      xdr.ScVal.scvBytes(Buffer.alloc(32, 4)),
    ],
    value: xdr.ScVal.scvMap(
      Object.entries(data).map(
        ([key, val]) =>
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol(key),
            val: val instanceof Address ? val.toScVal() : nativeToScVal(val, { type: "i128" }),
          }),
      ),
    ),
    ledger: 100,
    ledgerClosedAt: "2026-12-23T00:00:00Z",
    txHash: "a".repeat(64),
    inSuccessfulContractCall: true,
  } as unknown as rpc.Api.EventResponse;
}

function fakeRpc(pages: Array<{ events: rpc.Api.EventResponse[]; cursor: string }>) {
  const requests: rpc.Api.GetEventsRequest[] = [];
  return {
    requests,
    getEvents: async (request: rpc.Api.GetEventsRequest) => {
      requests.push(request);
      const page = pages[Math.min(requests.length, pages.length) - 1]!;
      return { ...page, latestLedger: 200, oldestLedger: 10 } as rpc.Api.GetEventsResponse;
    },
  };
}

describe("readProtectEvents (issue 643)", () => {
  it("decodes a page, counts unknown events and returns the cursor for the next one", async () => {
    const fake = fakeRpc([
      { events: [event("1", "released"), event("2", "something_else")], cursor: "c1" },
      { events: [], cursor: "c2" },
    ]);
    const first = await readProtectEvents({ rpc: fake, contractId: CONTRACT, from: { startLedger: 50 } });
    expect(first.events.map((e) => [e.id, e.kind, e.amount, e.contractId])).toEqual([
      ["1", "released", "1", CONTRACT],
    ]);
    expect(first).toMatchObject({ cursor: "c1", skipped: 1, latestLedger: 200, oldestLedger: 10 });

    const second = await readProtectEvents({ rpc: fake, contractId: CONTRACT, from: { cursor: first.cursor } });
    expect(second).toMatchObject({ events: [], cursor: "c2" });
    expect(fake.requests[0]).toMatchObject({ startLedger: 50, limit: 200 });
    expect(fake.requests[1]).toMatchObject({ cursor: "c1" });
    expect(fake.requests[1]).not.toHaveProperty("startLedger");
  });

  it("splits seven sellers into two requests and returns a shared event once", async () => {
    const fake = fakeRpc([
      { events: [event("1", "released")], cursor: "c2" },
      { events: [event("1", "released")], cursor: "c1" },
    ]);
    const page = await readProtectEvents({
      rpc: fake,
      contractId: CONTRACT,
      from: { startLedger: 50 },
      sellers: Array<string>(7).fill(SELLER),
    });
    expect(fake.requests.map((r) => r.filters.length)).toEqual([5, 2]);
    expect(fake.requests[0]!.filters[0]!.topics).toEqual([
      ["*", new Address(SELLER).toScVal().toXDR("base64"), "*"],
    ]);
    expect(page.events).toHaveLength(1);
    expect(page.cursor).toBe("c1");
  });

  it("types a retention error and passes other errors through", async () => {
    const failing = (message: string) => ({
      getEvents: async () => Promise.reject({ code: -32600, message }),
    });
    const read = (message: string) =>
      readProtectEvents({ rpc: failing(message), contractId: CONTRACT, from: { startLedger: 1 } });
    await expect(read("startLedger must be within the ledger range: 10 - 200")).rejects.toBeInstanceOf(
      CursorTooOldError,
    );
    await expect(read("rate limited")).rejects.toMatchObject({ message: "rate limited" });
  });
});
