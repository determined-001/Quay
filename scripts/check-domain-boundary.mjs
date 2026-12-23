#!/usr/bin/env node
// Enforces "the domain never imports a chain SDK": fails if packages/core
// imports anything chain-specific. Run via `pnpm docs:check-domain-boundary`
// (wired into CI) — see docs/ARCHITECTURE.md's "Enforcement" section.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const coreSrc = resolve(here, "..", "packages/core/src");

// Anything importing one of these from packages/core is a boundary violation.
// Not "everything outside @checkout/core" — zod (validation) is fine; the rule
// is specifically about chain/anchor SDKs and I/O, not all third-party code.
// `@checkout/soroban` holds generated contract bindings that import the Stellar
// SDK, so importing it would pull the SDK into the domain.
const FORBIDDEN_SPECIFIERS = [
  /^@stellar\//,
  /^node:/,
  /^@checkout\/stellar/,
  /^@checkout\/offramp/,
  /^@checkout\/soroban/,
];

// Every way a module names another: `import … from "x"` and `export … from "x"`
// (a re-export in index.ts pulls the module in just the same), a bare
// `import "x"`, and a dynamic `import("x")`. A clause never contains `;`, so
// `[^;]*?` keeps one match inside one statement.
const SPECIFIER_RES = [
  /^\s*(?:import|export)\s+(?:type\s+)?[^;]*?\s+from\s+["']([^"']+)["']/gm,
  /^\s*import\s+["']([^"']+)["']/gm,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
];

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const s = statSync(full);
    if (s.isDirectory()) yield* walk(full);
    else if (entry.endsWith(".ts")) yield full;
  }
}

const violations = [];
for (const file of walk(coreSrc)) {
  const src = readFileSync(file, "utf8");
  for (const re of SPECIFIER_RES) {
    for (const m of src.matchAll(re)) {
      const specifier = m[1];
      if (FORBIDDEN_SPECIFIERS.some((f) => f.test(specifier))) {
        violations.push(`${file}: imports "${specifier}"`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error("[check-domain-boundary] packages/core imports a chain SDK / I/O module:\n");
  for (const v of violations) console.error(`  ${v}`);
  console.error(
    "\nThe domain (packages/core) must stay chain-agnostic — put this behind a port " +
      "(RailPort / WatcherPort / OffRampPort) and implement it in an " +
      "adapter package instead. @checkout/soroban is one of those: its generated contract " +
      "bindings import the Stellar SDK, so the domain must not import it either.",
  );
  process.exit(1);
}

console.log(`[check-domain-boundary] clean — no chain SDK imports in packages/core/src.`);
