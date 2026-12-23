import { describe, expect, it, vi } from "vitest";
import { createContractOrderReader } from "../src/read-order";

const call = vi.hoisted(() => ({ next: null as unknown }));
vi.mock("../src/generated/client", () => ({
  Client: class {
    get_order = async () => call.next;
  },
}));

const read = createContractOrderReader({
  contractId: "C",
  networkPassphrase: "Test",
  rpcUrl: "https://rpc.example",
});
const ok = (order: object) => ({ simulation: {}, result: { isErr: () => false, unwrap: () => order } });
const err = (message: string) => ({
  simulation: {},
  result: { isErr: () => true, unwrapErr: () => ({ message }) },
});

describe("createContractOrderReader", () => {
  it("turns the contract's order into decimal strings and named states", async () => {
    call.next = ok({
      state: 1,
      buyer: "GB",
      seller: "GS",
      amount: 100_000_000n,
      remaining: 80_000_000n,
      accept_deadline: 100n,
      release_at: 200n,
    });
    expect(await read("ab")).toEqual({
      orderId: "ab",
      state: "accepted",
      buyer: "GB",
      seller: "GS",
      amount: "10",
      remaining: "8",
      acceptDeadline: 100,
      releaseAt: 200,
    });
    call.next = ok({
      state: 0,
      buyer: "GB",
      seller: "GS",
      amount: 1n,
      remaining: 1n,
      accept_deadline: 1n,
      release_at: null,
    });
    expect(await read("ab")).toMatchObject({ state: "held", releaseAt: null });
  });

  it("separates a missing order, an archived entry and any other failure", async () => {
    call.next = err("OrderNotFound");
    expect(await read("ab")).toBeNull();
    call.next = { simulation: { restorePreamble: {} } };
    expect(await read("ab")).toBe("archived");
    call.next = err("Paused");
    await expect(read("ab")).rejects.toThrow("Paused");
  });
});
