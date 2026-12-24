"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api, type PaymentLink, type ProtectConfig } from "../../../lib/api";
import { formatWindow } from "../../../lib/deadline-format";
import { stellarNetwork } from "../../../lib/explorer";
import { protectedPaymentsEnabled } from "../../../lib/protected-payments";
import { CheckIcon, CloseIcon, CopyIcon, ExternalIcon } from "./icons";
import { useFocusTrap } from "../useFocusTrap";

export interface NewLink {
  title: string;
  amount: string;
  assetCode: "USDC" | "XLM";
  protection?: { acceptSecs: number; releaseSecs: number } | null;
}

const DAY = 86_400;
const ACCEPT_WINDOWS = [DAY, 3 * DAY, 7 * DAY];
const RELEASE_WINDOWS = [3 * DAY, 7 * DAY, 14 * DAY];
/** Short enough to watch a whole order play out. Never offered where the money is real. */
const TEST_WINDOWS = [60, 600];

const within = (presets: number[], range: { min: number; max: number }) =>
  (stellarNetwork() === "testnet" ? [...TEST_WINDOWS, ...presets] : presets).filter(
    (secs) => secs >= range.min && secs <= range.max,
  );
const preselected = (choices: number[]) => choices.find((secs) => secs >= DAY) ?? choices[0] ?? 0;

/**
 * A small dialog for making a payment link, so the dashboard does not carry a
 * form on every visit. Once the link exists it becomes the "here it is" screen:
 * the URL to share, a copy button, and a way to make another.
 */
export default function CreateLinkSheet({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  /** Resolves with the new link, or throws an Error whose message is shown as is. */
  onSubmit: (values: NewLink) => Promise<PaymentLink>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [assetCode, setAssetCode] = useState<"USDC" | "XLM">("USDC");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<PaymentLink | null>(null);
  const [copied, setCopied] = useState(false);
  const [config, setConfig] = useState<ProtectConfig | null>(null);
  const [protect, setProtect] = useState(false);
  const [acceptSecs, setAcceptSecs] = useState(0);
  const [releaseSecs, setReleaseSecs] = useState(0);

  // No config, no option: the bounds are the contract's and are never guessed.
  useEffect(() => {
    if (!protectedPaymentsEnabled()) return;
    let live = true;
    api.getProtectConfig().then(
      (c) => {
        if (!live) return;
        setConfig(c);
        setAcceptSecs(preselected(within(ACCEPT_WINDOWS, c.acceptSecs)));
        setReleaseSecs(preselected(within(RELEASE_WINDOWS, c.releaseSecs)));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  const acceptChoices = config ? within(ACCEPT_WINDOWS, config.acceptSecs) : [];
  const releaseChoices = config ? within(RELEASE_WINDOWS, config.releaseSecs) : [];
  const canProtect = config !== null && acceptChoices.length > 0 && releaseChoices.length > 0;
  const protecting = canProtect && protect;

  // Escape closes the sheet unless a request is in flight.
  useFocusTrap(ref, true, () => {
    if (!busy) onClose();
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!title.trim() || !amount.trim()) {
      setError("Add a title and an amount.");
      return;
    }
    if (protecting && Number(amount) > Number(config.cap)) {
      setError(`Protected payments are limited to ${config.cap} USDC each.`);
      return;
    }
    setBusy(true);
    try {
      setCreated(
        await onSubmit({
          title: title.trim(),
          amount: amount.trim(),
          assetCode: protecting ? "USDC" : assetCode,
          ...(protecting ? { protection: { acceptSecs, releaseSecs } } : {}),
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create the payment link. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const url = created && typeof window !== "undefined" ? `${window.location.origin}/pay/${created.id}` : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The link stays visible and selectable if the browser refuses clipboard access.
    }
  }

  function another() {
    setCreated(null);
    setTitle("");
    setAmount("");
    setCopied(false);
    setProtect(false);
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={ref} className="sheet" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <button type="button" className="sheet__close" onClick={onClose} aria-label="Close" disabled={busy}>
          <CloseIcon />
        </button>

        {!created ? (
          <form onSubmit={submit} noValidate>
            <h2 id={headingId}>New payment link</h2>
            <p className="card__hint">Tell your customer what they are paying for. They pay from their own wallet and it lands in yours.</p>

            <div className="field">
              <label htmlFor="nl-title">What is this for</label>
              <input
                id="nl-title"
                data-autofocus
                placeholder="2 ceramic mugs, invoice 1024"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                autoComplete="off"
              />
            </div>

            <div className="row">
              <div className="field">
                <label htmlFor="nl-amount">Amount</label>
                <input
                  id="nl-amount"
                  className="mono"
                  inputMode="decimal"
                  placeholder="25.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  autoComplete="off"
                />
              </div>
              <div className="field">
                <label htmlFor="nl-asset">Currency</label>
                <select id="nl-asset" value={protecting ? "USDC" : assetCode} disabled={protecting} onChange={(e) => setAssetCode(e.target.value as "USDC" | "XLM")}>
                  <option value="USDC">USDC</option>
                  <option value="XLM">XLM</option>
                </select>
              </div>
            </div>

            {canProtect && (
              <fieldset className="protect-option" aria-label="Payment protection">
                <label className="protect-option__toggle">
                  <input type="checkbox" checked={protect} onChange={(e) => setProtect(e.target.checked)} />
                  Hold the payment until I accept the order
                </label>
                {protect && (
                  <>
                    <p className="card__hint">
                      Up to <span className="mono">{config.cap} USDC</span> per payment. Only USDC can be held.
                    </p>
                    <div className="row">
                      <div className="field">
                        <label htmlFor="nl-accept">Accept within</label>
                        <select id="nl-accept" value={acceptSecs} onChange={(e) => setAcceptSecs(Number(e.target.value))}>
                          {acceptChoices.map((d) => (
                            <option key={d} value={d}>{formatWindow(d)}</option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="nl-release">I can collect after</label>
                        <select id="nl-release" value={releaseSecs} onChange={(e) => setReleaseSecs(Number(e.target.value))}>
                          {releaseChoices.map((d) => (
                            <option key={d} value={d}>{formatWindow(d)}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </>
                )}
              </fieldset>
            )}

            {error && (
              <div className="err" role="alert">
                {error}
              </div>
            )}

            <button type="submit" className="btn btn--primary btn--block" disabled={busy}>
              {busy ? "Creating…" : "Create link"}
            </button>
          </form>
        ) : (
          <div>
            <span className="sheet__done" aria-hidden>
              <CheckIcon />
            </span>
            <h2 id={headingId}>Your link is ready</h2>
            <p className="card__hint">
              {created.protection
                ? `The buyer's payment is held by a contract, not by Quay or you. Accept the order within ${formatWindow(created.protection.acceptSecs)} or the buyer can take it back.`
                : "Send this to your customer. You will see the payment on Home as soon as it arrives."}
            </p>

            <div className="sharebox">
              <code>{url}</code>
              <button type="button" className="chip chip--solid" onClick={copy}>
                {copied ? <CheckIcon /> : <CopyIcon />}
                {copied ? "Copied" : "Copy link"}
              </button>
            </div>

            <div className="sheet__actions">
              <Link href={`/pay/${created.id}`} className="btn" target="_blank" rel="noopener noreferrer">
                Preview checkout <ExternalIcon />
              </Link>
              <button type="button" className="btn btn--ghost" onClick={another}>
                Create another
              </button>
              <button type="button" className="btn btn--primary" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
