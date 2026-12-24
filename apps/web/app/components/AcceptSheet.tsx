"use client";

import { useId, useRef, useState } from "react";
import { api, serverNow, type ProtectionView } from "../../lib/api";
import { formatDeadline } from "../../lib/deadline-format";
import { formatAmount } from "../../lib/format-amount";
import { signAndSubmit, waitForOrder } from "../../lib/protected-actions";
import { describeProtectedError } from "../../lib/protected-errors";
import { connectWallet } from "../../lib/wallet";
import { Countdown } from "./Countdown";
import { CheckIcon, CloseIcon } from "./dashboard/icons";
import { useFocusTrap } from "./useFocusTrap";
import "../sheet.css";

type Step = "ready" | "signing" | "waiting" | "done";

export default function AcceptSheet({
  linkId,
  seller,
  amount,
  protection,
  onClose,
}: {
  linkId: string;
  /** The address that receives this link's payments. */
  seller: string;
  amount: string;
  protection: ProtectionView;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const order = protection.orders[0]!;
  const [step, setStep] = useState<Step>("ready");
  const [wallet, setWallet] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [releaseAt, setReleaseAt] = useState<number | null>(null);
  const [expired, setExpired] = useState(() => serverNow() > order.acceptDeadline);

  useFocusTrap(ref, true, () => {
    if (step !== "signing") onClose();
  });

  const releaseEstimate = formatDeadline(releaseAt ?? serverNow() + protection.releaseSecs * 1000);
  const wrongWallet = wallet !== null && wallet !== seller;

  async function accept() {
    setError(null);
    setStep("signing");
    try {
      const address = await connectWallet();
      if (address) setWallet(address);
      if (address !== seller) {
        setStep("ready");
        return;
      }
      await signAndSubmit(
        linkId,
        { source: seller, contractId: protection.contractId, functionName: "accept", orderId: order.orderId },
        () => api.prepareAccept(linkId, order.orderId),
      );
    } catch (err) {
      setError(describeProtectedError(err, { role: "seller", action: "accept" }));
      setStep("ready");
      return;
    }
    // Submitted: from here the sheet never asks to sign again.
    setStep("waiting");
    await waitForOrder(linkId, order.orderId, (o) => {
      if (o.state !== "accepted") return false;
      setReleaseAt(o.releaseAt);
      setStep("done");
      return true;
    });
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && step !== "signing" && onClose()}>
      <div ref={ref} className="sheet" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <button type="button" className="sheet__close" onClick={onClose} aria-label="Close" disabled={step === "signing"}>
          <CloseIcon />
        </button>

        {step === "done" ? (
          <>
            <span className="sheet__done" aria-hidden>
              <CheckIcon />
            </span>
            <h2 id={headingId}>Accepted</h2>
            <p className="card__hint">You can collect the money from {releaseEstimate}, or sooner if the buyer confirms.</p>
            <button type="button" className="btn btn--primary btn--block" onClick={onClose}>
              Done
            </button>
          </>
        ) : (
          <>
            <h2 id={headingId}>Accept this order</h2>
            <p className="amount-hero mono">{formatAmount(amount)} USDC</p>
            {step === "waiting" ? (
              <p className="card__hint" role="status">
                Waiting for the network
              </p>
            ) : (
              <>
                <p className="card__hint">
                  Accepting tells the buyer you will deliver. You can collect the money from {releaseEstimate}, or
                  sooner if the buyer confirms. Until then you can still refund it.
                </p>
                <Countdown
                  deadline={order.acceptDeadline}
                  elapsedWhen="after"
                  label={`Accept by ${formatDeadline(order.acceptDeadline)}`}
                  onElapsed={() => setExpired(true)}
                />
                {error && (
                  <div className="err" role="alert">
                    {error}
                  </div>
                )}
                {expired ? (
                  <div className="err" role="alert">
                    The accept window has closed. The buyer can now take the money back.
                  </div>
                ) : wrongWallet ? (
                  <div className="err" role="alert">
                    Connect the wallet that receives this link&apos;s payments.
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn--primary btn--block"
                    onClick={accept}
                    disabled={step === "signing"}
                  >
                    {step === "signing" ? "Waiting for your wallet…" : "Accept and sign"}
                  </button>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
