import type { Container } from "./services/container";

/**
 * Body of GET /ready. `ok` gates on the database ONLY. Horizon watcher
 * metrics and, when protected payments are on, the protect watcher's lag
 * are reported for diagnostics and deliberately never change `ok`.
 */
export async function buildReadyPayload(
  container: Pick<
    Container,
    "ready" | "getWatcherCircuitBreakerStatus" | "getWatcherMetrics" | "getProtectWatcherMetrics"
  >,
  protectedPaymentsEnabled: boolean,
): Promise<{
  ok: boolean;
  circuitBreakers: ReturnType<Container["getWatcherCircuitBreakerStatus"]>;
  metrics: {
    accountsWatched: number;
    tickDurationMs: number;
    circuitBreakersOpen: number;
    perAccountLag: Record<string, number>;
    protectWatcherLagSeconds?: number;
    protectWatcherLastLedger?: number | null;
    protectWatcherStartedAt?: string | null;
  };
}> {
  const ok = await container.ready();
  const circuitBreakers = container.getWatcherCircuitBreakerStatus();
  const watcher = container.getWatcherMetrics();

  const metrics: {
    accountsWatched: number;
    tickDurationMs: number;
    circuitBreakersOpen: number;
    perAccountLag: Record<string, number>;
    protectWatcherLagSeconds?: number;
    protectWatcherLastLedger?: number | null;
    protectWatcherStartedAt?: string | null;
  } = {
    accountsWatched: watcher.accountsWatched,
    tickDurationMs: watcher.tickDurationMs,
    circuitBreakersOpen: watcher.circuitBreakersOpen,
    perAccountLag: Object.fromEntries(watcher.perAccountLag),
  };

  // Issue 8.39: report the protect watcher's state when the flag is on.
  // Like the Horizon fields above, these never change `ok` — a lagging
  // watcher must not depool an instance that can still serve checkout.
  if (protectedPaymentsEnabled) {
    const protect = container.getProtectWatcherMetrics?.() ?? {
      lagSeconds: 0,
      lastLedger: null,
      startedAt: null,
    };
    metrics.protectWatcherLagSeconds = protect.lagSeconds;
    metrics.protectWatcherLastLedger = protect.lastLedger;
    metrics.protectWatcherStartedAt = protect.startedAt;
  }

  return { ok, circuitBreakers, metrics };
}
