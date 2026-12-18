import { Account, Asset, Keypair, xdr, type rpc } from "@stellar/stellar-sdk";
import { toStroops, type AssetRef } from "@checkout/core";
import { checkBalance, type BalanceLine } from "./trustline-check";
import { buildChangeTrustUri } from "./trustline-uri";

/**
 * Why a protected pay was refused before the buyer signs anything.
 *
 * Mapping to the web's `PaymentPreflightStatus`, so the plain-word errors can be
 * shared:
 *   buyer_account_not_found        -> account_not_funded
 *   buyer_no_trustline             -> missing_trustline
 *   buyer_trustline_not_authorized -> missing_trustline
 *   buyer_insufficient_balance     -> insufficient_balance
 *   buyer_insufficient_xlm         -> insufficient_fee
 *   buyer_is_seller, seller_*      -> no web equivalent (protected pay only)
 */
export type ProtectPreflightReason =
  | "buyer_is_seller"
  | "buyer_account_not_found"
  | "buyer_no_trustline"
  | "buyer_trustline_not_authorized"
  | "buyer_insufficient_balance"
  | "buyer_insufficient_xlm"
  | "seller_account_not_found"
  | "seller_no_trustline"
  | "seller_trustline_not_authorized";

export type ProtectPreflightResult =
  | { ok: true }
  | { ok: false; reason: ProtectPreflightReason; message: string; trustlineUri?: string };

/** The part of `rpc.Server` the preflight needs. */
export type ProtectPreflightRpc = Pick<rpc.Server, "getLedgerEntries" | "getNetwork">;

export interface ProtectPreflightInput {
  buyer: string;
  seller: string;
  /** The issued USDC asset the contract moves. */
  usdc: AssetRef;
  amount: string;
  /** Inclusion fee plus Soroban resource fee, from the simulation. */
  feeStroops: bigint | number | string;
}

/** 0.5 XLM: one base reserve, in stroops. */
const BASE_RESERVE_STROOPS = 5_000_000n;
/** `TrustLineFlags.authorizedFlag`: the only flag that allows sending and receiving. */
const AUTHORIZED_FLAG = 1;

const SELLER_CANNOT_RECEIVE =
  "The seller's wallet cannot receive USDC right now, so this payment cannot be protected.";

function fail(reason: ProtectPreflightReason, message: string, trustlineUri?: string): ProtectPreflightResult {
  return trustlineUri === undefined ? { ok: false, reason, message } : { ok: false, reason, message, trustlineUri };
}

function accountKey(address: string): xdr.LedgerKey {
  return xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrPublicKey() }),
  );
}

function trustlineKey(address: string, asset: Asset): xdr.LedgerKey {
  return xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({
      accountId: Keypair.fromPublicKey(address).xdrAccountId(),
      asset: asset.toTrustLineXDRObject(),
    }),
  );
}

/** The part of a trustline that `checkBalance` reads (existence and authorisation). */
function toBalanceLine(entry: xdr.TrustLineEntry, asset: AssetRef): BalanceLine {
  return {
    asset_type: "credit_alphanum4",
    asset_code: asset.code,
    asset_issuer: asset.issuer ?? undefined,
    balance: entry.balance().toString(),
    is_authorized: (entry.flags() & AUTHORIZED_FLAG) !== 0,
  };
}

function trustlineSellingStroops(entry: xdr.TrustLineEntry): bigint {
  const ext = entry.ext();
  return ext.switch() === 1 ? BigInt(ext.v1().liabilities().selling().toString()) : 0n;
}

/** XLM the account can spend: balance minus its minimum balance and selling liabilities. */
function spendableXlmStroops(account: xdr.AccountEntry): bigint {
  let selling = 0n;
  let sponsoring = 0;
  let sponsored = 0;
  const ext = account.ext();
  if (ext.switch() === 1) {
    const v1 = ext.v1();
    selling = BigInt(v1.liabilities().selling().toString());
    if (v1.ext().switch() === 2) {
      const v2 = v1.ext().v2();
      sponsoring = v2.numSponsoring();
      sponsored = v2.numSponsored();
    }
  }
  const reserves = BigInt(2 + account.numSubEntries() + sponsoring - sponsored);
  return BigInt(account.balance().toString()) - reserves * BASE_RESERVE_STROOPS - selling;
}

/**
 * Refuses a protected pay that would fail, or would leave the money stuck in the
 * contract: the seller must be able to receive USDC on release, and the buyer
 * must be able to receive it back on refund or reclaim.
 *
 * Reads the ledger through RPC so it sees the same state the simulation will. It
 * uses `getLedgerEntries` rather than `getAccountEntry`/`getTrustline`, because
 * those report an unreachable RPC as "not found". RPC errors are thrown.
 */
export async function preflightProtectedPay(
  server: ProtectPreflightRpc,
  { buyer, seller, usdc, amount, feeStroops }: ProtectPreflightInput,
): Promise<ProtectPreflightResult> {
  if (usdc.issuer === null) {
    throw new Error("preflightProtectedPay needs an issued asset, not native XLM");
  }
  if (buyer === seller) {
    return fail("buyer_is_seller", "You cannot make a protected payment to your own wallet.");
  }

  const asset = new Asset(usdc.code, usdc.issuer);
  const keys = {
    buyer: accountKey(buyer),
    buyerTrustline: trustlineKey(buyer, asset),
    seller: accountKey(seller),
    sellerTrustline: trustlineKey(seller, asset),
  };
  const { entries } = await server.getLedgerEntries(...Object.values(keys));
  const found = new Map(entries.map((entry) => [entry.key.toXDR("base64"), entry.val]));
  const read = (key: xdr.LedgerKey) => found.get(key.toXDR("base64"));

  const buyerAccount = read(keys.buyer)?.account();
  if (!buyerAccount) {
    return fail("buyer_account_not_found", "Your wallet has no account on Stellar yet. Fund it with XLM first.");
  }

  const buyerTrustline = read(keys.buyerTrustline)?.trustLine();
  const buyerProblem = checkBalance(buyerTrustline && toBalanceLine(buyerTrustline, usdc), usdc);
  if (!buyerTrustline || buyerProblem === "no_trustline") {
    const { passphrase } = await server.getNetwork();
    const source = new Account(buyer, buyerAccount.seqNum().toString());
    return fail(
      "buyer_no_trustline",
      "Your wallet cannot hold USDC yet. Add a USDC trustline, then try again.",
      buildChangeTrustUri(source, usdc, passphrase),
    );
  }
  if (buyerProblem === "trustline_not_authorized") {
    return fail("buyer_trustline_not_authorized", "The USDC issuer has not authorised your wallet to move USDC.");
  }

  const spendableUsdc = BigInt(buyerTrustline.balance().toString()) - trustlineSellingStroops(buyerTrustline);
  if (spendableUsdc < toStroops(amount)) {
    return fail("buyer_insufficient_balance", `Your wallet does not have ${amount} USDC available.`);
  }
  if (spendableXlmStroops(buyerAccount) < BigInt(feeStroops)) {
    return fail("buyer_insufficient_xlm", "Your wallet does not have enough spare XLM to pay the network fee.");
  }

  if (!read(keys.seller)) {
    return fail("seller_account_not_found", SELLER_CANNOT_RECEIVE);
  }
  const sellerTrustline = read(keys.sellerTrustline)?.trustLine();
  const sellerProblem = checkBalance(sellerTrustline && toBalanceLine(sellerTrustline, usdc), usdc);
  if (sellerProblem === "no_trustline") return fail("seller_no_trustline", SELLER_CANNOT_RECEIVE);
  if (sellerProblem === "trustline_not_authorized") {
    return fail("seller_trustline_not_authorized", SELLER_CANNOT_RECEIVE);
  }

  return { ok: true };
}
