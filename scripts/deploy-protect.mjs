#!/usr/bin/env node
/**
 * Deploys `quay-protect` and records what was deployed in deployments/<network>.json, or
 * `quay-protect-v2` with `--contract quay-protect-v2`, in deployments/<network>-v2.json.
 *
 *   stellar keys generate quay-deployer --network testnet --fund
 *   node scripts/deploy-protect.mjs --network testnet --source quay-deployer
 *
 * `--wasm <file>` deploys that file instead of building one. Use the `quay-protect-wasm` artifact of
 * the Contracts workflow: it is built with the pinned Rust, so anyone can compare its hash.
 *
 * `--source` is a stellar-cli identity NAME, never a secret. The deployer has no
 * power over the contract once it is deployed: there is no admin and no upgrade.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const NETWORKS = {
  testnet: {
    usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    // 1,000 USDC cap; 60 s minimum windows so end-to-end tests reach a deadline quickly.
    config: {
      max_amount: "10000000000",
      min_accept_secs: 60,
      max_accept_secs: 604800,
      min_release_secs: 60,
      max_release_secs: 1209600,
    },
  },
};

const PROOF_ACTIONS = ["pay", "accept", "refund", "reclaim", "confirm", "release"];

export const V2_NETWORKS = {
  testnet: {
    usdcIssuer: NETWORKS.testnet.usdcIssuer,
    config: {
      // Circle's TokenMessengerMinter, and the EVM chains a refund may go to: Ethereum Sepolia,
      // Avalanche Fuji, OP Sepolia, Arbitrum Sepolia, Base Sepolia, Polygon Amoy and Arc.
      messenger: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
      domains: [0, 1, 2, 3, 6, 7, 26],
      // Must never be above `max_action` of the arrival contract: see `register` in the contract.
      ...NETWORKS.testnet.config,
      referee_secs: 604800,
    },
  },
};

const CONTRACTS = {
  "quay-protect": { networks: NETWORKS, record: "", proof: PROOF_ACTIONS },
  "quay-protect-v2": {
    networks: V2_NETWORKS,
    record: "-v2",
    proof: ["register", "arrive", ...PROOF_ACTIONS, "dispute", "resolve"],
  },
};

export function parseArgs(argv) {
  const value = (flag) => {
    const at = argv.indexOf(flag);
    return at === -1 ? undefined : argv[at + 1];
  };
  const network = value("--network");
  const source = value("--source");
  if (!network || !Object.hasOwn(NETWORKS, network)) {
    throw new Error(`--network must be one of: ${Object.keys(NETWORKS).join(", ")}`);
  }
  if (!source || /^S[A-Z2-7]{55}$/.test(source)) {
    throw new Error("--source must be a stellar-cli identity name, not a secret key");
  }
  const contract = value("--contract") ?? "quay-protect";
  if (!Object.hasOwn(CONTRACTS, contract)) {
    throw new Error(`--contract must be one of: ${Object.keys(CONTRACTS).join(", ")}`);
  }
  return { network, source, contract, wasm: value("--wasm") };
}

/** The constructor takes separate settings in the first contract, and one struct in v2. */
export function deployArgs({ wasm, source, network, token, config, contract = "quay-protect" }) {
  const settings =
    contract === "quay-protect-v2"
      ? ["--config", JSON.stringify({ token, ...config })]
      : ["--token", token, ...Object.entries(config).flatMap(([key, v]) => [`--${key}`, String(v)])];
  return [
    "contract", "deploy",
    "--wasm", wasm,
    "--source", source,
    "--network", network,
    "--",
    ...settings,
  ];
}

/** The names of the settings that differ between what was asked for and what is on chain. */
export function configMismatches(expected, token, actual) {
  const want = { token, ...expected };
  return Object.keys(want).filter((key) => String(actual?.[key]) !== String(want[key]));
}

/** The new deployment record. A redeploy moves the old one into `previous`. */
export function nextRecord(current, deployment, actions = PROOF_ACTIONS) {
  const previous = [];
  if (current) {
    const { previous: older = [], ...last } = current;
    previous.push(last, ...older);
  }
  return {
    ...deployment,
    proof: {
      deployTx: deployment.deployTx,
      ...Object.fromEntries(actions.map((action) => [action, null])),
    },
    previous,
    deployTx: undefined,
  };
}

/** The last transaction hash the CLI reported: the deploy follows any wasm upload. */
export function lastTxHash(log) {
  const hashes = [...log.matchAll(/(?:tx\/|hash is |Transaction hash: )([0-9a-f]{64})/gi)];
  return hashes.at(-1)?.[1] ?? null;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function stellar(args, options = {}) {
  return execFileSync("stellar", args, { encoding: "utf8", ...options }).trim();
}

function main() {
  const { network, source, contract, wasm: built } = parseArgs(process.argv.slice(2));
  const { networks, record: suffix, proof } = CONTRACTS[contract];
  const { usdcIssuer, config } = networks[network];
  const contracts = path.join(root, "contracts");
  if (!built) execFileSync("stellar", ["contract", "build"], { cwd: contracts, stdio: "inherit" });
  const target = process.env.CARGO_TARGET_DIR ?? path.join(contracts, "target");
  const wasm = built ?? path.join(target, "wasm32v1-none/release", `${contract.replaceAll("-", "_")}.wasm`);
  const wasmHash = stellar(["contract", "info", "hash", "--wasm", wasm]);

  const asset = `USDC:${usdcIssuer}`;
  const token = stellar(["contract", "id", "asset", "--asset", asset, "--network", network]);
  // Fails harmlessly when the asset contract already exists.
  spawnSync("stellar", ["contract", "asset", "deploy", "--asset", asset, "--source", source, "--network", network]);

  const run = spawnSync("stellar", deployArgs({ wasm, source, network, token, config, contract }), { encoding: "utf8" });
  process.stderr.write(run.stderr ?? "");
  if (run.status !== 0) throw new Error("deploy failed");
  const contractId = run.stdout.trim().split("\n").at(-1);

  const actual = JSON.parse(
    stellar(["contract", "invoke", "--id", contractId, "--source", source, "--network", network, "--send=no", "--", "config"]),
  );
  const wrong = configMismatches(config, token, actual);
  if (wrong.length) throw new Error(`deployed config differs: ${wrong.join(", ")}`);

  const file = path.join(root, "deployments", `${network}${suffix}.json`);
  const current = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  const record = nextRecord(current, {
    network,
    contractId,
    wasmHash,
    token,
    config,
    gitCommit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    deployedAt: new Date().toISOString(),
    deployTx: lastTxHash(run.stderr ?? ""),
  }, proof);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`contract id: ${contractId}\nwasm hash:   ${wasmHash}\nrecorded in  ${path.relative(root, file)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
