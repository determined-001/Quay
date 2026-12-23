import { describe, expect, it, vi } from "vitest";
import {
  ProtectWatcher,
  type ProtectWatcherDeps,
  startProtectWatcher,
  type WatcherEvent,
} from "../src/worker/protect-watcher";

type Order = { linkId: string | null; applied: string[] };
const paid: WatcherEvent = { id: "1", kind: "paid", orderId: "o1", seller: "S", amount: "10" };

function setup(events: WatcherEvent[], over: Partial<ProtectWatcherDeps<WatcherEvent, Order>> = {}) {
  const orders = new Map<string, Order>();
  const links = new Map<string, string>();
  const applied: string[] = [];
  const deps: ProtectWatcherDeps<WatcherEvent, Order> = {
    loadCursor: async () => "0",
    fetchPage: async () => ({ events, cursor: "next" }),
    advanceCursor: vi.fn(async () => {}),
    loadOrder: async (id) => orders.get(id) ?? null,
    apply: (order, event) =>
      order?.applied.includes(event.id)
        ? { kind: "ignored" }
        : {
            kind: "applied",
            order: { linkId: order?.linkId ?? null, applied: [...(order?.applied ?? []), event.id] },
          },
    applyEvent: async (order, event) => {
      orders.set(event.orderId, order);
      applied.push(event.id);
    },
    findPreparedPay: async () => ({ linkId: "L" }),
    findLink: async () => ({ id: "L", destination: "S", amount: "10.0", assetCode: "USDC" }),
    hasPaidOrder: async (linkId, except) =>
      [...links].some(([order, link]) => link === linkId && order !== except),
    setLink: vi.fn(async (orderId, linkId, duplicate) => {
      if (duplicate) return;
      links.set(orderId, linkId);
      orders.get(orderId)!.linkId = linkId;
    }),
    applyToLink: vi.fn(async () => {}),
    logger: { warn: vi.fn() },
    ...over,
  };
  return { deps, applied, watcher: new ProtectWatcher(deps) };
}

describe("ProtectWatcher", () => {
  it("applies each event once across a repeated page", async () => {
    const release: WatcherEvent = { ...paid, id: "2", kind: "released" };
    const { watcher, applied, deps } = setup([paid, release]);
    await watcher.runOnce();
    await watcher.runOnce();
    expect(applied).toEqual(["1", "2"]);
    expect(deps.setLink).toHaveBeenCalledTimes(1);
    expect(deps.advanceCursor).toHaveBeenCalledWith("next");
  });

  it.each([
    ["never prepared", { findPreparedPay: async () => null }],
    [
      "wrong amount",
      { findLink: async () => ({ id: "L", destination: "S", amount: "11", assetCode: "USDC" }) },
    ],
    [
      "wrong seller",
      { findLink: async () => ({ id: "L", destination: "X", amount: "10", assetCode: "USDC" }) },
    ],
  ])("stores but does not link: %s", async (_, over) => {
    const { watcher, applied, deps } = setup([paid], over);
    await watcher.runOnce();
    expect(applied).toEqual(["1"]);
    expect(deps.setLink).not.toHaveBeenCalled();
    expect(deps.applyToLink).not.toHaveBeenCalled();
  });

  it("marks a second order duplicate and leaves the link alone", async () => {
    const { watcher, deps } = setup([paid, { ...paid, id: "2", orderId: "o2" }]);
    await watcher.runOnce();
    expect(deps.setLink).toHaveBeenLastCalledWith("o2", "L", true);
    expect(deps.applyToLink).toHaveBeenCalledTimes(1);
  });

  it("does not advance past a rejected event", async () => {
    const { watcher, deps } = setup([paid], {
      apply: () => ({ kind: "rejected", reason: "amount_mismatch" }),
    });
    await watcher.runOnce();
    expect(deps.advanceCursor).not.toHaveBeenCalled();
  });

  it("replays safely after a failed advance", async () => {
    const advanceCursor = vi.fn().mockRejectedValueOnce(new Error("db")).mockResolvedValue(undefined);
    const { watcher, applied } = setup([paid], { advanceCursor });
    await expect(watcher.runOnce()).rejects.toThrow("db");
    await watcher.runOnce();
    expect(applied).toEqual(["1"]);
  });

  it("starts no timer when disabled", () => {
    const spy = vi.spyOn(globalThis, "setInterval");
    startProtectWatcher({ runOnce: async () => {} }, 6000, {
      enabled: false,
      logger: { error: () => {} },
    });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
