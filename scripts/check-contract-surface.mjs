#!/usr/bin/env node
// Tripwire guard for `quay-protect` and `quay-protect-v2` (issue 8.35 / #744):
// fails CI if a contract gains an admin, upgrade, pause, sweep, or
// unexpected entry point, or if non-test Rust source writes config outside
// `__constructor`.
//
//   node scripts/check-contract-surface.mjs [--contract quay-protect-v2] [--wasm <path>] [--src <dir>]

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The complete v1 public interface of `quay-protect`.
 * Changing this list must be a deliberate, reviewed security decision.
 */
export const ALLOWED_FUNCTIONS = [
  "__constructor",
  "pay",
  "accept",
  "refund",
  "reclaim",
  "confirm",
  "release",
  "get_order",
  "config",
];

/** The complete public interface of `quay-protect-v2`. The same rule applies. */
export const ALLOWED_FUNCTIONS_V2 = [
  ...ALLOWED_FUNCTIONS,
  "register",
  "deposit",
  "confirm_evm",
  "dispute",
  "dispute_evm",
  "resolve",
  "get_terms",
  "confirm_message",
  "dispute_message",
];

const SURFACES = { "quay-protect": ALLOWED_FUNCTIONS, "quay-protect-v2": ALLOWED_FUNCTIONS_V2 };

const FORBIDDEN_PATTERNS = [
  "update_current_contract_wasm",
  "upgrade",
  "admin",
  "owner",
  "pause",
  "sweep",
  "set_config",
];

function extractFunctionNames(specJson) {
  if (!Array.isArray(specJson)) return [];
  const names = [];
  for (const entry of specJson) {
    if (entry && typeof entry === "object") {
      // Stellar CLI 30: `[{ "function_v0": { "name": ... } }, { "udt_struct_v0": ... }]`.
      if (entry.function_v0) names.push(entry.function_v0.name);
      else if (typeof entry.function === "string") names.push(entry.function);
      else if (entry.type === "function" && typeof entry.name === "string") names.push(entry.name);
      else if (typeof entry.name === "string" && entry.function === undefined && entry.inputs !== undefined) {
        names.push(entry.name);
      }
    }
  }
  return names;
}

/**
 * Checks a compiled contract interface JSON array against its allowed functions.
 * Fails on any extra function AND any missing function.
 */
export function checkInterface(specJson, functions = ALLOWED_FUNCTIONS) {
  const findings = [];
  const allowed = new Set(functions);
  const found = new Set(extractFunctionNames(specJson));

  for (const name of found) {
    if (!allowed.has(name)) {
      findings.push(`Unexpected contract entry point: "${name}" is not in ALLOWED_FUNCTIONS.`);
    }
  }
  for (const name of functions) {
    if (!found.has(name)) {
      findings.push(`Missing contract entry point: "${name}" is required by ALLOWED_FUNCTIONS.`);
    }
  }
  return findings;
}

function isTestFile(path) {
  const normalized = path.replace(/\\/g, "/");
  return (
    normalized.includes("/test/") ||
    normalized.endsWith("/test.rs") ||
    normalized.endsWith("_test.rs") ||
    normalized === "test.rs"
  );
}

/**
 * Checks non-test `.rs` files under `src/` for forbidden tokens and any
 * config storage write (`.set(` referencing `Config`) outside `__constructor`.
 *
 * @param {Array<{ path: string; content: string }>} files
 */
export function checkSource(files) {
  const findings = [];

  for (const file of files) {
    if (!file.path.endsWith(".rs") || isTestFile(file.path)) continue;

    // Strip inline `#[cfg(test)] mod ...` trailing section if present.
    const testModIdx = file.content.indexOf("#[cfg(test)]");
    // Comments may say "no admin, no upgrade": only code is checked.
    const prod = (testModIdx >= 0 ? file.content.slice(0, testModIdx) : file.content).replace(/\/\/.*$/gm, "");
    const lower = prod.toLowerCase();

    for (const token of FORBIDDEN_PATTERNS) {
      const re = new RegExp(`\\b${token}\\b`, "i");
      if (re.test(lower)) {
        findings.push(`${file.path}: forbidden symbol "${token}" found in non-test contract source.`);
      }
    }

    // Flag any config storage `.set(` outside `__constructor`.
    const lines = prod.split(/\r?\n/);
    let inConstructor = false;
    let braceDepth = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // The constructor, and the one helper it calls to write the config.
      if (line.includes("fn __constructor") || line.includes("fn save_config")) {
        inConstructor = true;
        braceDepth = 0;
      }
      if (inConstructor) {
        for (const ch of line) {
          if (ch === "{") braceDepth += 1;
          else if (ch === "}") braceDepth -= 1;
        }
        if (braceDepth <= 0 && line.includes("}")) {
          inConstructor = false;
        }
        continue;
      }
      if (
        /\.\s*set\s*\([^)]*DataKey::Config/.test(line) ||
        /DataKey::Config.*?\.\s*set\s*\(/.test(line) ||
        /save_config\s*\(/.test(line)
      ) {
        findings.push(`${file.path}:${i + 1}: config storage write outside __constructor.`);
      }
    }
  }

  return findings;
}

function collectRsFiles(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectRsFiles(full, acc);
    else if (entry.name.endsWith(".rs")) {
      acc.push({ path: full, content: readFileSync(full, "utf8") });
    }
  }
  return acc;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const value = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
  const contract = value("--contract", "quay-protect");
  if (!Object.hasOwn(SURFACES, contract)) {
    console.error(`[check-contract-surface] unknown contract "${contract}"`);
    process.exit(1);
  }
  const wasmPath = value("--wasm", `contracts/target/wasm32v1-none/release/${contract.replaceAll("-", "_")}.wasm`);
  const srcDir = value("--src", `contracts/${contract}/src`);

  const raw = execFileSync(
    "stellar",
    ["contract", "info", "interface", "--wasm", wasmPath, "--output", "json"],
    { encoding: "utf8" },
  );
  const spec = JSON.parse(raw);
  const files = collectRsFiles(srcDir);

  const findings = [...checkInterface(spec, SURFACES[contract]), ...checkSource(files)];
  if (findings.length > 0) {
    for (const f of findings) console.error(`[check-contract-surface] ${f}`);
    process.exit(1);
  }
  console.log(`[check-contract-surface] clean — ${contract} interface and source match allowed surface.`);
}
