import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { bootstrap, createDb } from "../src/db/client";
import { DrizzleProtectedOrderRepository } from "../src/repos/index";
import { metricsRoutes } from "../src/routes/metrics";
import type { Container } from "../src/services/container";

const container = (protect: Awaited<ReturnType<NonNullable<Container["protectGauges"]>>>) =>
  ({
    metricsToken: "t",
    links: {
      activeDestinations: async () => [],
      listByStatus: async () => [],
      countPendingByExternalStatus: async () => [],
    },
    service: { webhookQueueDepth: async () => 0 },
    anchorDomain: null,
    circuitBreakerState: () => 0,
    watcherLagSeconds: () => 0,
    protectGauges: async () => protect,
  }) as unknown as Container;

const scrape = async (c: Container) =>
  (await new Hono().route("/metrics", metricsRoutes(c)).request("/metrics?token=t")).text();

describe("protected payment metrics", () => {
  it("publishes the gauges by state, and nothing when protection is off", async () => {
    expect(await scrape(container(null))).not.toMatch(/^protected_orders\{/m);
    const body = await scrape(
      container({
        byState: { held: 2, accepted: 1, refunded: 0, reclaimed: 0, released: 3 },
        heldPastDeadline: 1,
        lagSeconds: 7,
        ledgerGap: 4,
      }),
    );
    expect(body).toContain('protected_orders{state="held"} 2');
    expect(body).toContain("protected_orders_held_past_deadline 1");
    expect(body).toContain("protect_event_lag_seconds 7");
    expect(body).toContain("protect_rpc_latest_ledger_gap 4");
  });

  it("counts an empty database as zero in every state", async () => {
    const { db, client } = createDb("file::memory:");
    await bootstrap(client);
    const orders = new DrizzleProtectedOrderRepository(db);
    expect(await orders.countByState()).toEqual({ held: 0, accepted: 0, refunded: 0, reclaimed: 0, released: 0 });
    expect(await orders.countHeldPastDeadline(2_000_000_000)).toBe(0);
  });
});
