"use client";

import { useId, useRef, useState } from "react";
import { toStroops, validateRefundAmount } from "@checkout/core";
import { api, type ProtectionView } from "../../lib/api";
import { formatDeadline } from "../../lib/deadline-format";
import { explorerUrl } from "../../lib/explorer";
import { signAndSubmit, waitForOrder } from "../../lib/protected-actions";
import { describeProtectedError } from "../../lib/protected-errors";
import { connectWallet } from "../../lib/wallet";
import { CheckIcon, CloseIcon } from "./dashboard/icons";
import { useFocusTrap } from "./useFocusTrap";
import "../sheet.css";

type Step = "ready" | "signing" | "waiting" | "done";

/** What would still be held after refunding `amount`, as the chain counts it. */
function rest(remaining: string, amount: string): string {
  const left = toStroops(remaining) - toStroops(amount);
  const whole = left / 10_000_000n;
  const part = (left % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return part ? `${whole}.${part}` : `${whole}`;
}

export default function ProtectedRefundSheet({
  linkId,
  seller,
  orderId,
  protection,
  onClose,
}: {
  linkId: string;
  /** The address that receives this link's payments. */
  seller: string;
  orderId: string;
  protection: ProtectionView;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  // The order as it was when the sheet opened.
  const [order] = useState(() => protection.orders.find((o) => o.orderId === orderId)!);
  const [mode, setMode] = useState<"full" | "part">("full");
  const [partAmount, setPartAmount] = useState("");
  const [step, setStep] = useState<Step>("ready");
  const [wallet, setWallet] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);

  useFocusTrap(ref, true, () => {
    if (step !== "signing") onClose();
  });

  const amount = mode === "full" ? order.remaining : partAmount.trim();
  const valid = validateRefundAmount(amount, order.remaining).ok;
  const wrongWallet = wallet !== null && wallet !== seller;

  async function refund() {
    setError(null);
    setStep("signing");
    let hash: string;
    try {
      const address = await connectWallet();
      if (address) setWallet(address);
      if (address !== seller) {
        setStep("ready");
        return;
      }
      const sent = await signAndSubmit(
        linkId,
        {
          source: seller,
          contractId: protection.contractId,
          functionName: "refund",
          orderId,
          amountStroops: toStroops(amount),
        },
        () => api.prepareProtectedRefund(linkId, orderId, amount),
      );
      hash = sent.txHash;
    } catch (err) {
      setError(describeProtectedError(err, { role: "seller", action: "refund", remaining: order.remaining }));
      setStep("ready");
      return;
    }
    // Submitted: from here the sheet never asks to sign again.
    setTxHash(hash);
    setStep("waiting");
    const before = toStroops(order.remaining);
    if (await waitForOrder(linkId, orderId, (o) => toStroops(o.remaining) < before)) setStep("done");
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && step !== "signing" && onClose()}>
      <div ref={ref} className="sheet" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <button type="button" className="sheet__close" onClick={onClose} aria-label="Close" disabled={step === "signing"}>
          <CloseIcon />
        </button>

        {step === "done" || step === "waiting" ? (
          <>
            {step === "done" && (
              <span className="sheet__done" aria-hidden>
                <CheckIcon />
              </span>
            )}
            <h2 id={headingId}>{step === "done" ? "Refund confirmed" : "Refund sent"}</h2>
            <p className="card__hint" role="status">
              {step === "done" ? `${amount} USDC went back to the buyer.` : "Waiting for the network"}
            </p>
            {txHash && (
              <p className="card__hint">
                <a href={explorerUrl(txHash)} target="_blank" rel="noopener noreferrer">
                  View transaction
                </a>
              </p>
            )}
            <button type="button" className="btn btn--primary btn--block" onClick={onClose}>
              Done
            </button>
          </>
        ) : (
          <>
            <h2 id={headingId}>Refund this order</h2>
            <p className="card__hint">{order.remaining} USDC is still held by the contract.</p>

            <fieldset className="refund-choice">
              <legend>How much</legend>
              <label>
                <input type="radio" name="prefund" checked={mode === "full"} onChange={() => setMode("full")} />
                Full ({order.remaining} USDC)
              </label>
              <label>
                <input type="radio" name="prefund" checked={mode === "part"} onChange={() => setMode("part")} />
                Part
              </label>
            </fieldset>

            {mode === "part" && (
              <div className="field">
                <label htmlFor="prefund-amount">Amount</label>
                <input
                  id="prefund-amount"
                  className="mono"
                  inputMode="decimal"
                  value={partAmount}
                  onChange={(e) => setPartAmount(e.target.value)}
                  autoComplete="off"
                />
                {partAmount.trim() !== "" && !valid && (
                  <p className="field__error">Enter an amount up to {order.remaining}, with at most 7 decimals.</p>
                )}
              </div>
            )}

            <div className="refund-dest">
              <span className="refund-dest__label">Refund goes to</span>
              <code>{order.buyer}</code>
            </div>
            <p className="card__hint">The contract can only send this back to the wallet that paid.</p>
            {order.state === "accepted" && order.releaseAt !== null && (
              <p className="card__hint">
                A full refund ends the order.
                {mode === "part" && valid
                  ? ` A part refund leaves ${rest(order.remaining, amount)} USDC for you to collect from ${formatDeadline(order.releaseAt)}.`
                  : ""}
              </p>
            )}

            {error && (
              <div className="err" role="alert">
                {error}
              </div>
            )}
            {wrongWallet ? (
              <div className="err" role="alert">
                Connect the wallet that receives this link&apos;s payments.
              </div>
            ) : (
              <button
                type="button"
                className="btn btn--primary btn--block"
                onClick={refund}
                disabled={!valid || step === "signing"}
              >
                {step === "signing" ? "Waiting for your wallet…" : "Refund and sign"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
