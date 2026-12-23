import { describe, expect, it, vi } from "vitest";
import { createDb, bootstrap } from "../src/db/client";
import { DrizzleContractEventCursorRepository } from "../src/repos/index";
import { initialStartLedger } from "../src/services/contract-event-cursor";
import type { Logger } from "@checkout/core";

async function freshRepo() {
  const { db, client } = createDb(":memory:");
  await bootstrap(client);
  return new DrizzleContractEventCursorRepository(db);
}

const from = {
  cursor: "op-rpc-cursor-1",
  lastLedger: 100,
  lastLedgerClosedAt: 1_700_000_000_000,
};

const to = {
  cursor: "op-rpc-cursor-2",
  lastLedger: 200,
  lastLedgerClosedAt: 1_700_000_100_000,
};

describe("DrizzleContractEventCursorRepository", () => {
  it("returns null for an unknown contract and the stored position after set", async () => {
    const repo = await freshRepo();
    expect(await repo.get("C1")).toBeNull();

    await repo.set("C1", from);
    expect(await repo.get("C1")).toEqual(from);
  });

  it("upserts on repeated set", async () => {
    const repo = await freshRepo();
    await repo.set("C1", from);
    await repo.set("C1", to);
    expect(await repo.get("C1")).toEqual(to);
  });

  it("advance moves the cursor when the stored cursor still equals from", async () => {
    const repo = await freshRepo();
    await repo.set("C1", from);
    expect(await repo.advance("C1", from, to)).toBe(true);
    expect(await repo.get("C1")).toEqual(to);
  });

  it("advance with a stale from changes nothing and returns false", async () => {
    const repo = await freshRepo();
    await repo.set("C1", to);

    expect(await repo.advance("C1", from, to)).toBe(false);
    expect(await repo.get("C1")).toEqual(to);
  });

  it("advance is atomic across two instances (only one wins)", async () => {
    const repo = await freshRepo();
    await repo.set("C1", from);

    const [a, b] = await Promise.all([
      repo.advance("C1", from, { ...to, cursor: "op-rpc-cursor-a" }),
      repo.advance("C1", from, { ...to, cursor: "op-rpc-cursor-b" }),
    ]);

    expect([a, b].sort()).toEqual([false, true]);
    const stored = await repo.get("C1");
    expect(stored?.cursor === "op-rpc-cursor-a" || stored?.cursor === "op-rpc-cursor-b").toBe(true);
  });
});

describe("initialStartLedger", () => {
  const health = { oldestLedger: 500 };

  it("starts at oldestLedger when PROTECT_START_LEDGER is unset", () => {
    expect(initialStartLedger(health, undefined)).toBe(500);
  });

  it("starts at the configured ledger when inside retention", () => {
    expect(initialStartLedger(health, 800)).toBe(800);
  });

  it("clamps to oldestLedger and warns when configured before retention", () => {
    const warn = vi.fn();
    const logger: Logger = {
      child: () => logger,
      info: () => undefined,
      warn,
      error: () => undefined,
      debug: () => undefined,
    };

    expect(initialStartLedger(health, 100, logger)).toBe(500);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ configuredStartLedger: 100, oldestLedger: 500 }),
      "protect.cursor.start_before_retention",
    );
  });
});