export type QueryEventsScanStatus =
  | "HAS_MORE"
  | "WAITING_FOR_LEDGERS"
  | "OLDEST_REACHED"
  | "COMPLETE";

export interface QueryEventsFilter {
  type: "contract";
  contractId: string;
}

export interface QueryEventsParams {
  minLedger?: number;
  maxLedger?: number;
  order?: "asc" | "desc";
  filters?: QueryEventsFilter[];
  cursor?: string;
  limit?: number;
}

export interface QueryEventsPage<Event = unknown> {
  events: Event[];
  scanStatus: QueryEventsScanStatus;
  cursor?: string;
  scannedLedger: number;
  oldestLedger: number;
  latestLedger: number;
}

export interface QueryEventsClient<Event = unknown> {
  queryEvents(params: QueryEventsParams): Promise<QueryEventsPage<Event>>;
}

interface JsonRpcEnvelope {
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

let nextRequestId = 1;

export class QueryEventsRpcError extends Error {
  readonly code?: number;
  readonly data?: unknown;

  constructor(message: string, code?: number, data?: unknown) {
    super(message);
    this.name = "QueryEventsRpcError";
    this.code = code;
    this.data = data;
  }
}

/**
 * Raw JSON-RPC client for the archive-node-beta `queryEvents` method, which
 * is not exposed by @stellar/stellar-sdk 16.2.0.
 */
export function createRpcQueryEventsClient<Event = unknown>(
  archiveUrl: string,
  fetcher: typeof fetch = fetch,
): QueryEventsClient<Event> {
  return {
    async queryEvents(
      params: QueryEventsParams,
    ): Promise<QueryEventsPage<Event>> {
      const response = await fetcher(archiveUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: nextRequestId++,
          method: "queryEvents",
          params,
        }),
      });
      if (!response.ok) {
        throw new QueryEventsRpcError(
          `queryEvents HTTP ${response.status}: ${response.statusText}`,
        );
      }

      const envelope = (await response.json()) as JsonRpcEnvelope;
      if (envelope.error) {
        throw new QueryEventsRpcError(
          envelope.error.message ?? "queryEvents RPC request failed",
          envelope.error.code,
          envelope.error.data,
        );
      }
      if (!isRecord(envelope.result)) {
        throw new QueryEventsRpcError("queryEvents returned no result object");
      }

      const result = envelope.result;
      if (!Array.isArray(result.events)) {
        throw new QueryEventsRpcError("queryEvents returned an invalid events page");
      }
      if (!isScanStatus(result.scanStatus)) {
        throw new QueryEventsRpcError(
          `queryEvents returned an unknown scanStatus: ${String(result.scanStatus)}`,
        );
      }
      if (
        !isLedger(result.scannedLedger) ||
        !isLedger(result.oldestLedger) ||
        !isLedger(result.latestLedger)
      ) {
        throw new QueryEventsRpcError("queryEvents returned invalid ledger metadata");
      }
      if (result.cursor !== undefined && typeof result.cursor !== "string") {
        throw new QueryEventsRpcError("queryEvents returned an invalid cursor");
      }

      return {
        events: result.events as Event[],
        scanStatus: result.scanStatus,
        ...(typeof result.cursor === "string" ? { cursor: result.cursor } : {}),
        scannedLedger: result.scannedLedger,
        oldestLedger: result.oldestLedger,
        latestLedger: result.latestLedger,
      };
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isLedger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isScanStatus(value: unknown): value is QueryEventsScanStatus {
  return (
    value === "HAS_MORE" ||
    value === "WAITING_FOR_LEDGERS" ||
    value === "OLDEST_REACHED" ||
    value === "COMPLETE"
  );
}
