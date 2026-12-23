import { rpc } from "@stellar/stellar-sdk";
import { withRetry } from "./horizon-retry";

export interface SorobanRpc {
  getHealth(...args: any[]): Promise<any>;
  getNetwork(...args: any[]): Promise<any>;
  getLatestLedger(...args: any[]): Promise<any>;
  getLedgers(...args: any[]): Promise<any>;
  getEvents(...args: any[]): Promise<any>;
  simulateTransaction(...args: any[]): Promise<any>;
  getAccount(...args: any[]): Promise<any>;
  getAccountEntry(...args: any[]): Promise<any>;
  getTrustline(...args: any[]): Promise<any>;
  getLedgerEntries(...args: any[]): Promise<any>;
  getTransaction(...args: any[]): Promise<any>;
  sendTransaction(...args: any[]): Promise<any>;
}

export interface SorobanRpcStatus {
  degraded: boolean;
  consecutiveFailures: number;
}

export interface CreateSorobanRpcOptions {
  url: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
  retry?: import("./horizon-retry").RetryOptions;
}

const TERMINAL_JSON_RPC_CODES = new Set([-32600, -32601, -32602]);

export function isRpcRetryable(err: unknown): boolean {
  const code = (err as { code?: number } | undefined)?.code;
  if (code !== undefined && TERMINAL_JSON_RPC_CODES.has(code)) return false;
  const nestedCode = (err as { response?: { data?: { error?: { code?: number } } } } | undefined)?.response?.data?.error?.code;
  if (nestedCode !== undefined && TERMINAL_JSON_RPC_CODES.has(nestedCode)) return false;

  const status = (err as { response?: { status?: number } } | undefined)?.response?.status;
  if (status === undefined) return true;
  if (status === 429) return true;
  return status >= 500;
}

export function resolveSorobanRpcUrl(network: string, override?: string): string {
  if (override) return override;
  if (network === "testnet") return "https://soroban-testnet.stellar.org";
  throw new Error("SOROBAN_RPC_URL is required on the public network");
}

const METHODS: (keyof SorobanRpc)[] = [
  "getHealth",
  "getNetwork",
  "getLatestLedger",
  "getLedgers",
  "getEvents",
  "simulateTransaction",
  "getAccount",
  "getAccountEntry",
  "getTrustline",
  "getLedgerEntries",
  "getTransaction",
  "sendTransaction",
];

export function createSorobanRpc(opts: CreateSorobanRpcOptions): SorobanRpc & { getStatus(): SorobanRpcStatus } {
  const url = opts.url;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const allowHttp = url.startsWith("http://localhost") || url.startsWith("http://127.0.0.1");
  const server = new rpc.Server(url, { timeout: timeoutMs, headers: opts.headers, allowHttp });

  let consecutiveFailures = 0;
  const degradedThreshold = 3;

  const wrap = (method: keyof SorobanRpc) => {
    return async (...args: any[]) => {
      try {
        const result = await withRetry(
          () => (server as any)[method](...args),
          opts.retry ?? {},
          isRpcRetryable,
        );
        consecutiveFailures = 0;
        return result;
      } catch (err) {
        consecutiveFailures += 1;
        throw err;
      }
    };
  };

  const client: any = {};
  for (const m of METHODS) {
    client[m] = wrap(m);
  }
  client.getStatus = () => ({
    degraded: consecutiveFailures >= degradedThreshold,
    consecutiveFailures,
  });
  return client;
}

export async function assertRpcNetwork(rpcClient: SorobanRpc, networkPassphrase: string): Promise<void> {
  const net = await rpcClient.getNetwork();
  const actual = (net as any)?.passphrase ?? (net as any)?.networkPassphrase;
  if (actual !== networkPassphrase) {
    throw new Error(`RPC network mismatch: expected ${networkPassphrase}, got ${actual}`);
  }
}
