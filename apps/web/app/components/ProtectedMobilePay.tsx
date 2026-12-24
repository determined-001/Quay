"use client";

import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { StrKey } from "@stellar/stellar-sdk";
import { describeProtectedError } from "../../lib/protected-errors";

export const MAX_QR_URI_LENGTH = 2900;

/**
 * Fallback wallet names shown when a mobile wallet cannot open the SEP-7 `tx` URI.
 * TODO(2.30): Import from the shared wallet-support matrix constant once merged.
 */
export const SUPPORTED_SIGNING_WALLETS = "Freighter or xBull";

export interface PreparedMobilePay {
  /** SEP-7 `tx` URI (no `callback`, with `network_passphrase`). */
  uri: string;
  /** Unsigned transaction XDR for manual copy fallback. */
  xdr: string;
  /** Expiry timestamp in epoch milliseconds. */
  expiresAtMs: number;
}

export interface ProtectedMobilePayProps {
  /** Called only after the G-address validates via `StrKey.isValidEd25519PublicKey`. */
  prepare: (buyerAddress: string) => Promise<PreparedMobilePay>;
  /** Optional pre-prepared state for tests or resuming a prepared code. */
  initialPrepared?: PreparedMobilePay | null;
  supportedWallets?: string;
}

export function isValidStellarAddress(address: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(address.trim());
  } catch {
    return false;
  }
}

export function ProtectedMobilePay({
  prepare,
  initialPrepared = null,
  supportedWallets = SUPPORTED_SIGNING_WALLETS,
}: ProtectedMobilePayProps) {
  const [open, setOpen] = useState(Boolean(initialPrepared));
  // Keep buyer address strictly in component state — never URL or storage.
  const [buyerAddress, setBuyerAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [prepared, setPrepared] = useState<PreparedMobilePay | null>(initialPrepared);
  const [copied, setCopied] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const expired = prepared !== null && nowMs >= prepared.expiresAtMs;

  useEffect(() => {
    if (!prepared) return;
    const msLeft = prepared.expiresAtMs - Date.now();
    if (msLeft <= 0) {
      setNowMs(Date.now());
      return;
    }
    const timer = setTimeout(() => setNowMs(Date.now()), msLeft);
    return () => clearTimeout(timer);
  }, [prepared]);

  async function handlePrepare(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = buyerAddress.trim();
    if (!isValidStellarAddress(trimmed)) {
      setError("Enter a valid Stellar G-address.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const next = await prepare(trimmed);
      setNowMs(Date.now());
      setPrepared(next);
      setCopied(false);
    } catch (err) {
      setError(describeProtectedError(err, { role: "buyer", action: "pay" }));
    } finally {
      setLoading(false);
    }
  }

  async function handleCopyXdr() {
    if (!prepared || typeof navigator === "undefined" || !navigator.clipboard) return;
    await navigator.clipboard.writeText(prepared.xdr);
    setCopied(true);
  }

  if (!open) {
    return (
      <button
        type="button"
        className="btn btn--ghost btn--block"
        style={{ marginTop: 8 }}
        onClick={() => setOpen(true)}
      >
        Pay with a phone wallet
      </button>
    );
  }

  if (!prepared) {
    return (
      <form onSubmit={handlePrepare} className="pay-choice" style={{ marginTop: 12, textAlign: "left" }}>
        <label htmlFor="protected-mobile-buyer" style={{ display: "block", fontSize: 13, fontWeight: 600 }}>
          Which Stellar address will you pay from?
        </label>
        <input
          id="protected-mobile-buyer"
          type="text"
          value={buyerAddress}
          onChange={(e) => setBuyerAddress(e.target.value)}
          placeholder="G..."
          autoComplete="off"
          style={{ width: "100%", marginTop: 6 }}
        />
        {error && (
          <p className="err" role="alert" style={{ marginTop: 6 }}>
            {error}
          </p>
        )}
        <button
          type="submit"
          className="btn btn--primary btn--block"
          disabled={loading}
          style={{ marginTop: 8 }}
        >
          {loading ? "Preparing…" : "Create mobile payment code"}
        </button>
      </form>
    );
  }

  if (expired) {
    return (
      <div className="pay-choice" style={{ marginTop: 12, textAlign: "left" }}>
        <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
          This payment code expired. Make a new one to pay from your phone.
        </p>
        <button
          type="button"
          className="btn btn--primary btn--block"
          onClick={() => {
            setPrepared(null);
            setError(null);
          }}
        >
          Make a new code
        </button>
      </div>
    );
  }

  const tooLongForQr = prepared.uri.length > MAX_QR_URI_LENGTH;
  const expiresLabel = new Date(prepared.expiresAtMs).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });

  return (
    <div className="pay-choice" style={{ marginTop: 12, textAlign: "center" }}>
      {!tooLongForQr ? (
        <div className="qr-wrap">
          <QRCodeSVG
            value={prepared.uri}
            size={260}
            level="L"
            fgColor="#0b0f14"
            bgColor="#ffffff"
          />
        </div>
      ) : (
        <p className="muted" style={{ fontSize: 13, margin: "0 0 8px" }}>
          This transaction is too large for a QR code. Use the button or copy the transaction below.
        </p>
      )}
      <p className="muted" style={{ fontSize: 12, margin: "8px 0" }}>
        This code works until {expiresLabel}.
      </p>
      <a className="btn btn--primary btn--block" href={prepared.uri}>
        Open in wallet
      </a>
      <button
        type="button"
        className="btn btn--ghost btn--block"
        style={{ marginTop: 6 }}
        onClick={handleCopyXdr}
      >
        {copied ? "Copied transaction" : "Copy transaction"}
      </button>
      <p className="muted" style={{ fontSize: 12, margin: "8px 0 0" }}>
        If your wallet can&apos;t open this, pay from a browser with a wallet extension instead (
        {supportedWallets}).
      </p>
    </div>
  );
}
