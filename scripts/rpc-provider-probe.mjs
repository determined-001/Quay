#!/usr/bin/env node
/**
 * Measure what a Soroban RPC endpoint actually offers: health, event retention, latency and whether
 * getEvents answers for one contract. Used for docs/decisions/0002-mainnet-soroban-rpc.md.
 *
 *   node scripts/rpc-provider-probe.mjs --contract C... <url> [url...]
 *
 * A provider that wants its key in a header: RPC_PROBE_HEADER="x-token: <key>". It is sent to every
 * URL given, so probe that provider on its own. Keys are never printed.
 */

const LEDGER_SECONDS = 5.5;
const EVENT_SPAN = 1000;
const TIMEOUT_MS = 20_000;

/** One JSON-RPC call. Returns the result and how long it took, or throws with a short reason. */
export async function rpc(url, method, params, { fetchImpl = fetch, headers = {} } = {}) {
  const started = performance.now();
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const ms = Math.round(performance.now() - started);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`${body.error.code}: ${body.error.message}`);
  return { result: body.result, ms };
}

/** The host and nothing else: a key may sit in the path or the query. */
export function label(url) {
  return new URL(url).host;
}

export async function probe(url, contractId, options = {}) {
  const row = { endpoint: label(url), latencyMs: [], errors: [] };
  const call = async (method, params) => {
    try {
      const { result, ms } = await rpc(url, method, params, options);
      row.latencyMs.push(ms);
      return result;
    } catch (error) {
      row.errors.push(`${method}: ${error.message}`);
      return undefined;
    }
  };

  const health = await call("getHealth");
  if (health) {
    row.status = health.status;
    row.retentionLedgers = health.ledgerRetentionWindow;
    row.retentionDays = Number(
      ((health.latestLedger - health.oldestLedger) * LEDGER_SECONDS) / 86_400,
    ).toFixed(1);
  }
  const network = await call("getNetwork");
  if (network) row.passphrase = network.passphrase;
  const latest = await call("getLatestLedger");
  if (latest) {
    row.latestLedger = latest.sequence;
    const events = await call("getEvents", {
      startLedger: latest.sequence - EVENT_SPAN,
      filters: [{ type: "contract", contractIds: [contractId] }],
      pagination: { limit: 100 },
    });
    if (events) row.events = events.events.length;
  }
  return row;
}

export function table(rows) {
  const median = (list) => {
    if (!list.length) return "-";
    const sorted = [...list].sort((a, b) => a - b);
    return `${sorted[Math.floor(sorted.length / 2)]}`;
  };
  const head = [
    "| Endpoint | Status | Retention (ledgers) | History held (days) | Median latency (ms) | getEvents (first page) | Errors |",
    "|---|---|---|---|---|---|---|",
  ];
  return head
    .concat(
      rows.map(
        (r) =>
          `| ${r.endpoint} | ${r.status ?? "-"} | ${r.retentionLedgers ?? "-"} | ${r.retentionDays ?? "-"} | ${median(r.latencyMs)} | ${r.events ?? "-"} | ${r.errors.join("; ").replaceAll("|", "/") || "none"} |`,
      ),
    )
    .join("\n");
}

export function parseArgs(argv) {
  const urls = [];
  let contract;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--contract") contract = argv[++i];
    else urls.push(argv[i]);
  }
  if (!contract || !urls.length) {
    throw new Error("usage: rpc-provider-probe.mjs --contract C... <url> [url...]");
  }
  return { contract, urls };
}

export function parseHeader(value) {
  if (!value) return {};
  const at = value.indexOf(":");
  if (at < 1) throw new Error('RPC_PROBE_HEADER must look like "name: value"');
  return { [value.slice(0, at).trim()]: value.slice(at + 1).trim() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { contract, urls } = parseArgs(process.argv.slice(2));
  const headers = parseHeader(process.env.RPC_PROBE_HEADER);
  const rows = [];
  // One at a time, so the latency of one is not the load of another.
  for (const url of urls) rows.push(await probe(url, contract, { headers }));
  console.log(table(rows));
}
