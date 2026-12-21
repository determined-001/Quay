"use client";

import { useCallback, useState } from "react";
import { fromStroops, toStroops } from "@checkout/core";
import {
  api,
  CheckoutError,
  serverNow,
  type LinkWithRequest,
  type PayOption,
  type PayOptions,
} from "../../lib/api";
import { checkPaymentPreflight } from "../../lib/payment-preflight";
import { buildPaymentTransaction, isPathOption, sameAsset as sameAssetRef } from "../../lib/payment-transaction";
import {
  connectWallet,
  getWalletNetwork,
  NETWORK_PASSPHRASE,
  signTransaction,
} from "../../lib/wallet";
import PayWithChoice, { sameAsset } from "./PayWithChoice";

const HORIZON_URL =
  process.env.NEXT_PUBLIC_HORIZON_URL ??
  (process.env.NEXT_PUBLIC_STELLAR_NETWORK === "public"
    ? "https://horizon.stellar.org"
    : "https://horizon-testnet.stellar.org");
const BASE_FEE_STROOPS = 100n;

/**
 * A quote with less than this left is replaced before it is built into a
 * transaction (issue 5.48): the transaction expires with its quote, and the
 * buyer still has to read the wallet prompt and sign.
 */
const MIN_QUOTE_LEFT_MS = 10_000;

type WalletPaymentErrorCode =
  | "user_rejected"
  | "insufficient_balance"
  | "missing_trustline"
  | "price_moved"
  | "no_path"
  | "wrong_network"
  /** The chosen quote went stale and its replacement costs more, or is gone. */
  | "quote_changed"
  | "unavailable";

class WalletPaymentError extends Error {
  constructor(readonly code: WalletPaymentErrorCode, message: string) {
    super(message);
    this.name = "WalletPaymentError";
  }
}

/**
 * Everything the transaction builder needs (issue 5.47).
 *
 * `payOption` is the buyer's choice: null means "the link asset", and a
 * non-null option is the asset — with its quote — that `buildPaymentXdr` turns
 * into a strict-receive path payment (issue 5.48).
 */
export interface PaymentBuildContext {
  address: string;
  initial: LinkWithRequest;
  payOption: PayOption | null;
}

interface Props {
  initial: LinkWithRequest;
  disabled?: boolean;
  /** The merchant asked for no asset choice (issue 5.49). */
  linkAssetOnly?: boolean;
  onSubmitted: (txHash: string) => void;
  /** Overridable so tests can own transaction construction. */
  buildTransaction?: (context: PaymentBuildContext) => Promise<string>;
}

/** A quote the buyer is choosing from, kept alongside the link it belongs to. */
interface ChoiceState {
  address: string;
  /** The link as fetched at click time, so the choice prices what is owed now. */
  link: LinkWithRequest;
  /** The whole 4.64 response: link asset, outstanding amount and the options. */
  quote: PayOptions;
  selected: PayOption | null;
}

/**
 * Buyer-side wallet payment. This module itself is dynamically imported by
 * CheckoutClient; its Stellar SDK and Wallets Kit dependencies are loaded only
 * after the buyer chooses this path.
 */
export default function WalletPayButton({
  initial,
  disabled = false,
  linkAssetOnly = false,
  onSubmitted,
  buildTransaction,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WalletPaymentErrorCode | null>(null);
  const [choice, setChoice] = useState<ChoiceState | null>(null);

  /** Build, sign and submit. Nothing here knows which asset was chosen — the
   *  builder does, and that is the whole point of the 5.47 → 5.48 seam. */
  const submit = useCallback(
    async (address: string, payOption: PayOption | null) => {
      const build = buildTransaction ?? buildPaymentXdr;

      // The quote is a snapshot and the builder signs whatever it is handed:
      // between the quote and this press the link can be part-paid, cancelled
      // or expire, and the wallet can move networks. Re-read both now so the
      // amount built is the amount on screen and the link is still payable at
      // the moment of signing.
      const fresh = await api.getLink(initial.link.id);
      if (fresh.link.status !== "active" && fresh.link.status !== "underpaid") {
        throw new WalletPaymentError("unavailable", "This payment link is no longer available.");
      }
      const walletNetwork = await getWalletNetwork().catch(() => null);
      if (walletNetwork && walletNetwork.networkPassphrase !== NETWORK_PASSPHRASE) {
        throw new WalletPaymentError("wrong_network", "The wallet is connected to the wrong Stellar network.");
      }
      const owed = outstandingStroops(fresh);
      if (owed <= 0n) {
        throw new WalletPaymentError("unavailable", "This payment link is already fully paid.");
      }

      // The link-asset line draws `quote.amount`, so keep it equal to the
      // amount just read rather than to a quote that may have gone stale.
      const amount = fromStroops(owed);
      setChoice((prev) =>
        prev && prev.quote.amount !== amount
          ? { ...prev, link: fresh, quote: { ...prev.quote, amount } }
          : prev,
      );

      const unsignedXdr = await build({ address, initial: fresh, payOption });
      const signedXdr = await signTransaction(unsignedXdr, address).catch((cause) => {
        throw new WalletPaymentError("user_rejected", walletErrorMessage(cause));
      });
      const result = await api.submitPayment(initial.link.id, signedXdr);
      onSubmitted(result.txHash);
    },
    [buildTransaction, initial.link.id, onSubmitted],
  );

  const pay = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      // Already chose an asset: this press pays with it.
      if (choice) {
        await submit(choice.address, choice.selected);
        return;
      }

      const address = await connectWallet();
      if (!address) throw new WalletPaymentError("user_rejected", "The wallet request was cancelled.");

      const walletNetwork = await getWalletNetwork().catch(() => null);
      if (walletNetwork && walletNetwork.networkPassphrase !== NETWORK_PASSPHRASE) {
        throw new WalletPaymentError("wrong_network", "The wallet is connected to the wrong Stellar network.");
      }

      const current = await api.getLink(initial.link.id);
      if (current.link.status !== "active" && current.link.status !== "underpaid") {
        throw new WalletPaymentError("unavailable", "This payment link is no longer available.");
      }

      // Issue 5.47: when the link allows paying in other assets, offer the
      // choice BEFORE anything is built or signed. No options (or the flag off)
      // keeps the existing one-press payment untouched.
      const pathPayments = !linkAssetOnly && (current.pay?.pathPayments ?? initial.pay?.pathPayments);
      if (pathPayments) {
        // A quote endpoint hiccup must not stop the buyer paying the link
        // asset, so a failure degrades to "no other options".
        const quote = await api.getPayOptions(initial.link.id, address).catch(() => null);
        if (quote && quote.options.length > 0) {
          setChoice({ address, link: current, quote, selected: null });
          return;
        }
      }

      await submit(address, null);
    } catch (cause) {
      if (cause instanceof WalletPaymentError) {
        setError(cause.code);
      } else if (cause instanceof CheckoutError) {
        setError(apiErrorCode(cause));
      } else {
        setError("unavailable");
      }
    } finally {
      setBusy(false);
    }
  }, [choice, initial, linkAssetOnly, submit]);

  /**
   * The active quote aged out. Re-price, and keep the buyer's asset when it is
   * still offered — dropping them back to the link asset mid-flow would make
   * them redo the choice for no reason.
   */
  const requote = useCallback(async () => {
    const active = choice;
    if (!active) return;
    let quote: PayOptions;
    try {
      quote = await api.getPayOptions(active.link.link.id, active.address);
    } catch {
      // A failed re-quote is not "no other assets". Reducing it to an empty
      // list would drop the buyer's chosen asset and quietly point the next
      // press at the link asset — a different payment than the one they picked.
      // Keep the choice; the expired quote stays visible instead.
      return;
    }
    setChoice((prev) => {
      if (!prev) return prev;
      const wanted = prev.selected;
      const stillOffered = wanted
        ? quote.options.find((option) => sameAsset(option.sourceAsset, wanted.sourceAsset))
        : undefined;
      return { ...prev, quote, selected: stillOffered ?? null };
    });
  }, [choice]);

  return (
    <div className="wallet-pay">
      {choice && (
        <PayWithChoice
          linkAsset={choice.quote.linkAsset}
          linkAmount={choice.quote.amount}
          options={choice.quote.options}
          selected={choice.selected}
          onSelect={(option) => setChoice((prev) => (prev ? { ...prev, selected: option } : prev))}
          onExpired={() => void requote()}
        />
      )}
      <button
        type="button"
        className="btn btn--primary btn--block"
        onClick={pay}
        disabled={disabled || busy}
        aria-busy={busy}
      >
        {busy
          ? "Waiting for wallet…"
          : choice
            ? `Pay with ${choice.selected?.sourceAsset.code ?? choice.quote.linkAsset.code}`
            : "Pay with wallet"}
      </button>
      {error && (
        <p className="err" role="alert">
          {walletErrorCopy(error, initial.request.asset.code)}
        </p>
      )}
    </div>
  );
}

/** What a link still owes, in stroops — the figure the builder signs. */
export function outstandingStroops(initial: LinkWithRequest): bigint {
  return initial.link.status === "underpaid"
    ? toStroops(initial.link.amount) - toStroops(initial.link.paidAmount ?? "0")
    : toStroops(initial.request.amount);
}

export async function buildPaymentXdr({ address, initial, payOption }: PaymentBuildContext): Promise<string> {
  const stellar = await import("@stellar/stellar-sdk");
  const server = new stellar.Horizon.Server(HORIZON_URL);
  let account: Awaited<ReturnType<typeof server.loadAccount>>;
  try {
    account = await server.loadAccount(address);
  } catch {
    throw new WalletPaymentError("insufficient_balance", "This wallet is not funded on the selected network.");
  }

  const expected = initial.request.asset;
  const outstanding = outstandingStroops(initial);
  if (outstanding <= 0n) {
    throw new WalletPaymentError("unavailable", "This payment link is already fully paid.");
  }
  const paymentAmount = fromStroops(outstanding);

  // Paying with another asset: the quote that goes into the transaction, live.
  const option = isPathOption(payOption, expected)
    ? await liveOption(initial.link.id, address, payOption)
    : null;

  // The buyer has to hold what the payment takes out of their wallet. For a
  // plain payment that is the link's asset. For a path payment it is the
  // source asset, up to `sendMax`: the link's asset is never theirs to hold.
  const spent = option ? option.sourceAsset : expected;
  const preflight = checkPaymentPreflight(
    account,
    spent,
    option ? toStroops(option.sendMax) : outstanding,
    { feeStroops: BASE_FEE_STROOPS },
  );

  if (!preflight.ok) {
    if (preflight.reason === "missing_trustline") {
      throw new WalletPaymentError("missing_trustline", `This wallet has no ${spent.code} trustline.`);
    }
    throw new WalletPaymentError("insufficient_balance", preflight.message);
  }

  if (!account.sequence) {
    throw new WalletPaymentError("unavailable", "The wallet account sequence could not be read.");
  }
  const unsignedXdr = buildPaymentTransaction(stellar, {
    source: { address, sequence: account.sequence },
    networkPassphrase: NETWORK_PASSPHRASE,
    feeStroops: BASE_FEE_STROOPS,
    destination: initial.request.destination,
    asset: expected,
    amount: paymentAmount,
    memo: initial.request.memo,
    option,
    expiresAt: initial.link.expiresAt ?? null,
    nowMs: serverNow(),
  });
  // The checkout shows its expired state by the same clock.
  if (unsignedXdr === null) {
    throw new WalletPaymentError("unavailable", "This payment link has expired.");
  }
  return unsignedXdr;
}

/**
 * The chosen option if its quote has ten seconds or more left on the server's
 * clock, else a fresh quote for the same asset.
 *
 * A fresh quote is used only when it asks for no more than the buyer was
 * shown. If the asset is no longer offered, or would now cost more, nothing is
 * built: the buyer chooses again, with the new figure in front of them.
 */
async function liveOption(linkId: string, address: string, chosen: PayOption): Promise<PayOption> {
  if (chosen.expiresAt - serverNow() >= MIN_QUOTE_LEFT_MS) return chosen;
  const { options } = await api.getPayOptions(linkId, address);
  const fresh = options.find((o) => sameAssetRef(o.sourceAsset, chosen.sourceAsset));
  if (!fresh) {
    throw new WalletPaymentError("quote_changed", `${chosen.sourceAsset.code} can no longer pay this link.`);
  }
  if (toStroops(fresh.sendMax) > toStroops(chosen.sendMax)) {
    throw new WalletPaymentError("quote_changed", "The price went up since it was shown.");
  }
  return fresh;
}

function walletErrorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : "The wallet request was cancelled.";
}

function apiErrorCode(error: CheckoutError): WalletPaymentErrorCode {
  switch (error.code) {
    case "insufficient_balance":
      return "insufficient_balance";
    case "missing_trustline":
      return "missing_trustline";
    case "price_moved":
      return "price_moved";
    case "no_path":
      return "no_path";
    case "wrong_network":
      return "wrong_network";
    case "wallet_rejected":
      return "user_rejected";
    default:
      return "unavailable";
  }
}

function walletErrorCopy(code: WalletPaymentErrorCode, linkAssetCode?: string): string {
  switch (code) {
    case "user_rejected":
      return "The wallet request was cancelled.";
    case "insufficient_balance":
      return "Your wallet does not have enough balance to pay this invoice.";
    case "missing_trustline":
      return "Your wallet needs a trustline for this asset before it can pay.";
    case "price_moved":
      return "The price changed while you were signing. Get a new price and try again.";
    case "no_path":
      return linkAssetCode
        ? `There is not enough market depth to pay this in the selected asset right now. Pay in ${linkAssetCode} instead.`
        : "There is not enough market depth to pay this in the selected asset right now.";
    case "wrong_network":
      return "Your wallet is connected to the wrong Stellar network. Switch networks and try again.";
    case "quote_changed":
      return "The price changed before the payment was prepared. Check the new amount and try again.";
    default:
      return "The payment could not be prepared. The QR code and wallet link are still available.";
  }
}
