import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  REQUIRED_ACTIONS,
  TESTNET_RESET_MESSAGE,
  operationInvokesContract,
  verifyProofTable,
} from "./check-proof-table.mjs";

const CONTRACT_ID =
  "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const OTHER_CONTRACT_ID =
  "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBS4M";
const HORIZON_URL = "https://horizon-testnet.stellar.org";

function makeProofHashes() {
  return Object.fromEntries(
    REQUIRED_ACTIONS.map((action, idx) => [
      action,
      `${idx.toString(16).padStart(2, "0")}${"a".repeat(62)}`,
    ]),
  );
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function makeFetch(routes: Record<string, { status?: number; body: unknown }>) {
  return async (url: string) => {
    const hit = routes[url];
    if (!hit) return jsonResponse({ title: "Resource Missing" }, 404);
    return jsonResponse(hit.body, hit.status ?? 200);
  };
}

function makeValidRoutes(
  proof: Record<string, string>,
  contractId = CONTRACT_ID,
) {
  const routes: Record<string, { status?: number; body: unknown }> = {};
  for (const hash of Object.values(proof)) {
    routes[`${HORIZON_URL}/transactions/${hash}`] = {
      body: { id: hash, successful: true, ledger: 123456 },
    };
    routes[`${HORIZON_URL}/transactions/${hash}/operations`] = {
      body: {
        _embedded: {
          records: [
            {
              type: "invoke_host_function",
              function: "HostFunctionTypeInvokeContract",
              contract_id: contractId,
            },
          ],
        },
      },
    };
  }
  return routes;
}

describe("operationInvokesContract", () => {
  it("matches contract_id, address, or parameters on invoke_host_function", () => {
    expect(
      operationInvokesContract(
        { type: "invoke_host_function", contract_id: CONTRACT_ID },
        CONTRACT_ID,
      ),
    ).toBe(true);
    expect(
      operationInvokesContract(
        { type: "invoke_host_function", address: CONTRACT_ID },
        CONTRACT_ID,
      ),
    ).toBe(true);
    expect(
      operationInvokesContract(
        {
          type: "invoke_host_function",
          function: "HostFunctionTypeInvokeContract",
          parameters: [{ type: "Address", value: CONTRACT_ID }],
        },
        CONTRACT_ID,
      ),
    ).toBe(true);
  });

  it("rejects non-invoke_host_function or different contracts", () => {
    expect(
      operationInvokesContract(
        { type: "payment", contract_id: CONTRACT_ID },
        CONTRACT_ID,
      ),
    ).toBe(false);
    expect(
      operationInvokesContract(
        { type: "invoke_host_function", contract_id: OTHER_CONTRACT_ID },
        CONTRACT_ID,
      ),
    ).toBe(false);
  });
});

describe("verifyProofTable", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "quay-proof-table-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeDeployment(data: unknown, name = "testnet.json") {
    const filePath = join(tempDir, name);
    writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    return filePath;
  }

  it("passes when all six required actions succeed against the recorded contract", async () => {
    const proof = makeProofHashes();
    const deploymentPath = writeDeployment({
      contractId: CONTRACT_ID,
      network: "testnet",
      proof,
    });

    const result = await verifyProofTable({
      deploymentPath,
      horizonUrl: HORIZON_URL,
      fetchImpl: makeFetch(makeValidRoutes(proof)),
    });

    expect(result.ok).toBe(true);
    expect(result.resetDetected).toBe(false);
    expect(result.errors).toEqual([]);
    expect(result.results).toHaveLength(6);
    expect(result.results.every((r) => r.ok)).toBe(true);
  });

  it("fails clearly when the deployment file is missing", async () => {
    const missingPath = join(tempDir, "missing.json");
    const result = await verifyProofTable({
      deploymentPath: missingPath,
      horizonUrl: HORIZON_URL,
      fetchImpl: makeFetch({}),
    });

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("not found");
    expect(result.errors[0]).toContain(missingPath);
  });

  it("fails clearly when contractId or proof block is missing", async () => {
    const deploymentPath = writeDeployment({ network: "testnet" });
    const result = await verifyProofTable({
      deploymentPath,
      horizonUrl: HORIZON_URL,
      fetchImpl: makeFetch({}),
    });

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("contractId");
    expect(result.errors[0]).toContain("proof");
  });

  it("fails and names the missing action", async () => {
    const proof = makeProofHashes();
    delete proof.release;
    const deploymentPath = writeDeployment({ contractId: CONTRACT_ID, proof });

    const result = await verifyProofTable({
      deploymentPath,
      horizonUrl: HORIZON_URL,
      fetchImpl: makeFetch(makeValidRoutes(proof)),
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toContain(
      'Missing transaction hash for action "release"',
    );
  });

  it("fails when a transaction was unsuccessful", async () => {
    const proof = makeProofHashes();
    const routes = makeValidRoutes(proof);
    routes[`${HORIZON_URL}/transactions/${proof.refund}`] = {
      body: { id: proof.refund, successful: false },
    };
    const deploymentPath = writeDeployment({ contractId: CONTRACT_ID, proof });

    const result = await verifyProofTable({
      deploymentPath,
      horizonUrl: HORIZON_URL,
      fetchImpl: makeFetch(routes),
    });

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("refund");
    expect(result.errors[0]).toContain("not successful");
  });

  it("fails when an invoke_host_function operation invokes a different contract", async () => {
    const proof = makeProofHashes();
    const routes = makeValidRoutes(proof);
    routes[`${HORIZON_URL}/transactions/${proof.confirm}/operations`] = {
      body: {
        _embedded: {
          records: [
            {
              type: "invoke_host_function",
              contract_id: OTHER_CONTRACT_ID,
            },
          ],
        },
      },
    };
    const deploymentPath = writeDeployment({ contractId: CONTRACT_ID, proof });

    const result = await verifyProofTable({
      deploymentPath,
      horizonUrl: HORIZON_URL,
      fetchImpl: makeFetch(routes),
    });

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("confirm");
    expect(result.errors[0]).toContain(CONTRACT_ID);
  });

  it("fails when no operation is invoke_host_function", async () => {
    const proof = makeProofHashes();
    const routes = makeValidRoutes(proof);
    routes[`${HORIZON_URL}/transactions/${proof.pay}/operations`] = {
      body: {
        _embedded: {
          records: [{ type: "payment", amount: "10.0000000" }],
        },
      },
    };
    const deploymentPath = writeDeployment({ contractId: CONTRACT_ID, proof });

    const result = await verifyProofTable({
      deploymentPath,
      horizonUrl: HORIZON_URL,
      fetchImpl: makeFetch(routes),
    });

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("pay");
    expect(result.errors[0]).toContain("invoke_host_function");
  });

  it("reports testnet reset when all recorded transactions return 404", async () => {
    const proof = makeProofHashes();
    const deploymentPath = writeDeployment({ contractId: CONTRACT_ID, proof });

    const result = await verifyProofTable({
      deploymentPath,
      horizonUrl: HORIZON_URL,
      fetchImpl: makeFetch({}),
    });

    expect(result.ok).toBe(false);
    expect(result.resetDetected).toBe(true);
    expect(result.errors[0]).toContain(TESTNET_RESET_MESSAGE);
  });

  it("reports testnet reset when Horizon latest ledger is older than deployment ledger", async () => {
    const proof = makeProofHashes();
    const deploymentPath = writeDeployment({
      contractId: CONTRACT_ID,
      ledger: 900000,
      proof,
    });

    const result = await verifyProofTable({
      deploymentPath,
      horizonUrl: HORIZON_URL,
      fetchImpl: makeFetch({
        [`${HORIZON_URL}/`]: { body: { history_latest_ledger: 5000 } },
      }),
    });

    expect(result.ok).toBe(false);
    expect(result.resetDetected).toBe(true);
    expect(result.errors[0]).toContain(TESTNET_RESET_MESSAGE);
  });
});

// Recorded from Horizon testnet: the parameters of a real `pay` on quay-protect.
describe("operationInvokesContract with a real Horizon record", () => {
  const op = {
    type: "invoke_host_function",
    function: "HostFunctionTypeHostFunctionTypeInvokeContract",
    parameters: [
      { type: "Address", value: "AAAAEgAAAAGT+9E2QmfiV45HvvKlQ0EaFIeWbuFSHQdUcwnazigE6A==" },
      { type: "Sym", value: "AAAADwAAAANwYXkA" },
    ],
  };

  it("finds the invoked contract in the XDR, and only that one", () => {
    expect(
      operationInvokesContract(op, "CCJ7XUJWIJT6EV4OI67PFJKDIENBJB4WN3QVEHIHKRZQTWWOFACORFYF"),
    ).toBe(true);
    expect(
      operationInvokesContract(op, "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"),
    ).toBe(false);
  });
});
