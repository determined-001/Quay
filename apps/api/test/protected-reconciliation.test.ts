import { describe, expect, it } from "vitest";
import { type OrderSnapshot, reconcileProtected } from "../src/services/protected-reconciliation";

const base: OrderSnapshot = {
  orderId: "a",
  state: "held",
  buyer: "GB",
  seller: "GS",
  amount: "10",
  remaining: "10",
  acceptDeadline: 100,
  releaseAt: null,
};
const run = (chain: Awaited<ReturnType<Parameters<typeof reconcileProtected>[1]>>) =>
  reconcileProtected([base], async () => chain);

describe("reconcileProtected", () => {
  it.each([
    ["matched", base, 0],
    ["state_drift", { ...base, state: "accepted" }, 1],
    ["amount_drift", { ...base, remaining: "5" }, 1],
    ["party_drift", { ...base, buyer: "GX", state: "accepted" }, 1],
    ["missing_on_chain", null, 1],
    ["archived", "archived" as const, 0],
  ])("reports %s", async (status, chain, drift) => {
    const report = await run(chain);
    expect(report.rows[0]?.status).toBe(status);
    expect(report.drift).toBe(drift);
  });

  it("reports an RPC failure as unverified and does not mutate the input", async () => {
    const stored = [{ ...base }];
    const report = await reconcileProtected(stored, async () => {
      throw new Error("rpc down");
    });
    expect(report.rows[0]?.status).toBe("unverified");
    expect(stored).toEqual([base]);
  });
});
