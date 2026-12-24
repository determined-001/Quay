"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { LinkRefundSummary } from "@checkout/core";
import {
  api,
  CheckoutError,
  type WebhookDelivery,
  type PaymentLink,
  type OfframpPollStatus,
  type Refund,
  type RefundPayment,
} from "../../../lib/api";
import { hasRefundableAmount } from "../../../lib/refunds";
import { TimelineClient, PendingTransferAction } from "./TimelineClient";
import SessionGate from "../../components/SessionGate";
import NetworkChip from "../../components/NetworkChip";
import RefundSheet from "../../components/RefundSheet";
import AcceptSheet from "../../components/AcceptSheet";
import { protectionOf } from "../../../lib/protected-actions";
import { protectedPaymentsEnabled } from "../../../lib/protected-payments";
import { serverNow } from "../../../lib/api";
import { REFUNDS_ENABLED } from "../../components/dashboard/config";
import { addressUrl, explorerUrl } from "../../../lib/explorer";
import { RefundBadge } from "../../components/dashboard/PaymentsView";

export interface TimelineEvent {
  id: string;
  time: number;
  type:
    | "created"
    | "paid"
    | "underpaid"
    | "expired"
    | "cancelled"
    | "offramp_pending"
    | "offramp_settled"
    | "offramp_failed"
    | "refund_sent"
    | "refund_confirmed"
    | "refund_failed"
    | "protected_held"
    | "protected_accepted"
    | "protected_refunded"
    | "protected_reclaimed"
    | "protected_confirmed"
    | "protected_released"
    | "webhook_attempt";
  label: string;
  detail?: string;
  meta?: Record<string, string | null>;
  pollStatus?: OfframpPollStatus | null;
}

export type ProtectedEventKind =
  | "held"
  | "accepted"
  | "refunded"
  | "reclaimed"
  | "confirmed"
  | "released";

export interface ProtectedTimelineEvent {
  id: string;
  kind: ProtectedEventKind;
  /** Ledger close time in unix seconds or epoch ms. */
  ledgerCloseTime: number;
  txHash: string;
  amount?: string | null;
  assetCode?: string | null;
  /** True when a refund closes the order in full (uses `dot--settled`). */
  fullyRefunded?: boolean;
}

const PROTECTED_EVENT_TYPES: Record<ProtectedEventKind, TimelineEvent["type"]> = {
  held: "protected_held",
  accepted: "protected_accepted",
  refunded: "protected_refunded",
  reclaimed: "protected_reclaimed",
  confirmed: "protected_confirmed",
  released: "protected_released",
};

function protectedEventLabel(ev: ProtectedTimelineEvent): string {
  switch (ev.kind) {
    case "held":
      return "Buyer's payment held by the contract";
    case "accepted":
      return "Accepted by you";
    case "refunded":
      return `Refunded ${ev.amount ?? "0"} ${ev.assetCode ?? "USDC"}`;
    case "reclaimed":
      return "Taken back by the buyer";
    case "confirmed":
      return "Confirmed by the buyer";
    case "released":
      return "Released to you";
  }
}

export function buildTimeline(
  link: PaymentLink,
  deliveries: WebhookDelivery[],
  offrampPoll?: OfframpPollStatus | null,
  refunds: Refund[] = [],
  protectedEvents: ProtectedTimelineEvent[] = [],
): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const hasProtectedHeld = protectedEvents.some((ev) => ev.kind === "held");

  // Created
  events.push({
    id: "created",
    time: link.createdAt,
    type: "created",
    label: "Link created",
    meta: { title: link.title, amount: `${link.amount} ${link.asset.code}` },
  });

  // Paid / underpaid
  // For a protected link, the generic `paid` event and `protected_held` describe
  // the same transaction; drop the generic one when `protected_held` exists.
  if (link.txHash && link.paidAmount && !hasProtectedHeld) {
    events.push({
      id: "paid",
      time: link.updatedAt,
      type: link.status === "underpaid" ? "underpaid" : "paid",
      label: link.status === "underpaid" ? "Underpaid" : "Payment received",
      detail: link.txHash,
      meta: {
        payer: link.payer,
        amount: `${link.paidAmount} ${link.asset.code}`,
      },
    });
  }

  // Protected-order contract events (issue 5.66).
  for (const pev of protectedEvents) {
    const timeMs = pev.ledgerCloseTime < 1e12 ? pev.ledgerCloseTime * 1000 : pev.ledgerCloseTime;
    const meta: Record<string, string | null> = {};
    if (pev.kind === "refunded") {
      meta.amount = `${pev.amount ?? "0"} ${pev.assetCode ?? link.asset.code}`;
      if (pev.fullyRefunded) meta.fullyRefunded = "true";
    }
    events.push({
      id: `protected_${pev.id}`,
      time: timeMs,
      type: PROTECTED_EVENT_TYPES[pev.kind],
      label: protectedEventLabel(pev),
      detail: pev.txHash,
      meta: Object.keys(meta).length > 0 ? meta : undefined,
    });
  }

  // Off-ramp stages
  if (link.offrampJobId && link.offrampStatus) {
    const offrampDeliveries = deliveries.filter((d) => d.event.startsWith("offramp."));
    const firstOfframp = offrampDeliveries[0];

    events.push({
      id: "offramp_quoted",
      time: firstOfframp?.createdAt ?? link.updatedAt,
      type: "offramp_pending",
      label: link.offrampStatus === "awaiting_transfer" ? "Awaiting seller transfer" : "Off-ramp initiated",
      detail: link.offrampTargetCurrency ? `Cash-out to ${link.offrampTargetCurrency}` : undefined,
      pollStatus: link.status === "offramp_pending" ? offrampPoll : null,
    });

    if (link.offrampStatus === "pending") {
      events.push({
        id: "offramp_processing",
        time: link.updatedAt,
        type: "offramp_pending",
        label: "Anchor processing payment",
        detail: link.offrampTargetCurrency ? `Processing payout to ${link.offrampTargetCurrency}` : undefined,
      });
    } else if (link.offrampStatus === "settled") {
      events.push({
        id: "offramp_settled",
        time: link.updatedAt,
        type: "offramp_settled",
        label: "Off-ramp settled",
        detail: `Settled in ${link.offrampTargetCurrency}`,
      });
    } else if (link.offrampStatus === "failed") {
      events.push({
        id: "offramp_failed",
        time: link.updatedAt,
        type: "offramp_failed",
        label: "Off-ramp failed",
      });
    }
  }

  // Refunds (issue 5.45). One event per refund, for the state it is in now: a
  // refund records when it last changed, not a time for each step. A
  // `prepared` refund was never sent, so it has no event.
  for (const refund of refunds) {
    if (refund.status === "prepared") continue;
    const [type, label] =
      refund.status === "submitted"
        ? (["refund_sent", "Refund sent"] as const)
        : refund.status === "confirmed"
          ? (["refund_confirmed", "Refund confirmed"] as const)
          : (["refund_failed", "Refund failed"] as const);
    events.push({
      id: `refund_${refund.id}`,
      time: refund.updatedAt,
      type,
      label,
      detail: refund.txHash ?? undefined,
      meta: { amount: `${refund.amount} ${refund.asset.code}` },
    });
  }

  // Webhook delivery attempts
  for (const d of deliveries) {
    events.push({
      id: `wh_${d.createdAt}_${d.event}`,
      time: d.createdAt,
      type: "webhook_attempt",
      label: `Webhook: ${d.event}`,
      detail: d.ok ? `HTTP ${d.statusCode}` : d.error ?? `HTTP ${d.statusCode}`,
      meta: { ok: d.ok ? "✓" : "✗" },
    });
  }

  // Terminal link statuses without an offramp stage
  if (link.status === "expired") {
    events.push({
      id: "expired",
      time: link.expiresAt ?? link.updatedAt,
      type: "expired",
      label: "Link expired",
    });
  } else if (link.status === "cancelled") {
    events.push({
      id: "cancelled",
      time: link.updatedAt,
      type: "cancelled",
      label: "Cancelled",
    });
  }

  return events.sort((a, b) => a.time - b.time);
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function EventDot({ type, fullyRefunded }: { type: TimelineEvent["type"]; fullyRefunded?: boolean }) {
  const cls =
    type === "created"
      ? "dot--created"
      : type === "paid"
        ? "dot--paid"
        : type === "underpaid"
          ? "dot--underpaid"
          : type === "webhook_attempt"
            ? "dot--webhook"
            : type === "offramp_settled" ||
                type === "refund_confirmed" ||
                type === "protected_confirmed" ||
                type === "protected_released" ||
                (type === "protected_refunded" && fullyRefunded)
              ? "dot--settled"
              : type === "offramp_failed" ||
                  type === "refund_failed" ||
                  type === "protected_reclaimed" ||
                  type === "expired" ||
                  type === "cancelled"
                ? "dot--failed"
                : "dot--pending";
  return <span className={`tl-dot ${cls}`} />;
}

function RetryOnAuth({ onAuth }: { onAuth: () => void }) {
  useEffect(() => {
    onAuth();
  }, [onAuth]);

  return (
    <main className="shell shell--narrow">
      <div className="panel" style={{ textAlign: "center" }}>
        <p className="muted">Loading link details…</p>
      </div>
    </main>
  );
}

type DetailState =
  | { status: "loading" }
  | { status: "unauthorized" }
  | { status: "not_found" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      link: PaymentLink;
      deliveries: WebhookDelivery[];
      offrampPoll?: OfframpPollStatus | null;
      /** Refunds of the link's payments, oldest first, and their totals (issue 5.45). */
      refunds?: Refund[];
      refundSummary?: LinkRefundSummary | null;
      payments?: RefundPayment[];
      protectedEvents?: ProtectedTimelineEvent[];
    };

export function LinkDetailClient({ id }: { id: string }) {
  const [state, setState] = useState<DetailState>({ status: "loading" });
  const [refundOpen, setRefundOpen] = useState(false);
  const [acceptOpen, setAcceptOpen] = useState(false);

  const loadDetail = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const detail = await api.getDetail(id);
      setState({
        status: "ready",
        link: detail.link,
        deliveries: detail.deliveries,
        offrampPoll: detail.offrampPoll,
        refunds: detail.refunds,
        refundSummary: detail.refundSummary,
        payments: detail.payments,
        protectedEvents: detail.protectedEvents,
      });
    } catch (err) {
      if (err instanceof CheckoutError && err.status === 401) {
        setState({ status: "unauthorized" });
      } else if (err instanceof CheckoutError && err.status === 404) {
        setState({ status: "not_found" });
      } else {
        const msg = err instanceof Error ? err.message : "Failed to load link details";
        setState({ status: "error", message: msg });
      }
    }
  }, [id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  if (state.status === "loading") {
    return (
      <main className="shell shell--narrow">
        <div className="panel" style={{ textAlign: "center" }}>
          <p className="muted">Loading link details…</p>
        </div>
      </main>
    );
  }

  if (state.status === "unauthorized") {
    return (
      <SessionGate>
        <RetryOnAuth onAuth={loadDetail} />
      </SessionGate>
    );
  }

  if (state.status === "not_found") {
    return (
      <main className="shell shell--narrow">
        <div className="panel" style={{ textAlign: "center" }}>
          <p className="title">Link not found</p>
          <p className="muted">This link may have been removed, or the ID is wrong.</p>
          <Link className="linkbtn" href="/dashboard">
            Back to dashboard
          </Link>
        </div>
      </main>
    );
  }

  if (state.status === "error") {
    return (
      <main className="shell shell--narrow">
        <div className="panel" style={{ textAlign: "center" }}>
          <p className="title">Failed to load link details</p>
          <p className="muted">{state.message}</p>
          <button className="btn btn--primary" onClick={loadDetail} style={{ marginTop: 12 }}>
            Retry
          </button>
        </div>
      </main>
    );
  }

  const { link, deliveries, offrampPoll, refunds, refundSummary, payments } = state;

  const events = buildTimeline(link, deliveries, offrampPoll, refunds, state.protectedEvents);
  const canRefund = REFUNDS_ENABLED && hasRefundableAmount(link, refundSummary);
  const protection = protectedPaymentsEnabled() ? protectionOf(link) : null;
  const order = protection?.orders[0];
  const canAccept = order?.state === "held" && serverNow() <= order.acceptDeadline;

  return (
    <main className="shell">
      <header className="masthead">
        <Link href="/dashboard" className="linkbtn" style={{ fontSize: 13 }}>
          ← Back to dashboard
        </Link>
        <span className="masthead__right">
          {/* Which chain this link settles on (issue 5.43). */}
          <NetworkChip />
          <span className="net mono">{link.asset.code}</span>
        </span>
      </header>

      {/* Header card */}
      <section className="panel tl-header">
        <div className="tl-header-row">
          <div>
            <h2 className="tl-title">{link.title}</h2>
            <span className="tl-ref mono">{link.reference}</span>
          </div>
          <div className="tl-header-right">
            <span className={`pill pill--${link.status}`}>
              {link.status.replace("offramp_", "off-ramp ").replace("_", " ")}
            </span>
            <RefundBadge summary={refundSummary} />
            {canAccept && (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                style={{ marginTop: 10 }}
                onClick={() => setAcceptOpen(true)}
              >
                Accept order
              </button>
            )}
            {canRefund && (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                style={{ marginTop: 10 }}
                onClick={() => setRefundOpen(true)}
              >
                Refund
              </button>
            )}
            <div className="tl-amount mono">
              {link.amount} {link.asset.code}
            </div>
          </div>
        </div>
        {link.paidAmount && (
          <div className="tl-paid-row">
            <span className="muted">Paid: </span>
            <span className="mono">
              {link.paidAmount} {link.asset.code}
            </span>
          </div>
        )}
        {link.status === "offramp_pending" &&
          link.offrampStatus === "awaiting_transfer" &&
          (process.env.NEXT_PUBLIC_OFFRAMP_MODE ?? "mock") !== "mock" && (
            <div style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
              <PendingTransferAction linkId={link.id} />
            </div>
          )}
      </section>

      {/* Timeline */}
      <section className="panel">
        <h2>Timeline</h2>
        <div className="tl-timeline">
          {events.map((ev, i) => (
            <div key={ev.id} className="tl-event">
              <div className="tl-event-line">
                <EventDot type={ev.type} fullyRefunded={ev.meta?.fullyRefunded === "true"} />
                {i < events.length - 1 && <div className="tl-line" />}
              </div>
              <div className="tl-event-body">
                <div className="tl-event-header">
                  <span className="tl-event-label">{ev.label}</span>
                  {ev.meta?.ok && (
                    <span className={ev.meta.ok === "✓" ? "tl-ok" : "tl-fail"}>
                      {ev.meta.ok}
                    </span>
                  )}
                </div>
                <div className="tl-event-time">{formatTime(ev.time)}</div>
                {ev.detail && (
                  <div className="tl-event-detail">
                    {ev.type === "paid" ||
                    ev.type === "underpaid" ||
                    ev.type === "refund_sent" ||
                    ev.type === "refund_confirmed" ||
                    ev.type === "refund_failed" ||
                    ev.type === "protected_held" ||
                    ev.type === "protected_accepted" ||
                    ev.type === "protected_refunded" ||
                    ev.type === "protected_reclaimed" ||
                    ev.type === "protected_confirmed" ||
                    ev.type === "protected_released" ? (
                      <a
                        href={explorerUrl(ev.detail)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mono explorer-link"
                      >
                        {ev.detail.slice(0, 16)}…{ev.detail.slice(-8)}
                      </a>
                    ) : (
                      <span className="mono muted">{ev.detail}</span>
                    )}
                  </div>
                )}
                {ev.pollStatus && (
                  <div className="tl-event-detail">
                    <span className="muted" style={{ color: "var(--amber, #e8b84b)" }}>
                      Last check failed: {ev.pollStatus.message}
                    </span>
                    {ev.pollStatus.reason === "anchor_auth_required" && (
                      <div style={{ marginTop: 6 }}>
                        <Link
                          href="/settings"
                          className="linkbtn"
                          style={{ fontSize: 12, padding: "2px 8px" }}
                        >
                          Reconnect anchor in settings →
                        </Link>
                      </div>
                    )}
                  </div>
                )}
                {ev.meta?.payer && (
                  <div className="tl-event-detail">
                    <span className="muted">Payer: </span>
                    <a
                      href={addressUrl(ev.meta.payer)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mono explorer-link"
                    >
                      {ev.meta.payer.slice(0, 8)}…{ev.meta.payer.slice(-6)}
                    </a>
                  </div>
                )}
                {ev.meta?.amount && (
                  <div className="tl-event-detail">
                    <span className="mono">{ev.meta.amount}</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Raw data section for debugging / advanced users */}
      <section className="panel">
        <h2>Details</h2>
        <dl className="tl-details">
          <div className="tl-dt-row">
            <dt>ID</dt>
            <dd className="mono">{link.id}</dd>
          </div>
          <div className="tl-dt-row">
            <dt>Reference</dt>
            <dd className="mono">{link.reference}</dd>
          </div>
          <div className="tl-dt-row">
            <dt>Destination</dt>
            <dd className="mono">
              <a
                href={addressUrl(link.destination)}
                target="_blank"
                rel="noopener noreferrer"
                className="explorer-link"
              >
                {link.destination}
              </a>
            </dd>
          </div>
          {link.txHash && (
            <div className="tl-dt-row">
              <dt>Transaction</dt>
              <dd className="mono">
                <a
                  href={explorerUrl(link.txHash)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="explorer-link"
                >
                  {link.txHash}
                </a>
              </dd>
            </div>
          )}
          {link.payer && (
            <div className="tl-dt-row">
              <dt>Payer</dt>
              <dd className="mono">{link.payer}</dd>
            </div>
          )}
          {link.offrampJobId && (
            <div className="tl-dt-row">
              <dt>Off-ramp Job ID</dt>
              <dd className="mono">{link.offrampJobId}</dd>
            </div>
          )}
          {link.expiresAt && (
            <div className="tl-dt-row">
              <dt>Expires</dt>
              <dd>{formatTime(link.expiresAt)}</dd>
            </div>
          )}
          <div className="tl-dt-row">
            <dt>Created</dt>
            <dd>{formatTime(link.createdAt)}</dd>
          </div>
          <div className="tl-dt-row">
            <dt>Updated</dt>
            <dd>{formatTime(link.updatedAt)}</dd>
          </div>
        </dl>
      </section>

      {/* Purchase receipt link (public, no auth) */}
      <section className="panel">
        <h2>Receipt</h2>
        <p className="muted" style={{ fontSize: 13, marginBottom: 12 }}>
          Share this with the buyer as proof of payment. It opens once the link has been paid.
        </p>
        <TimelineClient linkId={link.id} reference={link.reference} />
      </section>

      {acceptOpen && protection && order && (
        <AcceptSheet
          linkId={link.id}
          seller={link.destination}
          amount={order.remaining}
          protection={protection}
          onClose={() => {
            setAcceptOpen(false);
            void loadDetail();
          }}
        />
      )}
      {REFUNDS_ENABLED && refundOpen && (
        <RefundSheet
          linkId={link.id}
          linkDestination={link.destination}
          asset={link.asset}
          payments={payments}
          onClose={() => {
            setRefundOpen(false);
            void loadDetail();
          }}
        />
      )}
    </main>
  );
}
