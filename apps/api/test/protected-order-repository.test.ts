import { describe, expect, it } from "vitest";
import { applyProtectEvent, type ProtectEvent, type ProtectedOrder } from "@checkout/core";
import { bootstrap, createDb } from "../src/db/client";
import { DrizzleProtectedOrderRepository } from "../src/repos/index";

const USDC = { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" };
const ORDER = "ab".repeat(32);
const SELLER = "GSELLER";

async function freshRepo() {
  const { db, client } = createDb(":memory:");
  await bootstrap(client);
  return new DrizzleProtectedOrderRepository(db);
}

const base = {
  contractId: "CPROTECT",
  ledger: 10,
  closedAt: 1_700_000_000_000,
  txHash: "f".repeat(64),
  orderId: ORDER,
  seller: SELLER,
  buyer: "GBUYER",
};

const paid: ProtectEvent = {
  ...base,
  id: "0001",
  kind: "paid",
  amount: "10",
  remaining: "10",
  acceptDeadline: 1_700_000_600,
};
const accepted: ProtectEvent = {
  ...base,
  id: "0002",
  kind: "accepted",
  amount: "0",
  remaining: "10",
  releaseAt: 1_700_000_900,
};

function next(order: ProtectedOrder | null, event: ProtectEvent): ProtectedOrder {
  const result = applyProtectEvent(order, event, USDC);
  if (result.kind !== "applied") throw new Error(JSON.stringify(result));
  return result.order;
}

async function seeded() {
  const repo = await freshRepo();
  const held = next(null, paid);
  await repo.applyEvent(paid, held);
  const after = next(held, accepted);
  await repo.applyEvent(accepted, after);
  return { repo, held, after };
}

describe("DrizzleProtectedOrderRepository (issue 4.71)", () => {
  it("round-trips every field, with the order id as 64 lowercase hex characters", async () => {
    const { repo, after } = await seeded();
    const stored = await repo.findByOrderId(ORDER);
    expect(stored).toEqual(after);
    expect(stored?.orderId).toMatch(/^[0-9a-f]{64}$/);
    expect(await repo.listOpen()).toEqual([after]);
    expect(await repo.listBySeller(SELLER, { states: ["accepted"] })).toEqual([after]);
    expect(await repo.listBySeller(SELLER, { states: ["held"] })).toEqual([]);
  });

  it("records an event once however often it is applied", async () => {
    const { repo, after } = await seeded();
    expect(await repo.applyEvent(accepted, after)).toEqual({ inserted: false });
    expect(await repo.findByOrderId(ORDER)).toEqual(after);
  });

  it("does not move an order back when an older event arrives late", async () => {
    const { repo, held, after } = await seeded();
    await repo.applyEvent(paid, held);
    expect(await repo.findByOrderId(ORDER)).toEqual(after);
  });

  it("counts and lists only orders matched to a link, and keeps the link across events", async () => {
    const repo = await freshRepo();
    const held = next(null, paid);
    await repo.applyEvent(paid, held);
    expect(await repo.countMatchedBySeller(SELLER, "CPROTECT")).toBe(0);
    expect(await repo.listMatchedEvents(SELLER, "paid")).toEqual([]);

    await repo.setLink(ORDER, "lnk_1", false);
    await repo.applyEvent(accepted, next(held, accepted));

    expect(await repo.countMatchedBySeller(SELLER, "CPROTECT")).toBe(1);
    expect(await repo.countMatchedBySeller(SELLER, "OTHER")).toBe(0);
    expect((await repo.listByLink("lnk_1")).map((o) => o.linkId)).toEqual(["lnk_1"]);
    expect(await repo.listMatchedEvents(SELLER, "paid")).toEqual([paid]);
    expect(await repo.listMatchedEvents(SELLER, "accepted", { before: "0002" })).toEqual([]);
    expect(await repo.listByLinks([])).toEqual([]);
  });
});
