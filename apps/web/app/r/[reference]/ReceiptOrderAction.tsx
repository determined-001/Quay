"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, type ReceiptOrder } from "../../../lib/api";
import { explorerUrl } from "../../../lib/explorer";
import { signAndSubmit, waitForOrder } from "../../../lib/protected-actions";
import { useSignedStep } from "../../../lib/use-signed-step";

/**
 * Pays the seller early, from the receipt. Whoever holds the receipt can open it, and it never says
 * which wallet paid: the API refuses any other wallet, and nothing is signed after a refusal.
 */
export function ConfirmFromReceipt({
  linkId,
  order,
  remaining,
}: {
  linkId: string;
  order: Pick<ReceiptOrder, "orderId" | "contractId">;
  /** What the seller would be paid, ready to show. */
  remaining: string;
}) {
  const router = useRouter();
  const { step, error, run, reset } = useSignedStep();
  const [asking, setAsking] = useState(false);
  const [slow, setSlow] = useState(false);

  async function confirm() {
    setSlow(false);
    const sent = await run(
      "confirm",
      (address) =>
        signAndSubmit(
          linkId,
          { source: address, contractId: order.contractId, functionName: "confirm", orderId: order.orderId },
          () => api.prepareConfirm(linkId, order.orderId, address),
        ),
      { role: "buyer" },
    );
    if (!sent) return;
    // The page is rendered on the server: once the order is released, ask it for the new receipt.
    if (await waitForOrder(linkId, order.orderId, (o) => o.state === "released")) router.refresh();
    else setSlow(true);
  }

  if (step.name === "sent") {
    return (
      <div className="receipt-action">
        <p className="receipt-standing" role="status">
          {slow
            ? "Stellar has not confirmed this yet. Check the transaction before trying again."
            : "Sent. Waiting for Stellar to confirm it."}{" "}
          <a href={explorerUrl(step.txHash)} target="_blank" rel="noopener noreferrer" className="explorer-link">
            View transaction
          </a>
        </p>
        {slow && (
          <button type="button" className="btn btn--ghost btn--block" onClick={reset}>
            Try again
          </button>
        )}
      </div>
    );
  }

  if (!asking) {
    return (
      <div className="receipt-action">
        <button type="button" className="btn btn--block" onClick={() => setAsking(true)}>
          I got my order
        </button>
      </div>
    );
  }

  const signing = step.name === "signing";
  return (
    <div className="receipt-action">
      <p className="receipt-standing">This pays the seller {remaining} now. It can&apos;t be undone.</p>
      <button type="button" className="btn btn--primary btn--block" onClick={() => void confirm()} disabled={signing}>
        {signing ? "Continue in your wallet" : `Pay the seller ${remaining}`}
      </button>
      {!signing && (
        <button type="button" className="btn btn--ghost btn--block" onClick={() => setAsking(false)}>
          Not yet
        </button>
      )}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
