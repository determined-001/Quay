#!/usr/bin/env node
// Verifies deployments/testnet.json against Horizon using plain fetch
// (no @stellar/stellar-sdk dependency). Checks that each of the six
// protected-payment actions points to a successful transaction whose
// invoke_host_function operation invokes the recorded contractId.
//
//   node scripts/check-proof-table.mjs [deployments/testnet.json]

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REQUIRED_ACTIONS = [
  "pay",
  "accept",
  "refund",
  "reclaim",
  "confirm",
  "release",
];

export const DEFAULT_DEPLOYMENT_PATH = "deployments/testnet.json";
export const DEFAULT_HORIZON_URL = "https://horizon-testnet.stellar.org";
export const TESTNET_RESET_MESSAGE = "testnet was reset, re-run the demo";

function extractTxHash(entry) {
  if (typeof entry === "string") return entry.trim();
  if (entry && typeof entry === "object") {
    if (typeof entry.hash === "string") return entry.hash.trim();
    if (typeof entry.txHash === "string") return entry.txHash.trim();
  }
  return "";
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** The 32 raw bytes inside a `C...` contract id (strkey: version, payload, checksum). */
function contractBytes(contractId) {
  let bits = "";
  for (const char of contractId) {
    const index = BASE32.indexOf(char);
    if (index === -1) return null;
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  return bytes.length === 35 ? bytes.subarray(1, 33) : null;
}

/**
 * Horizon gives each parameter as base64 XDR. The first is the invoked contract's
 * address: ScVal tag 18 (address), address type 1 (contract), then its 32 bytes.
 */
function firstParameterIsContract(parameters, contractId) {
  const raw = contractBytes(contractId);
  const first = parameters[0];
  if (!raw || first?.type !== "Address" || typeof first.value !== "string") return false;
  const expected = Buffer.concat([Buffer.from([0, 0, 0, 18, 0, 0, 0, 1]), raw]);
  return Buffer.from(first.value, "base64").equals(expected);
}

/**
 * Returns true if a Horizon operation record is an `invoke_host_function`
 * targeting the given Soroban contract ID.
 */
export function operationInvokesContract(op, contractId) {
  if (!op || op.type !== "invoke_host_function") return false;
  if (
    op.contract_id === contractId ||
    op.contract === contractId ||
    op.address === contractId
  ) {
    return true;
  }
  if (typeof op.function === "string" && op.function.includes(contractId)) {
    return true;
  }
  if (Array.isArray(op.parameters)) {
    if (firstParameterIsContract(op.parameters, contractId)) return true;
    return op.parameters.some((param) => {
      if (typeof param === "string") return param.includes(contractId);
      if (param && typeof param.value === "string") {
        return param.value.includes(contractId);
      }
      return false;
    });
  }
  return false;
}

async function fetchJson(fetchImpl, url) {
  const res = await fetchImpl(url, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    return { ok: false, status: res.status, data: null };
  }
  return { ok: true, status: res.status, data: await res.json() };
}

/**
 * Verifies the protected-payments proof table JSON file against Horizon.
 * Returns `{ ok, contractId, resetDetected, results, errors }`.
 */
export async function verifyProofTable({
  deploymentPath = DEFAULT_DEPLOYMENT_PATH,
  horizonUrl = DEFAULT_HORIZON_URL,
  fetchImpl = globalThis.fetch,
} = {}) {
  let raw;
  try {
    raw = readFileSync(deploymentPath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return {
        ok: false,
        contractId: null,
        resetDetected: false,
        results: [],
        errors: [`Deployment file not found: ${deploymentPath}`],
      };
    }
    return {
      ok: false,
      contractId: null,
      resetDetected: false,
      results: [],
      errors: [`Failed to read ${deploymentPath}: ${err.message}`],
    };
  }

  let deployment;
  try {
    deployment = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      contractId: null,
      resetDetected: false,
      results: [],
      errors: [`Invalid JSON in ${deploymentPath}: ${err.message}`],
    };
  }

  const missing = [];
  const contractId =
    typeof deployment?.contractId === "string" ? deployment.contractId.trim() : "";
  if (!contractId) missing.push("contractId");

  const proof = deployment?.proof;
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) {
    missing.push("proof");
  }

  if (missing.length > 0) {
    return {
      ok: false,
      contractId: contractId || null,
      resetDetected: false,
      results: [],
      errors: [
        `${deploymentPath} is missing required field(s): ${missing.join(", ")}`,
      ],
    };
  }

  const baseUrl = horizonUrl.replace(/\/+$/, "");
  const errors = [];
  const results = [];
  const presentHashes = [];
  let notFoundCount = 0;

  if (Number.isFinite(deployment.ledger)) {
    try {
      const rootRes = await fetchJson(fetchImpl, `${baseUrl}/`);
      if (
        rootRes.ok &&
        Number.isFinite(rootRes.data?.history_latest_ledger) &&
        rootRes.data.history_latest_ledger < deployment.ledger
      ) {
        return {
          ok: false,
          contractId,
          resetDetected: true,
          results: [],
          errors: [
            `Horizon latest ledger (${rootRes.data.history_latest_ledger}) is older than deployment ledger (${deployment.ledger}): ${TESTNET_RESET_MESSAGE}`,
          ],
        };
      }
    } catch {
      // Ignore root probe errors and proceed to per-transaction verification.
    }
  }

  for (const action of REQUIRED_ACTIONS) {
    const hash = extractTxHash(proof[action]);
    if (!hash) {
      errors.push(`Missing transaction hash for action "${action}"`);
      results.push({ action, hash: null, ok: false, reason: "missing hash" });
      continue;
    }

    presentHashes.push({ action, hash });

    let txRes;
    try {
      txRes = await fetchJson(fetchImpl, `${baseUrl}/transactions/${hash}`);
    } catch (err) {
      const msg = `Action "${action}" (${hash}): failed to fetch transaction (${err.message})`;
      errors.push(msg);
      results.push({ action, hash, ok: false, reason: msg });
      continue;
    }

    if (!txRes.ok) {
      if (txRes.status === 404) notFoundCount += 1;
      const msg = `Action "${action}" (${hash}): transaction lookup returned HTTP ${txRes.status}`;
      errors.push(msg);
      results.push({ action, hash, ok: false, reason: msg });
      continue;
    }

    if (txRes.data?.successful !== true) {
      const msg = `Action "${action}" (${hash}): transaction was not successful (successful=${String(txRes.data?.successful)})`;
      errors.push(msg);
      results.push({ action, hash, ok: false, reason: msg });
      continue;
    }

    let opsRes;
    try {
      opsRes = await fetchJson(
        fetchImpl,
        `${baseUrl}/transactions/${hash}/operations`,
      );
    } catch (err) {
      const msg = `Action "${action}" (${hash}): failed to fetch operations (${err.message})`;
      errors.push(msg);
      results.push({ action, hash, ok: false, reason: msg });
      continue;
    }

    if (!opsRes.ok) {
      const msg = `Action "${action}" (${hash}): operations lookup returned HTTP ${opsRes.status}`;
      errors.push(msg);
      results.push({ action, hash, ok: false, reason: msg });
      continue;
    }

    const records = Array.isArray(opsRes.data?._embedded?.records)
      ? opsRes.data._embedded.records
      : Array.isArray(opsRes.data)
        ? opsRes.data
        : [];

    const hasInvoke = records.some((op) => op?.type === "invoke_host_function");
    if (!hasInvoke) {
      const msg = `Action "${action}" (${hash}): no invoke_host_function operation found`;
      errors.push(msg);
      results.push({ action, hash, ok: false, reason: msg });
      continue;
    }

    const invokesExpected = records.some((op) =>
      operationInvokesContract(op, contractId),
    );
    if (!invokesExpected) {
      const msg = `Action "${action}" (${hash}): no invoke_host_function operation invokes contract ${contractId}`;
      errors.push(msg);
      results.push({ action, hash, ok: false, reason: msg });
      continue;
    }

    results.push({ action, hash, ok: true, reason: null });
  }

  if (presentHashes.length > 0 && notFoundCount === presentHashes.length) {
    return {
      ok: false,
      contractId,
      resetDetected: true,
      results,
      errors: [
        `All ${presentHashes.length} recorded proof transaction(s) returned HTTP 404 on ${baseUrl}: ${TESTNET_RESET_MESSAGE}`,
      ],
    };
  }

  return {
    ok: errors.length === 0,
    contractId,
    resetDetected: false,
    results,
    errors,
  };
}

async function main() {
  const deploymentPath =
    process.argv[2] ||
    process.env.PROOF_DEPLOYMENT_PATH ||
    DEFAULT_DEPLOYMENT_PATH;
  const horizonUrl = process.env.HORIZON_URL || DEFAULT_HORIZON_URL;

  const outcome = await verifyProofTable({ deploymentPath, horizonUrl });

  if (!outcome.ok) {
    console.error("Proof table verification failed:");
    for (const err of outcome.errors) {
      console.error(`- ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `Proof table verified for contract ${outcome.contractId} (${REQUIRED_ACTIONS.length} actions).`,
  );
}

const isCli =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  main().catch((err) => {
    console.error("[check-proof-table] fatal:", err);
    process.exitCode = 1;
  });
}
