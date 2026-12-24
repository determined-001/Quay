import { describe, expect, it } from "vitest";
import {
  ALLOWED_FUNCTIONS,
  ALLOWED_FUNCTIONS_V2,
  checkInterface,
  checkSource,
} from "./check-contract-surface.mjs";

const VALID_SPEC = ALLOWED_FUNCTIONS.map((name) => ({ type: "function", name, inputs: [] }));

describe("check-contract-surface", () => {
  it("passes on the exact allowed v1 interface", () => {
    expect(checkInterface(VALID_SPEC)).toEqual([]);
  });

  it("fails when an unexpected function such as upgrade is added", () => {
    const findings = checkInterface([...VALID_SPEC, { type: "function", name: "upgrade", inputs: [] }]);
    expect(findings.some((f) => f.includes('"upgrade"'))).toBe(true);
  });

  it("holds each contract to its own interface", () => {
    const v2 = ALLOWED_FUNCTIONS_V2.map((name) => ({ function_v0: { name } }));
    expect(checkInterface(v2, ALLOWED_FUNCTIONS_V2)).toEqual([]);
    expect(checkInterface(v2).length).toBeGreaterThan(0);
    expect(checkInterface([...v2, { function_v0: { name: "sweep" } }], ALLOWED_FUNCTIONS_V2)).toHaveLength(1);
  });

  it("fails when a required function such as reclaim is missing", () => {
    const missingReclaim = VALID_SPEC.filter((f) => f.name !== "reclaim");
    const findings = checkInterface(missingReclaim);
    expect(findings.some((f) => f.includes('"reclaim"'))).toBe(true);
  });

  it("fails on forbidden symbols in non-test Rust source", () => {
    const findings = checkSource([
      {
        path: "contracts/quay-protect/src/lib.rs",
        content: "pub fn bad(env: Env, hash: BytesN<32>) { env.deployer().update_current_contract_wasm(hash); }",
      },
    ]);
    expect(findings.some((f) => f.includes("update_current_contract_wasm"))).toBe(true);
  });

  it("allows forbidden text inside test files", () => {
    const findings = checkSource([
      {
        path: "contracts/quay-protect/src/test/safety.rs",
        content: "// assert no update_current_contract_wasm or admin or upgrade exists",
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("fails on config storage write outside __constructor", () => {
    const findings = checkSource([
      {
        path: "contracts/quay-protect/src/lib.rs",
        content: `
pub fn __constructor(env: Env) {
    env.storage().instance().set(&DataKey::Config, &cfg);
}
pub fn oops(env: Env) {
    env.storage().instance().set(&DataKey::Config, &cfg);
}
`,
      },
    ]);
    expect(findings.some((f) => f.includes("outside __constructor"))).toBe(true);
  });

  it("reads the Stellar CLI 30 JSON shape, and ignores comments and the config helper", () => {
    const spec = ALLOWED_FUNCTIONS.map((name) => ({ function_v0: { name, inputs: [] } }));
    expect(checkInterface([...spec, { udt_struct_v0: { name: "Order" } }])).toEqual([]);
    const content = `/// There is no admin, upgrade or pause.
pub fn save_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
}
`;
    expect(checkSource([{ path: "src/storage.rs", content }])).toEqual([]);
  });
});
