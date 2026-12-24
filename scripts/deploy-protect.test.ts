import { describe, expect, it } from "vitest";
import {
  NETWORKS,
  V2_NETWORKS,
  configMismatches,
  deployArgs,
  lastTxHash,
  nextRecord,
  parseArgs,
} from "./deploy-protect.mjs";

const { config } = NETWORKS.testnet;

describe("deploy-protect", () => {
  it("takes an identity name and refuses a secret key or an unknown network", () => {
    expect(parseArgs(["--network", "testnet", "--source", "quay-deployer"])).toEqual({
      network: "testnet",
      source: "quay-deployer",
      contract: "quay-protect",
    });
    expect(parseArgs(["--network", "testnet", "--source", "x", "--wasm", "a.wasm"]).wasm).toBe("a.wasm");
    expect(() => parseArgs(["--network", "testnet", "--source", "x", "--contract", "other"])).toThrow(/--contract/);
    expect(() => parseArgs(["--network", "testnet", "--source", `S${"A".repeat(55)}`])).toThrow(/identity name/);
    expect(() => parseArgs(["--network", "mainnet", "--source", "x"])).toThrow(/--network/);
  });

  it("passes the token and every setting to the constructor", () => {
    const args = deployArgs({ wasm: "a.wasm", source: "x", network: "testnet", token: "CTOKEN", config });
    expect(args.slice(args.indexOf("--") + 1)).toEqual([
      "--token", "CTOKEN",
      "--max_amount", "10000000000",
      "--min_accept_secs", "60",
      "--max_accept_secs", "604800",
      "--min_release_secs", "60",
      "--max_release_secs", "1209600",
    ]);
  });

  it("passes v2 its settings as one struct, and compares the list of chains", () => {
    const v2 = V2_NETWORKS.testnet.config;
    const args = deployArgs({ wasm: "a.wasm", source: "x", network: "testnet", token: "CTOKEN", config: v2, contract: "quay-protect-v2" });
    expect(args.at(-2)).toBe("--config");
    const sent = JSON.parse(args.at(-1)!);
    expect(sent).toEqual({ token: "CTOKEN", ...v2 });
    expect(configMismatches(v2, "CTOKEN", sent)).toEqual([]);
    expect(configMismatches(v2, "CTOKEN", { ...sent, domains: [26] })).toEqual(["domains"]);
  });

  it("names every setting that was read back differently", () => {
    const onChain = { token: "CTOKEN", ...config, max_amount: "10000000000" };
    expect(configMismatches(config, "CTOKEN", onChain)).toEqual([]);
    expect(configMismatches(config, "CTOKEN", { ...onChain, max_amount: "1", token: "OTHER" })).toEqual([
      "token",
      "max_amount",
    ]);
  });

  it("moves the old record into previous on a redeploy", () => {
    const first = nextRecord(null, { contractId: "C1", deployTx: "t1" });
    const second = nextRecord(first, { contractId: "C2", deployTx: "t2" });
    expect(second.proof).toMatchObject({ deployTx: "t2", pay: null, release: null });
    expect(second.previous.map((r: { contractId: string }) => r.contractId)).toEqual(["C1"]);
    expect(second.previous[0]).not.toHaveProperty("previous");
  });

  it("takes the last transaction hash in the CLI log", () => {
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    expect(lastTxHash(`Transaction hash is ${a}\nhttps://stellar.expert/explorer/testnet/tx/${b}\n`)).toBe(b);
    expect(lastTxHash("nothing")).toBeNull();
  });
});
