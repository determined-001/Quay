"use client";

import { useState } from "react";
import { checkPreparedContractCall } from "../../lib/protected-tx";
import { connectWallet, signTransaction } from "../../lib/wallet";

export interface ProtectedPayButtonProps {
  linkId: string;
  contractId: string;
  amount: string;
  assetCode: string;
  disabled?: boolean;
  onSubmitted?: (txHash: string) => void;
}

export function ProtectedPayButton({
  linkId,
  contractId,
  amount,
  assetCode,
  disabled = false,
  onSubmitted,
}: ProtectedPayButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handlePay() {
    if (busy || disabled) return;
    setBusy(true);
    setError(null);
    try {
      const buyer = await connectWallet();
      if (!buyer) {
        setError("Connect a Stellar wallet to pay.");
        return;
      }

      const base = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
      const prepRes = await fetch(`${base}/links/${encodeURIComponent(linkId)}/protected/pay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ buyer }),
      });
      if (!prepRes.ok) {
        const body = (await prepRes.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? `Could not prepare payment (HTTP ${prepRes.status}).`);
        return;
      }

      const prepared = (await prepRes.json()) as {
        preparedId: string;
        xdr: string;
        networkPassphrase: string;
      };

      const checkError = await checkPreparedContractCall(
        { xdr: prepared.xdr, networkPassphrase: prepared.networkPassphrase },
        { source: buyer, contractId, functionName: "pay" },
      );
      if (checkError) {
        setError(checkError);
        return;
      }

      let signedXdr: string;
      try {
        signedXdr = await signTransaction(prepared.xdr, prepared.networkPassphrase);
      } catch {
        setError("Signing was cancelled in your wallet.");
        return;
      }

      const submitRes = await fetch(`${base}/links/${encodeURIComponent(linkId)}/protected/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ preparedId: prepared.preparedId, signedXdr }),
      });
      if (!submitRes.ok) {
        const body = (await submitRes.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? `Submit failed (HTTP ${submitRes.status}).`);
        return;
      }

      const submitted = (await submitRes.json().catch(() => ({}))) as { txHash?: string };
      onSubmitted?.(submitted.txHash ?? prepared.preparedId);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button
        type="button"
        className="btn btn--primary btn--block"
        disabled={busy || disabled}
        onClick={handlePay}
      >
        {busy ? "Confirm in wallet…" : `Pay ${amount} ${assetCode} (protected)`}
      </button>
      {error && (
        <p className="err" role="alert" style={{ marginTop: 10 }}>
          {error}
        </p>
      )}
    </div>
  );
}
