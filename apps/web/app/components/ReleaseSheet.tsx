"use client";

import { useId, useRef, useState } from "react";
import { api, type ProtectionView } from "../../lib/api";
import { explorerUrl } from "../../lib/explorer";
import { formatAmount } from "../../lib/format-amount";
import { onceDue, signAndSubmit, waitForOrder } from "../../lib/protected-actions";
import { useSignedStep } from "../../lib/use-signed-step";
import { CheckIcon, CloseIcon } from "./dashboard/icons";
import { useFocusTrap } from "./useFocusTrap";
import "../sheet.css";

/** Collect an accepted order once its release time has passed. */
export default function ReleaseSheet({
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
  // The order as it was when the sheet opened: it reads 0 once released.
  const [amount] = useState(() => formatAmount(protection.orders.find((o) => o.orderId === orderId)!.remaining));
  const [done, setDone] = useState(false);
  const { step, error, run } = useSignedStep();
  const signing = step.name === "signing";

  useFocusTrap(ref, true, () => {
    if (!signing) onClose();
  });

  async function release() {
    const sent = await run(
      "release",
      () =>
        signAndSubmit(
          linkId,
          { source: seller, contractId: protection.contractId, functionName: "release", orderId },
          () => onceDue(() => api.prepareRelease(linkId, orderId)),
        ),
      { role: "seller" },
    );
    if (sent && (await waitForOrder(linkId, orderId, (o) => o.state === "released"))) setDone(true);
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && !signing && onClose()}>
      <div ref={ref} className="sheet" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <button type="button" className="sheet__close" onClick={onClose} aria-label="Close" disabled={signing}>
          <CloseIcon />
        </button>
        {done && (
          <span className="sheet__done" aria-hidden>
            <CheckIcon />
          </span>
        )}
        <h2 id={headingId}>{done ? `${amount} USDC collected` : `Collect ${amount} USDC`}</h2>
        {step.name === "sent" ? (
          <>
            <p className="card__hint" role="status">
              {done ? "It is in your wallet." : "Sent. Waiting for Stellar to confirm it."}{" "}
              <a href={explorerUrl(step.txHash)} target="_blank" rel="noopener noreferrer">
                View transaction
              </a>
            </p>
            <button type="button" className="btn btn--primary btn--block" onClick={onClose}>
              Done
            </button>
          </>
        ) : (
          <>
            <p className="card__hint">
              The buyer&apos;s time to confirm has passed. The contract pays the wallet that receives this link&apos;s
              payments.
            </p>
            {error && (
              <div className="err" role="alert">
                {error}
              </div>
            )}
            <button type="button" className="btn btn--primary btn--block" onClick={() => void release()} disabled={signing}>
              {signing ? "Continue in your wallet" : "Collect to my wallet"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
