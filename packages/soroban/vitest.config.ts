import { defineConfig } from "vitest/config";
import { coverage } from "../../vitest.coverage";
import { sharedTest } from "../../vitest.shared";

const gate = coverage({ lines: 90, statements: 90, functions: 85, branches: 80 });

export default defineConfig({
  test: {
    // src/generated is written by scripts/gen-bindings.mjs, not by hand.
    coverage: { ...gate, exclude: [...(gate.exclude ?? []), "src/generated/**"] },
    include: ["test/**/*.test.ts"],
    ...sharedTest,
  },
});
