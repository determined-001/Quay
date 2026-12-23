"use client";

import { useState } from "react";
import { explorerUrl } from "../../../../lib/explorer";

export interface ReclaimOrderView {
  orderId: string;
  amount: string;
  assetCode?: string;
  state: "held" | "accepted" | "refunded" | "reclaimed" | "released";
  /** Ledger unix seconds or epoch ms. */
  acceptDeadline: number;
  acceptedAt?: number | null;
  releaseAt?: number | null;
  closedAt?: number | null;
  txHash?: string | null;
}

export interface ReclaimClientProps {
  order: ReclaimOrderView;
  /** Server time in unix seconds (or epoch ms). */
  serverNowSecs: number;
  /** Safety margin in seconds after acceptDeadline before enabling reclaim (1.23). */
  marginSecs?: number;
  /** True when the 4.79 prepare check reported the paying wallet lacks a USDC trustline. */
  buyerMissingTrustline?: boolean;
  /** True when the 4.79 prepare check reported the connected signer is not the paying wallet. */
  differentWallet?: boolean;
  /** Resolve `false` when nothing was sent (the wallet request was refused), so the buyer can retry. */
  onReclaim?: () => Promise<boolean | void> | boolean | void;
}

function toMs(ts: number): number {
  return ts < 1e12 ? ts * 1000 : ts;
}

function formatDateTime(ts: number): string {
  return new Date(toMs(ts)).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

/**
 * Buyer reclaim screen for a protected order.
 *
 * Never renders a buyer address: the public link response does not expose it.
 * Once a signed reclaim transaction is submitted, the action button is hidden
 * permanently in this view.
 */
export function ReclaimClient({
  order,
  serverNowSecs,
  marginSecs = 0,
  buyerMissingTrustline = false,
  differentWallet = false,
  onReclaim,
}: ReclaimClientProps) {
  const [submitted, setSubmitted] = useState(false);
  const nowSecs = serverNowSecs >= 1e12 ? Math.floor(serverNowSecs / 1000) : serverNowSecs;
  const deadlineSecs = order.acceptDeadline >= 1e12 ? Math.floor(order.acceptDeadline / 1000) : order.acceptDeadline;
  const pastDeadline = nowSecs > deadlineSecs + marginSecs;
  const asset = order.assetCode ?? "USDC";

  async function handleClick() {
    if (!onReclaim || submitted) return;
    setSubmitted(true);
    try {
      if ((await onReclaim()) === false) setSubmitted(false);
    } catch {
      // Keep the button hidden: a signed tx may have been posted. The caller shows the error.
    }
  }

  return (
    <div className="checkout">
      <div className="merchant">Protected payment</div>
      <div className="amount-hero mono">
        {order.amount}
        <span className="asset">{asset}</span>
      </div>

      {order.state === "held" && !pastDeadline && (
        <>
          <p style={{ fontSize: 14 }}>
            The seller has until {formatDateTime(order.acceptDeadline)} to accept. You can take your
            money back after that.
          </p>
          <button type="button" className="btn btn--primary btn--block" disabled>
            Take my money back
          </button>
        </>
      )}

      {order.state === "held" && pastDeadline && (
        <>
          <p style={{ fontSize: 14 }}>This goes back to the wallet that paid.</p>
          {differentWallet && (
            <p className="muted" style={{ fontSize: 13 }}>
              You are signing from a different wallet. The money still goes back to the wallet that
              paid. This wallet pays the network fee.
            </p>
          )}
          {buyerMissingTrustline && (
            <p className="err" role="alert">
              The wallet that paid has no USDC trustline, so the money can&apos;t come back yet. It
              stays held. Add USDC to that wallet, then come back.
            </p>
          )}
          {!submitted ? (
            <button
              type="button"
              className="btn btn--primary btn--block"
              disabled={buyerMissingTrustline}
              onClick={handleClick}
            >
              Take my money back
            </button>
          ) : (
            <div className="status-rail">
              <span className="spinner" aria-hidden />
              Waiting for confirmation…
            </div>
          )}
        </>
      )}

      {order.state === "accepted" && (
        <p style={{ fontSize: 14 }}>
          The seller accepted this order
          {order.acceptedAt ? ` on ${formatDateTime(order.acceptedAt)}` : ""}, so it can&apos;t be
          taken back here.
          {order.releaseAt ? ` They can still refund it until ${formatDateTime(order.releaseAt)}.` : ""}
        </p>
      )}

      {order.state === "reclaimed" && (
        <p style={{ fontSize: 14 }}>
          Your money was sent back
          {order.closedAt ? ` on ${formatDateTime(order.closedAt)}` : ""}.{" "}
          {order.txHash && (
            <a
              href={explorerUrl(order.txHash)}
              target="_blank"
              rel="noopener noreferrer"
              className="mono explorer-link"
            >
              View transaction
            </a>
          )}
        </p>
      )}

      {order.state === "refunded" && (
        <p style={{ fontSize: 14 }}>This order was refunded to the wallet that paid.</p>
      )}

      {order.state === "released" && (
        <p style={{ fontSize: 14 }}>This order was released to the seller.</p>
      )}
    </div>
  );
}
