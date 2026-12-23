#!/usr/bin/env node
// Generates Mermaid state diagrams straight from packages/core/src/domain/*.ts
// transition maps — so docs/generated/*.mmd (and the copies pasted into
// docs/ARCHITECTURE.md) can never silently drift from the actual state machines.
//
//   pnpm docs:status-diagram          regenerate + write the files
//   pnpm docs:status-diagram --check  fail if any checked-in file is stale (CI)
//
// Parsed with regex, not `import()` / eval — the domain files are plain data
// (string arrays), so a small regex is simpler and safer than spinning up a TS
// loader for a docs script.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

function fail(message) {
  console.error(`[gen-status-diagram] ${message}`);
  process.exit(1);
}

/**
 * Parses a `const <statesConst> = [...] as const;` array and a
 * `const <transitionsConst> ... = { ... };` map from TypeScript source and
 * renders a Mermaid `stateDiagram-v2` string.
 * The first entry of `statesConst` is the initial state.
 */
export function renderDiagram({ source, statesConst, transitionsConst }) {
  const statesRe = new RegExp(`const ${statesConst}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as const;`);
  const statusesMatch = source.match(statesRe);
  if (!statusesMatch) {
    fail(`could not find ${statesConst} array — has the source file changed shape?`);
  }
  const orderedStatuses = [...statusesMatch[1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
  if (orderedStatuses.length === 0) {
    fail(`parsed zero entries from ${statesConst}`);
  }
  const initialState = orderedStatuses[0];

  const transitionsRe = new RegExp(`const ${transitionsConst}[^=]*=\\s*\\{([\\s\\S]*?)\\n\\};`);
  const transitionsMatch = source.match(transitionsRe);
  if (!transitionsMatch) {
    fail(`could not find ${transitionsConst} object — has the source file changed shape?`);
  }

  const transitions = [];
  const lineRe = /(\w+):\s*\[([^\]]*)\]/g;
  let m;
  while ((m = lineRe.exec(transitionsMatch[1]))) {
    const from = m[1];
    const tos = m[2]
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    transitions.push([from, tos]);
  }
  if (transitions.length === 0) {
    fail(`parsed zero states from ${transitionsConst}`);
  }

  const lines = ["stateDiagram-v2", `  [*] --> ${initialState}`];
  for (const [from, tos] of transitions) {
    if (tos.length === 0) {
      lines.push(`  ${from} --> [*]`);
      continue;
    }
    for (const to of tos) lines.push(`  ${from} --> ${to}`);
  }
  return lines.join("\n") + "\n";
}

const TARGETS = [
  {
    name: "status-diagram.mmd",
    sourcePath: resolve(root, "packages/core/src/domain/status.ts"),
    outPath: resolve(root, "docs/generated/status-diagram.mmd"),
    statesConst: "LINK_STATUSES",
    transitionsConst: "TRANSITIONS",
    optional: false,
  },
  {
    name: "protected-order-diagram.mmd",
    sourcePath: resolve(root, "packages/core/src/domain/protected-order.ts"),
    outPath: resolve(root, "docs/generated/protected-order-diagram.mmd"),
    statesConst: "PROTECTED_ORDER_STATES",
    transitionsConst: "PROTECTED_ORDER_TRANSITIONS",
    optional: true,
  },
];

const isCheck = process.argv.includes("--check");
const stale = [];

for (const target of TARGETS) {
  if (!existsSync(target.sourcePath)) {
    if (target.optional) {
      console.log(`[gen-status-diagram] skipping ${target.name} (${target.sourcePath} not present yet).`);
      continue;
    }
    fail(`missing source file: ${target.sourcePath}`);
  }

  const source = readFileSync(target.sourcePath, "utf8").replace(/\r\n/g, "\n");
  const rendered = renderDiagram({
    source,
    statesConst: target.statesConst,
    transitionsConst: target.transitionsConst,
  });

  if (isCheck) {
    let existing = "";
    try {
      existing = readFileSync(target.outPath, "utf8").replace(/\r\n/g, "\n");
    } catch {
      // missing file is treated as stale
    }
    if (existing !== rendered) {
      stale.push(target.outPath);
    }
  } else {
    mkdirSync(dirname(target.outPath), { recursive: true });
    writeFileSync(target.outPath, rendered);
    console.log(rendered);
  }
}

if (isCheck) {
  if (stale.length > 0) {
    console.error(
      `[gen-status-diagram] out of date:\n  - ${stale.join("\n  - ")}\n` +
        "Run `pnpm docs:status-diagram`, update the fenced blocks in docs/ARCHITECTURE.md to match, and commit.",
    );
    process.exit(1);
  }
  console.log("[gen-status-diagram] up to date.");
}
