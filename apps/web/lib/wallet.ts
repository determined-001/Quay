"use client";

/**
 * Stellar Wallets Kit, wrapped so the rest of the app never imports it directly.
 *
 * Two reasons for the wrapper:
 *
 *  - The kit touches `window` at import time, so it cannot be pulled in during
 *    Next's server render. Every entry point here loads it lazily, inside a
 *    browser event, and the module is never referenced at module scope.
 *  - Its surface went static in v2 (`StellarWalletsKit.authModal()` rather than
 *    `new StellarWalletsKit(...)`). Keeping that behind one file means a future
 *    version bump is a change here, not across the UI.
 */

import type { WithdrawTransfer } from "@checkout/core";
import { checkPaymentPreflight, horizonPaymentReason } from "./payment-preflight";
import { paymentMatchesTransfer } from "./transfer-uri";

const NETWORK = process.env.NEXT_PUBLIC_STELLAR_NETWORK === "public" ? "public" : "testnet";

export const NETWORK_PASSPHRASE =
  NETWORK === "public"
    ? "Public Global Stellar Network ; September 2015"
    : "Test SDF Network ; September 2015";

type Kit = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;

let ready: Promise<Kit> | null = null;

/** Loads and initialises the kit exactly once per page. */
async function kit(): Promise<Kit> {
  if (!ready) {
    const p = (async () => {
      // v2 has no `allowAllModules()`; each wallet is its own subpath import.
      // Listed explicitly rather than pulled in wholesale — every module here
      // is browser-facing code shipped to the buyer, and the hardware-wallet
      // and WalletConnect modules are large and pull in dependencies this app
      // has no use for.
      const [mod, networks, freighter, xbull, albedo, rabet, lobstr, hana] = await Promise.all([
        import("@creit.tech/stellar-wallets-kit/sdk"),
        import("@creit.tech/stellar-wallets-kit/types"),
        import("@creit.tech/stellar-wallets-kit/modules/freighter"),
        import("@creit.tech/stellar-wallets-kit/modules/xbull"),
        import("@creit.tech/stellar-wallets-kit/modules/albedo"),
        import("@creit.tech/stellar-wallets-kit/modules/rabet"),
        import("@creit.tech/stellar-wallets-kit/modules/lobstr"),
        import("@creit.tech/stellar-wallets-kit/modules/hana"),
      ]);

      mod.StellarWalletsKit.init({
        modules: [
          new freighter.FreighterModule(),
          new xbull.xBullModule(),
          new albedo.AlbedoModule(),
          new rabet.RabetModule(),
          new lobstr.LobstrModule(),
          new hana.HanaModule(),
        ],
        network: NETWORK === "public" ? networks.Networks.PUBLIC : networks.Networks.TESTNET,
      });
      return mod.StellarWalletsKit;
    })();
    p.catch(() => {
      if (ready === p) {
        ready = null;
      }
    });
    ready = p;
  }
  return ready;
}

/** How long to keep re-checking for a wallet before opening the picker anyway. */
const DETECT_TIMEOUT_MS = 2_500;
const DETECT_INTERVAL_MS = 150;

/**
 * Waits for at least one wallet to report itself installed.
 *
 * Browser wallets inject their provider asynchronously *after* page load, and
 * the kit computes availability once, when asked. Open the picker too early and
 * Freighter and Lobstr both show "Install" even though they are right there —
 * the check ran before the extension had announced itself. Waiting a moment and
 * re-asking is the difference between the picker being right and being wrong.
 *
 * Bounded, and never fatal: if nothing turns up within the timeout the picker
 * opens regardless, showing install links, which is the correct outcome for
 * someone who genuinely has no wallet.
 */
async function waitForWallet(k: Kit): Promise<void> {
  const deadline = Date.now() + DETECT_TIMEOUT_MS;
  for (;;) {
    try {
      const wallets = await k.refreshSupportedWallets();
      if (wallets.some((w) => w.isAvailable)) return;
    } catch {
      // Detection itself failing is not a reason to block the picker.
      return;
    }
    if (Date.now() >= deadline) return;
    await new Promise((r) => setTimeout(r, DETECT_INTERVAL_MS));
  }
}

/**
 * Opens the wallet picker and returns the chosen address.
 *
 * Resolves `null` when the user closes the modal without picking — a dismissed
 * dialog is not an error, and surfacing it as one puts a red banner in front of
 * someone who simply changed their mind.
 */
export async function connectWallet(): Promise<string | null> {
  const k = await kit();
  await waitForWallet(k);
  // The kit draws its list, checks every wallet again, and only then listens for a choice: a click
  // in that gap leaves the dialog stuck open. The check has just run, so hand it the answer.
  const refresh = k.refreshSupportedWallets;
  try {
    const wallets = await refresh.call(k);
    k.refreshSupportedWallets = async () => wallets;
    const { address } = await k.authModal();
    return address || null;
  } catch {
    return null;
  } finally {
    k.refreshSupportedWallets = refresh;
  }
}

/**
 * Whether any wallet is currently detectable, after giving extensions time to
 * inject. Lets the UI say "no wallet detected" up front instead of only after
 * someone clicks and meets a list of install links.
 */
export async function detectWallet(): Promise<boolean> {
  const k = await kit();
  await waitForWallet(k);
  try {
    return (await k.refreshSupportedWallets()).some((w) => w.isAvailable);
  } catch {
    return false;
  }
}

/** Signs a SEP-10 challenge. Returns the signed XDR to post back to /auth. */
export async function signChallenge(xdr: string, address: string): Promise<string> {
  return signTransaction(xdr, address);
}

/** Signs an unsigned transaction with the already-selected wallet. */
export async function signTransaction(xdr: string, address: string): Promise<string> {
  const k = await kit();
  const { signedTxXdr } = await k.signTransaction(xdr, {
    address,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  return signedTxXdr;
}

const HORIZON_URL =
  process.env.NEXT_PUBLIC_HORIZON_URL ??
  (NETWORK === "public" ? "https://horizon.stellar.org" : "https://horizon-testnet.stellar.org");

/**
 * Sends the on-chain leg of a withdrawal: the seller's own wallet pays the
 * anchor exactly what the anchor asked for, with its memo. Built, signed and
 * submitted from this browser — the server never sees a key or a signature it
 * could replay, and there is no Quay account in the path.
 *
 * Returns the transaction hash.
 */
export async function sendAnchorTransfer(
  address: string,
  transfer: WithdrawTransfer,
  expectedAddress?: string,
): Promise<string> {
  const stellar = await import("@stellar/stellar-sdk");
  const server = new stellar.Horizon.Server(HORIZON_URL);
  let account: Awaited<ReturnType<typeof server.loadAccount>>;
  try {
    account = await server.loadAccount(address);
  } catch {
    throw new Error("This wallet is not funded on the selected network.");
  }

  const preflight = checkPaymentPreflight(
    account,
    {
      code: transfer.asset.code,
      issuer: transfer.asset.issuer,
    },
    transfer.amount,
    {
      connectedAddress: address,
      expectedAddress,
      feeStroops: BigInt(stellar.BASE_FEE),
    },
  );

  if (!preflight.ok) {
    throw new Error(preflight.message);
  }

  const asset =
    transfer.asset.issuer === null
      ? stellar.Asset.native()
      : new stellar.Asset(transfer.asset.code, transfer.asset.issuer);
  const builder = new stellar.TransactionBuilder(account, {
    fee: String(stellar.BASE_FEE),
    networkPassphrase: NETWORK_PASSPHRASE,
  }).addOperation(stellar.Operation.payment({ destination: transfer.destination, asset, amount: transfer.amount }));

  // The memo is how the anchor matches this payment to the withdrawal. A
  // wrong or missing one can strand the funds at the anchor, so send it
  // exactly as given and never guess a type.
  if (transfer.memo !== null) {
    if (transfer.memoType === "id") builder.addMemo(stellar.Memo.id(transfer.memo));
    else if (transfer.memoType === "hash") builder.addMemo(stellar.Memo.hash(hashMemoHex(transfer.memo)));
    else builder.addMemo(stellar.Memo.text(transfer.memo));
  }

  const unsigned = builder.setTimeout(300).build().toXDR();
  const signed = await signTransaction(unsigned, address);
  try {
    const res = await server.submitTransaction(stellar.TransactionBuilder.fromXDR(signed, NETWORK_PASSPHRASE));
    return res.hash;
  } catch (err: unknown) {
    const reason = horizonPaymentReason(err);
    if (reason === "missing_trustline") {
      throw new Error(`The payment was not sent: missing trustline for ${transfer.asset.code}.`);
    }
    if (reason === "insufficient_balance") {
      throw new Error("The payment was not sent: insufficient balance or fee.");
    }
    throw err;
  }
}

/**
 * Looks on the ledger for the payment the anchor asked for, sent from
 * `address` (for example from a phone wallet after scanning the SEP-7 QR).
 * Returns the transaction hash once Horizon shows a matching payment, else
 * null. Read-only: nothing is signed or submitted.
 */
export async function findAnchorTransfer(address: string, transfer: WithdrawTransfer): Promise<string | null> {
  const stellar = await import("@stellar/stellar-sdk");
  const server = new stellar.Horizon.Server(HORIZON_URL);
  const page = await server.payments().forAccount(address).order("desc").limit(20).call();
  for (const record of page.records) {
    const payment = record as unknown as Parameters<typeof paymentMatchesTransfer>[0] & {
      transaction_successful?: boolean;
      from?: string;
      transaction_hash: string;
    };
    if (payment.transaction_successful === false || payment.from !== address) continue;
    if (payment.type !== "payment" || payment.to !== transfer.destination) continue;
    const tx = await server.transactions().transaction(payment.transaction_hash).call();
    if (paymentMatchesTransfer(payment, tx, transfer)) return payment.transaction_hash;
  }
  return null;
}

/** SEP-6 sends a hash memo base64-encoded; the SDK wants hex. */
function hashMemoHex(memo: string): string {
  if (/^[0-9a-f]{64}$/i.test(memo)) return memo;
  return Array.from(atob(memo), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

/** Reads the selected wallet's network so a wallet cannot sign for another chain. */
export async function getWalletNetwork(): Promise<{ network: string; networkPassphrase: string }> {
  const k = await kit();
  return k.getNetwork();
}

/** Forgets the wallet selection. Independent of the API session. */
export async function disconnectWallet(): Promise<void> {
  const k = await kit();
  await k.disconnect().catch(() => {
    // Some modules have nothing to disconnect from; the local session is
    // cleared by the caller regardless, so this must not throw.
  });
}

/** `GABC…WXYZ` — addresses are 56 chars and unreadable in full in a header. */
export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}
