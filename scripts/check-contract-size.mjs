#!/usr/bin/env node
// Ratchet guard for `quay-protect` wasm size (issue 8.34 / #743).
//
// Enforces two limits:
//   1. `BUDGET_BYTES`: set to measured size of the merged contract + 10%,
//      rounded up to the next KiB (once #625-#635 merge and can be measured).
//   2. `NETWORK_MAX_BYTES`: 131,072 bytes (Protocol 29 mainnet limit checked
//      2026-10-22; recheck with `stellar network settings`).
//
// Run as the LAST step of `.github/workflows/contracts.yml` so a size failure
// cannot skip tests or the surface guard (matching `ci.yml`'s docker job).
//
//   node scripts/check-contract-size.mjs --wasm <path> --budget <bytes>

import { appendFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Protocol 29 mainnet maximum contract Wasm size (checked 2026-10-22).
 * Recheck with `stellar network settings` whenever protocol limits change.
 */
export const NETWORK_MAX_BYTES = 131_072;

/**
 * Computes a ratchet budget: measured size + 10%, rounded up to the next KiB.
 */
export function computeBudgetBytes(measuredBytes) {
  const withHeadroom = Math.ceil(measuredBytes * 1.1);
  return Math.ceil(withHeadroom / 1024) * 1024;
}

/**
 * Checks `sizeBytes` against both `budgetBytes` and `NETWORK_MAX_BYTES`.
 * Returns `{ ok, summary, errors }`.
 */
export function checkWasmSize(sizeBytes, budgetBytes, networkMaxBytes = NETWORK_MAX_BYTES) {
  const errors = [];
  const summary = `### quay-protect wasm size: ${sizeBytes} / ${budgetBytes} bytes (network max: ${networkMaxBytes} bytes)`;

  if (sizeBytes > networkMaxBytes) {
    errors.push(
      `quay-protect wasm is ${sizeBytes} bytes, over the ${networkMaxBytes} byte network maximum (recheck with \`stellar network settings\`).`,
    );
  }
  if (sizeBytes > budgetBytes) {
    errors.push(
      `quay-protect wasm is ${sizeBytes} bytes, over the ${budgetBytes} byte budget (issue 8.34).`,
    );
  }

  return { ok: errors.length === 0, summary, errors };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const wasmIdx = args.indexOf("--wasm");
  const budgetIdx = args.indexOf("--budget");
  const wasmPath = wasmIdx >= 0 ? args[wasmIdx + 1] : "contracts/target/wasm32v1-none/release/quay_protect.wasm";
  const budgetBytes = budgetIdx >= 0 ? Number(args[budgetIdx + 1]) : NaN;

  if (!Number.isFinite(budgetBytes) || budgetBytes <= 0) {
    console.error("[check-contract-size] --budget <positive integer bytes> is required.");
    process.exit(1);
  }

  const sizeBytes = statSync(wasmPath).size;
  const result = checkWasmSize(sizeBytes, budgetBytes);

  console.log(result.summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.summary}\n`);
  }
  if (!result.ok) {
    for (const err of result.errors) console.error(`::error::${err}`);
    process.exit(1);
  }
}
