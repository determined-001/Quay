// stellar.expert links. This file has no imports on purpose: the web app loads it
// through the `@checkout/stellar/explorer` subpath, and must not pull the Stellar
// SDK into the browser bundle with it.

export type ExplorerNetwork = "public" | "testnet";

const TX_HASH_RE = /^[0-9a-fA-F]{64}$/;
// Shape only (first letter, length, base32 alphabet), not the strkey checksum.
const ACCOUNT_RE = /^G[A-Z2-7]{55}$/;
const CONTRACT_RE = /^C[A-Z2-7]{55}$/;

export function explorerBase(network: ExplorerNetwork): string {
  return network === "public" ? "https://stellar.expert/explorer/public" : "https://stellar.expert/explorer/testnet";
}

export function explorerTxUrl(hash: string, network: ExplorerNetwork): string {
  if (!TX_HASH_RE.test(hash)) throw new Error(`Not a transaction hash: "${hash}"`);
  return `${explorerBase(network)}/tx/${hash}`;
}

export function explorerAccountUrl(address: string, network: ExplorerNetwork): string {
  if (!ACCOUNT_RE.test(address)) throw new Error(`Not an account address: "${address}"`);
  return `${explorerBase(network)}/account/${address}`;
}

export function explorerContractUrl(contractId: string, network: ExplorerNetwork): string {
  if (!CONTRACT_RE.test(contractId)) throw new Error(`Not a contract id: "${contractId}"`);
  return `${explorerBase(network)}/contract/${contractId}`;
}

/** Account link for a `G...` address, contract link for a `C...` one. Anything else throws. */
export function explorerAddressUrl(address: string, network: ExplorerNetwork): string {
  if (address.startsWith("G")) return explorerAccountUrl(address, network);
  if (address.startsWith("C")) return explorerContractUrl(address, network);
  throw new Error(`Not an account or contract address: "${address}"`);
}
