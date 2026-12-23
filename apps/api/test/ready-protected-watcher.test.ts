import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { buildReadyPayload } from "../src/ready";
import { createTestContainer } from "./setup";

/**
 * Issue 8.39: GET /ready reports the protect watcher's lag when protected
 * payments are on, and that lag never changes readiness `ok`.
 */

type ReadyBody = {
  ok: boolean;
  metrics: {
    accountsWatched: number;
    tickDurationMs: number;
    circuitBreakersOpen: number;
    perAccountLag: Record<string, number>;
    protectWatcherLagSeconds?: number;
    protectWatcherLastLedger?: number | null;
    protectWatcherStartedAt?: string | null;
  };
};

async function readyApp(opts: {
  protectedPaymentsEnabled: boolean;
  lagSeconds?: number;
  lastLedger?: number | null;
  startedAt?: string | null;
  ready?: boolean;
}) {
  const container = await createTestContainer();
  container.ready = async () => opts.ready ?? true;
  container.getProtectWatcherMetrics = () =>
    opts.protectedPaymentsEnabled
      ? {
          lagSeconds: opts.lagSeconds ?? 0,
          lastLedger: opts.lastLedger ?? 12345,
          startedAt: opts.startedAt ?? "2026-12-22T12:00:00.000Z",
        }
      : null;

  const app = new Hono();
  app.get("/ready", async (ctx) => {
    const body = await buildReadyPayload(container, opts.protectedPaymentsEnabled);
    return ctx.json(body, body.ok ? 200 : 503);
  });
  return { app, container };
}

describe("GET /ready protect watcher metrics (issue 8.39)", () => {
  it("includes protect watcher fields under metrics when the flag is on", async () => {
    const { app, container } = await readyApp({
      protectedPaymentsEnabled: true,
      lagSeconds: 12,
      lastLedger: 4242,
      startedAt: "2026-12-22T18:00:00.000Z",
    });

    const res = await app.request("/ready");
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReadyBody;
    expect(body.ok).toBe(true);
    expect(body.metrics.protectWatcherLagSeconds).toBe(12);
    expect(body.metrics.protectWatcherLastLedger).toBe(4242);
    expect(body.metrics.protectWatcherStartedAt).toBe("2026-12-22T18:00:00.000Z");
    // Existing Horizon watcher fields stay in place.
    expect(body.metrics).toHaveProperty("accountsWatched");
    expect(body.metrics).toHaveProperty("tickDurationMs");
    expect(body.metrics).toHaveProperty("circuitBreakersOpen");
    expect(body.metrics).toHaveProperty("perAccountLag");
    container.client.close();
  });

  it("omits protect watcher fields when the flag is off", async () => {
    const { app, container } = await readyApp({ protectedPaymentsEnabled: false });

    const res = await app.request("/ready");
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReadyBody;
    expect(body.ok).toBe(true);
    expect(body.metrics.protectWatcherLagSeconds).toBeUndefined();
    expect(body.metrics.protectWatcherLastLedger).toBeUndefined();
    expect(body.metrics.protectWatcherStartedAt).toBeUndefined();
    container.client.close();
  });

  it("still answers 200 with ok: true when the protect watcher lags above the uptime limit", async () => {
    const { app, container } = await readyApp({
      protectedPaymentsEnabled: true,
      lagSeconds: 10_000,
      lastLedger: 99,
      startedAt: "2026-12-22T10:00:00.000Z",
    });

    const res = await app.request("/ready");
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReadyBody;
    expect(body.ok).toBe(true);
    expect(body.metrics.protectWatcherLagSeconds).toBe(10_000);
    container.client.close();
  });
});
