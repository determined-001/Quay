import { NOOP_LOGGER, type Logger } from "@checkout/core";

export interface RpcHealth {
  oldestLedger: number;
  ledgerRetentionWindow?: number;
}

/**
 * First ledger the contract-event watcher should read from.
 *
 * RPC getEvents only retains a bounded window of history (getHealth reports
 * the oldest ledger still available), so starting before `oldestLedger` would
 * fail every page. Clamp to oldestLedger and warn — the events in between
 * are gone from this RPC and the caller must recover (issue 2.21).
 */
export function initialStartLedger(
  health: RpcHealth,
  configured?: number,
  logger: Logger = NOOP_LOGGER,
): number {
  const oldest = health.oldestLedger;
  if (!configured || configured <= 0) return oldest;
  if (configured < oldest) {
    logger.warn(
      { configuredStartLedger: configured, oldestLedger: oldest },
      "protect.cursor.start_before_retention",
    );
    return oldest;
  }
  return Math.max(configured, oldest);
}