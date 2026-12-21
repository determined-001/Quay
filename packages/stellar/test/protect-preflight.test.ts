import { describe, expect, it, vi } from "vitest";
import { Asset, Keypair, Networks, xdr } from "@stellar/stellar-sdk";
import { preflightProtectedPay, type ProtectPreflightRpc } from "../src/protect-preflight";

const buyer = Keypair.random().publicKey();
const seller = Keypair.random().publicKey();
const usdc = { code: "USDC", issuer: Keypair.random().publicKey() };
const asset = new Asset(usdc.code, usdc.issuer);

interface AccountOptions {
  xlm?: bigint;
  subEntries?: number;
  selling?: bigint;
  sponsoring?: number;
  sponsored?: number;
}

function accountEntry(address: string, options: AccountOptions = {}) {
  const { xlm = 100_000_000n, subEntries = 1, selling = 0n, sponsoring = 0, sponsored = 0 } = options;
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrPublicKey() }),
  );
  const val = xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: Keypair.fromPublicKey(address).xdrPublicKey(),
      balance: xdr.Int64.fromString(xlm.toString()),
      seqNum: xdr.Int64.fromString("42"),
      numSubEntries: subEntries,
      inflationDest: null,
      flags: 0,
      homeDomain: "",
      thresholds: Buffer.from([1, 0, 0, 0]),
      signers: [],
      ext: new xdr.AccountEntryExt(
        1,
        new xdr.AccountEntryExtensionV1({
          liabilities: new xdr.Liabilities({
            buying: xdr.Int64.fromString("0"),
            selling: xdr.Int64.fromString(selling.toString()),
          }),
          ext: new xdr.AccountEntryExtensionV1Ext(
            2,
            new xdr.AccountEntryExtensionV2({
              numSponsored: sponsored,
              numSponsoring: sponsoring,
              signerSponsoringIDs: [],
              ext: new xdr.AccountEntryExtensionV2Ext(0),
            }),
          ),
        }),
      ),
    }),
  );
  return { key, val };
}

interface TrustlineOptions {
  stroops?: bigint;
  selling?: bigint;
  flags?: number;
}

function trustlineEntry(address: string, options: TrustlineOptions = {}) {
  const { stroops = 1_000_000_000n, selling = 0n, flags = 1 } = options;
  const accountId = Keypair.fromPublicKey(address).xdrAccountId();
  const key = xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({ accountId, asset: asset.toTrustLineXDRObject() }),
  );
  const val = xdr.LedgerEntryData.trustline(
    new xdr.TrustLineEntry({
      accountId,
      asset: asset.toTrustLineXDRObject(),
      balance: xdr.Int64.fromString(stroops.toString()),
      limit: xdr.Int64.fromString("9223372036854775807"),
      flags,
      ext: new xdr.TrustLineEntryExt(
        1,
        new xdr.TrustLineEntryV1({
          liabilities: new xdr.Liabilities({
            buying: xdr.Int64.fromString("0"),
            selling: xdr.Int64.fromString(selling.toString()),
          }),
          ext: new xdr.TrustLineEntryV1Ext(0),
        }),
      ),
    }),
  );
  return { key, val };
}

type Entry = ReturnType<typeof accountEntry>;

/** Answers like RPC: only the requested keys that exist. */
function fakeRpc(ledger: Entry[]) {
  const getLedgerEntries = vi.fn(async (...keys: xdr.LedgerKey[]) => {
    const wanted = new Set(keys.map((key) => key.toXDR("base64")));
    return { latestLedger: 1, entries: ledger.filter((entry) => wanted.has(entry.key.toXDR("base64"))) };
  });
  const getNetwork = vi.fn(async () => ({ passphrase: Networks.TESTNET }));
  return { getLedgerEntries, getNetwork } as unknown as ProtectPreflightRpc;
}

const healthy = {
  buyer: accountEntry(buyer),
  buyerTrustline: trustlineEntry(buyer),
  seller: accountEntry(seller),
  sellerTrustline: trustlineEntry(seller, { stroops: 0n }),
};

function run(overrides: Partial<Record<keyof typeof healthy, Entry | null>> = {}, amount = "10", feeStroops = 100_000) {
  const ledger = Object.values({ ...healthy, ...overrides }).filter((entry): entry is Entry => entry !== null);
  return preflightProtectedPay(fakeRpc(ledger), { buyer, seller, usdc, amount, feeStroops });
}

describe("preflightProtectedPay", () => {
  it("passes when both wallets are ready", async () => {
    await expect(run()).resolves.toEqual({ ok: true });
  });

  it("refuses a payment to yourself without reading the ledger", async () => {
    const server = fakeRpc([]);
    const result = await preflightProtectedPay(server, {
      buyer,
      seller: buyer,
      usdc,
      amount: "1",
      feeStroops: 100,
    });
    expect(result).toMatchObject({ ok: false, reason: "buyer_is_seller" });
    expect(server.getLedgerEntries).not.toHaveBeenCalled();
  });

  it("refuses a buyer with no account", async () => {
    await expect(run({ buyer: null })).resolves.toMatchObject({ reason: "buyer_account_not_found" });
  });

  it("offers a SEP-7 change-trust link to a buyer with no trustline", async () => {
    const result = await run({ buyerTrustline: null });
    expect(result).toMatchObject({ ok: false, reason: "buyer_no_trustline" });
    expect(!result.ok && result.trustlineUri).toMatch(/^web\+stellar:tx\?xdr=/);
  });

  it.each([0, 2])("refuses a buyer trustline with flags %i", async (flags) => {
    await expect(run({ buyerTrustline: trustlineEntry(buyer, { flags }) })).resolves.toMatchObject({
      reason: "buyer_trustline_not_authorized",
    });
  });

  it("passes with exactly enough USDC and fails one stroop short", async () => {
    await expect(run({ buyerTrustline: trustlineEntry(buyer, { stroops: 100_000_000n }) })).resolves.toEqual({
      ok: true,
    });
    await expect(run({ buyerTrustline: trustlineEntry(buyer, { stroops: 99_999_999n }) })).resolves.toMatchObject({
      reason: "buyer_insufficient_balance",
    });
  });

  it("subtracts USDC selling liabilities from the balance", async () => {
    const buyerTrustline = trustlineEntry(buyer, { stroops: 150_000_000n, selling: 50_000_001n });
    await expect(run({ buyerTrustline })).resolves.toMatchObject({ reason: "buyer_insufficient_balance" });
  });

  it("keeps the XLM minimum balance, sponsorships and liabilities out of the fee budget", async () => {
    // (2 + 3 subentries + 2 sponsoring - 1 sponsored) * 0.5 XLM = 3 XLM, plus 0.5 XLM selling.
    const options = { subEntries: 3, sponsoring: 2, sponsored: 1, selling: 5_000_000n };
    const exact = accountEntry(buyer, { ...options, xlm: 35_100_000n });
    const short = accountEntry(buyer, { ...options, xlm: 35_099_999n });
    await expect(run({ buyer: exact })).resolves.toEqual({ ok: true });
    await expect(run({ buyer: short })).resolves.toMatchObject({ reason: "buyer_insufficient_xlm" });
  });

  it.each([
    ["seller_account_not_found", { seller: null }],
    ["seller_no_trustline", { sellerTrustline: null }],
    ["seller_trustline_not_authorized", { sellerTrustline: trustlineEntry(seller, { flags: 0 }) }],
  ] as const)("refuses with %s even when the buyer is fine", async (reason, overrides) => {
    await expect(run(overrides)).resolves.toEqual({
      ok: false,
      reason,
      message: "The seller's wallet cannot receive USDC right now, so this payment cannot be protected.",
    });
  });

  it("throws when the RPC is unreachable instead of reporting a missing account", async () => {
    const server = {
      getLedgerEntries: vi.fn().mockRejectedValue(new Error("connect ETIMEDOUT")),
      getNetwork: vi.fn(),
    } as unknown as ProtectPreflightRpc;
    await expect(
      preflightProtectedPay(server, { buyer, seller, usdc, amount: "1", feeStroops: 100 }),
    ).rejects.toThrow("ETIMEDOUT");
  });
});
