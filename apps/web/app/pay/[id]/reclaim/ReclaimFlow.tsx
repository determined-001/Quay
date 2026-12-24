"use client";

import { useState } from "react";
import { api } from "../../../../lib/api";
import { checkPreparedContractCall } from "../../../../lib/protected-tx";
import { connectWallet, signTransaction } from "../../../../lib/wallet";
import { ReclaimClient, type ReclaimOrderView } from "./ReclaimClient";

interface Props {
  linkId: string;
  contractId: string;
  order: ReclaimOrderView;
  serverNowSecs: number;
}

export function ReclaimFlow({ linkId, contractId, order, serverNowSecs }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [differentWallet, setDifferentWallet] = useState(false);
  const [buyerMissingTrustline, setBuyerMissingTrustline] = useState(false);

  async function handleReclaim(): Promise<boolean> {
    setError(null);
    const address = await connectWallet();
    if (!address) {
      setError("Connect a Stellar wallet to take your money back.");
      return false;
    }

    const base = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
    const prepRes = await fetch(`${base}/links/${encodeURIComponent(linkId)}/protected/reclaim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signer: address, orderId: order.orderId }),
    });
    if (!prepRes.ok) {
      const body = (await prepRes.json().catch(() => ({}))) as {
        error?: string;
        differentWallet?: boolean;
        buyerMissingTrustline?: boolean;
      };
      if (body.differentWallet) setDifferentWallet(true);
      if (body.buyerMissingTrustline) {
        setBuyerMissingTrustline(true);
        return false;
      }
      setError(body.error ?? `Could not prepare reclaim (HTTP ${prepRes.status}).`);
      return false;
    }

    const prepared = (await prepRes.json()) as {
      preparedId: string;
      xdr: string;
      networkPassphrase: string;
      differentWallet?: boolean;
    };
    if (prepared.differentWallet) setDifferentWallet(true);

    const checkError = await checkPreparedContractCall(
      { xdr: prepared.xdr, networkPassphrase: prepared.networkPassphrase },
      { source: address, contractId, functionName: "reclaim" },
    );
    if (checkError) {
      setError(checkError);
      return false;
    }

    let signedXdr: string;
    try {
      signedXdr = await signTransaction(prepared.xdr, prepared.networkPassphrase);
    } catch {
      return false;
    }

    const submitRes = await fetch(`${base}/links/${encodeURIComponent(linkId)}/protected/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ preparedId: prepared.preparedId, signedXdr }),
    });
    if (!submitRes.ok) {
      const body = (await submitRes.json().catch(() => ({}))) as { error?: string };
      setError(body.error ?? `Submit failed (HTTP ${submitRes.status}).`);
      throw new Error(body.error ?? `Submit failed (HTTP ${submitRes.status}).`);
    }

    // Best-effort refresh check so the UI can reflect updated state on reload.
    void api.getLink(linkId).catch(() => undefined);
    return true;
  }

  return (
    <>
      <ReclaimClient
        order={order}
        serverNowSecs={serverNowSecs}
        differentWallet={differentWallet}
        buyerMissingTrustline={buyerMissingTrustline}
        onReclaim={handleReclaim}
      />
      {error && (
        <p className="err" role="alert" style={{ marginTop: 12 }}>
          {error}
        </p>
      )}
    </>
  );
}
