"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { toStroops } from "@checkout/core";
import { api, serverNow, type PaymentLink, type ProtectionView, type PublicSellerRecord } from "../../lib/api";
import { formatDeadline, formatTimeLeft, formatWindow } from "../../lib/deadline-format";
import { contractUrl, explorerUrl } from "../../lib/explorer";
import { formatAmount } from "../../lib/format-amount";
import { onceDue, signAndSubmit } from "../../lib/protected-actions";
import { useSignedStep } from "../../lib/use-signed-step";
import { CheckIcon, CloseIcon, ExternalIcon } from "./dashboard/icons";
import { ProtectedMobilePay } from "./ProtectedMobilePay";
import { SellerRecordCard } from "./SellerRecordCard";
import "../protected.css";

type Order = ProtectionView["orders"][number];
type Mark = "next" | "now" | "done" | "missed";

/** The contract compares ledger time, which trails the wall clock by a ledger or two. */
const LEDGER_LAG_MS = 10_000;
const GUIDE = "https://github.com/determined-001/Quay/blob/dev/docs/BUYER-PROTECTED-PAYMENTS.md";
/** After this long without a result, the buyer is told and offered a way out. */
const SLOW_MS = 60_000;

/** The order that matters now: one with money in it, else the latest. */
export function currentOrder(orders: readonly Order[]): Order | null {
  return orders.find((o) => o.state === "held" || o.state === "accepted") ?? orders.at(-1) ?? null;
}

function useNow(active: boolean): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => tick((n) => n + 1), 1_000);
    return () => clearInterval(id);
  }, [active]);
  return serverNow();
}

const never = () => () => {};
/** False while hydrating: the server does not know the viewer's time zone. */
const useHydrated = () => useSyncExternalStore(never, () => true, () => false);

function Stage({ n, mark, title, children }: { n: number; mark: Mark; title: string; children?: ReactNode }) {
  return (
    <li className="stage" data-mark={mark} aria-current={mark === "now" ? "step" : undefined}>
      <span className="stage__mark mono" aria-hidden>
        {mark === "done" ? <CheckIcon /> : mark === "missed" ? <CloseIcon /> : n}
      </span>
      <div className="stage__body">
        <p className="stage__title">{title}</p>
        {children}
      </div>
    </li>
  );
}

function TimeLeft({ until, windowSecs, now, label }: { until: number; windowSecs: number; now: number; label: string }) {
  const left = Math.max(0, until - now);
  return (
    <div className="timeleft">
      <span className="timeleft__value mono" role="timer" suppressHydrationWarning>
        {formatTimeLeft(left)}
      </span>
      <span className="timeleft__label">{label}</span>
      <span className="timeleft__track" aria-hidden>
        <span suppressHydrationWarning style={{ transform: `scaleX(${Math.min(1, left / (windowSecs * 1000))})` }} />
      </span>
    </div>
  );
}

export interface ProtectedCheckoutProps {
  link: Pick<PaymentLink, "id" | "reference" | "title" | "amount" | "asset" | "destination">;
  protection: ProtectionView;
  /** False once the link has expired or been cancelled. An order already paid carries on. */
  payable: boolean;
  embed?: boolean;
  record?: Pick<PublicSellerRecord, "counts" | "firstSeenAt" | "transactionsPublic"> | null;
  notice?: ReactNode;
  onClose?: () => void;
}

/**
 * The buyer's screen for a protected link. The three stages explain the deal before paying, then
 * become the live order: the stage that is happening now carries the clock and the action.
 *
 * Whoever holds the link can open it, so the page never claims the viewer is the buyer.
 */
export function ProtectedCheckout({
  link,
  protection,
  payable,
  embed = false,
  record: initialRecord = null,
  notice,
  onClose,
}: ProtectedCheckoutProps) {
  const order = currentOrder(protection.orders);
  const open = order?.state === "held" || order?.state === "accepted";
  const { step, error, run, reset } = useSignedStep();
  const [sentAt, setSentAt] = useState(0);
  const [lastTx, setLastTx] = useState<{ orderId: string; action: string; txHash: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [payAgain, setPayAgain] = useState(false);
  const [record, setRecord] = useState(initialRecord);
  const now = useNow(open || step.name === "sent");

  const hydrated = useHydrated();
  const when = (epochMs: number) => (hydrated ? formatDeadline(epochMs) : "the deadline");

  const orderKey = order ? `${order.orderId}:${order.state}` : "none";

  // The chain moved: the step is over, and the seller's counts may have changed with it.
  useEffect(() => {
    reset();
    setConfirming(false);
    setPayAgain(false);
    if (orderKey === "none" || !initialRecord) return;
    let live = true;
    api
      .getSellerRecord(link.destination)
      .then((next) => live && setRecord(next))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [orderKey, link.destination, initialRecord, reset]);

  const { contractId, acceptSecs, releaseSecs } = protection;
  const asset = link.asset.code;
  const amount = `${formatAmount(order?.amount ?? link.amount)} ${asset}`;
  const remaining = order ? `${formatAmount(order.remaining)} ${asset}` : amount;
  const acceptWindow = formatWindow(acceptSecs);
  const releaseWindow = formatWindow(releaseSecs);

  async function act(action: "pay" | "reclaim" | "confirm") {
    const sent = await run(
      action,
      (address) => {
        if (action === "pay") {
          return signAndSubmit(
            link.id,
            (prepared) => ({
              source: address,
              contractId,
              functionName: "pay",
              payArgs: {
                buyer: address,
                seller: link.destination,
                orderId: prepared.orderId,
                amountStroops: toStroops(link.amount),
                acceptSecs,
                releaseSecs,
              },
            }),
            () => api.prepareProtectedPay(link.id, address),
          );
        }
        const { orderId } = order!;
        return signAndSubmit(link.id, { source: address, contractId, functionName: action, orderId }, () =>
          action === "reclaim"
            ? onceDue(() => api.prepareReclaim(link.id, orderId, address))
            : api.prepareConfirm(link.id, orderId, address),
        );
      },
      { role: "buyer", ...(order ? { deadline: formatDeadline(order.acceptDeadline) } : {}) },
    );
    if (sent) {
      setSentAt(serverNow());
      setLastTx({ ...sent, action });
    }
  }

  const button = (action: "pay" | "reclaim" | "confirm", label: string) => (
    <>
      {step.name === "sent" ? (
        <div className="sent" role="status">
          <span className="spinner" aria-hidden />
          <span>
            {now - sentAt > SLOW_MS
              ? "Stellar has not confirmed this yet. Check the transaction before trying again."
              : "Sent. Waiting for Stellar to confirm it."}{" "}
            <TxLink hash={step.txHash} />
          </span>
          {now - sentAt > SLOW_MS && (
            <button type="button" className="btn btn--ghost" onClick={reset}>
              Try again
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="btn btn--primary btn--block"
          onClick={() => void act(action)}
          disabled={step.name === "signing"}
        >
          {step.name === "signing" ? "Continue in your wallet" : label}
        </button>
      )}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </>
  );

  const closing = lastTx && lastTx.orderId === order?.orderId && lastTx.action !== "pay" ? lastTx.txHash : null;
  const showPay = !order || payAgain;
  const partRefunded = open && order.remaining !== order.amount;
  const overdue = order?.state === "held" && now > order.acceptDeadline;
  const reclaimable = order?.state === "held" && now > order.acceptDeadline + LEDGER_LAG_MS;

  let stages: ReactNode;
  if (showPay) {
    stages = (
      <>
        <Stage n={1} mark="now" title={`You pay ${formatAmount(link.amount)} ${asset}`}>
          <p>A contract on Stellar holds it. Not Quay, and not the seller.</p>
        </Stage>
        <Stage n={2} mark="next" title={`The seller has ${acceptWindow} to accept`}>
          <p>If they don&apos;t, you can take all of it back.</p>
        </Stage>
        <Stage n={3} mark="next" title="The seller is paid">
          <p>When you confirm you got your order. {releaseWindow} after accepting, they can collect without you.</p>
        </Stage>
      </>
    );
  } else {
    const paid = (
      <Stage n={1} mark="done" title={`${amount} paid`}>
        {open && (
          <p>
            <a href={contractUrl(contractId)} target="_blank" rel="noopener noreferrer" className="stage__link">
              The contract <ExternalIcon />
            </a>{" "}
            {partRefunded ? `still holds ${remaining}. The rest was refunded.` : "holds it, not the seller."}
          </p>
        )}
      </Stage>
    );
    if (order.state === "held") {
      stages = overdue ? (
        <>
          {paid}
          <Stage n={2} mark="missed" title="The seller didn't accept in time" />
          <Stage n={3} mark="now" title="The money can go back">
            <p>It only goes to the wallet that paid, whichever wallet sends this.</p>
            {reclaimable ? (
              button("reclaim", `Take back ${remaining}`)
            ) : (
              <div className="sent" role="status">
                <span className="spinner" aria-hidden />
                <span>Opens with the next ledger, in a few seconds.</span>
              </div>
            )}
          </Stage>
        </>
      ) : (
        <>
          {paid}
          <Stage n={2} mark="now" title="Waiting for the seller to accept">
            <TimeLeft until={order.acceptDeadline} windowSecs={acceptSecs} now={now} label="left to accept" />
            <p>If they don&apos;t accept by {when(order.acceptDeadline)}, you can take all of it back here.</p>
          </Stage>
          <Stage n={3} mark="next" title="The seller is paid">
            <p>When you confirm you got your order. {releaseWindow} after accepting, they can collect without you.</p>
          </Stage>
        </>
      );
    } else if (order.state === "accepted") {
      const releaseAt = order.releaseAt ?? 0;
      const due = now >= releaseAt;
      stages = (
        <>
          {paid}
          <Stage n={2} mark="done" title="The seller accepted" />
          <Stage n={3} mark="now" title={due ? "The seller can collect the money" : "Did your order arrive?"}>
            {!due && <TimeLeft until={releaseAt} windowSecs={releaseSecs} now={now} label="until the seller can collect" />}
            <p>
              {due
                ? "The time to confirm has passed, so the seller no longer needs you to."
                : `If something is wrong, ask the seller for a refund before ${when(releaseAt)}. After that they can collect without you.`}
            </p>
            {confirming ? (
              <div className="confirm">
                <p>This pays the seller {remaining} now. It can&apos;t be undone.</p>
                {button("confirm", `Pay the seller ${remaining}`)}
                {step.name === "idle" && (
                  <button type="button" className="btn btn--ghost btn--block" onClick={() => setConfirming(false)}>
                    Not yet
                  </button>
                )}
              </div>
            ) : (
              <button type="button" className="btn btn--primary btn--block" onClick={() => setConfirming(true)}>
                I got my order
              </button>
            )}
          </Stage>
        </>
      );
    } else {
      const accepted = order.releaseAt !== null;
      stages = (
        <>
          {paid}
          {order.state === "reclaimed" ? (
            <Stage n={2} mark="missed" title="The seller didn't accept in time" />
          ) : (
            <Stage n={2} mark="done" title={accepted ? "The seller accepted" : "The seller sent it back"} />
          )}
          <Stage n={3} mark="done" title={order.state === "released" ? "The seller has been paid" : "The money is back"}>
            <p>
              {order.state === "released"
                ? "This order is complete."
                : "It went to the wallet that paid."}{" "}
              {closing && <TxLink hash={closing} />}
            </p>
          </Stage>
        </>
      );
    }
  }

  return (
    <div className={embed ? "checkout checkout--embed protected" : "checkout protected"}>
      <p className="protected__kind">Protected payment</p>
      <p className="title">{link.title}</p>
      <div className="amount-hero">
        {formatAmount(order && !showPay ? order.amount : link.amount)}
        <span className="asset">{asset}</span>
      </div>

      <ol className="stages">{stages}</ol>

      {showPay && payable && (
        <div className="protected__pay">
          {button("pay", `Pay ${formatAmount(link.amount)} ${asset}`)}
          <ProtectedMobilePay
            prepare={async (buyer) => {
              const { xdr, networkPassphrase, expiresAt } = await api.prepareProtectedPay(link.id, buyer);
              const uri = `web+stellar:tx?xdr=${encodeURIComponent(xdr)}&network_passphrase=${encodeURIComponent(networkPassphrase)}`;
              return { uri, xdr, expiresAtMs: expiresAt };
            }}
          />
          <p className="protected__limit">
            Nobody rules on disputes. Once the seller accepts, only they can refund you.{" "}
            <a href={GUIDE} target="_blank" rel="noopener noreferrer" className="stage__link">
              How protection works
            </a>
          </p>
        </div>
      )}

      {!showPay && (
        <p className="protected__receipt">
          <a
            href={`/r/${encodeURIComponent(link.reference)}`}
            className="stage__link"
            {...(embed ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            View receipt
          </a>
        </p>
      )}

      {!showPay && !open && payable && order?.state !== "released" && (
        <button type="button" className="btn btn--ghost btn--block" onClick={() => setPayAgain(true)}>
          Pay this link again
        </button>
      )}
      {embed && !open && !showPay && onClose && (
        <button type="button" className="btn btn--ghost btn--block" onClick={onClose}>
          Close
        </button>
      )}

      {notice}
      {record?.counts && <SellerRecordCard address={link.destination} record={record} compact={embed} />}
    </div>
  );
}

function TxLink({ hash }: { hash: string }) {
  return (
    <a href={explorerUrl(hash)} target="_blank" rel="noopener noreferrer" className="stage__link">
      View transaction <ExternalIcon />
    </a>
  );
}
