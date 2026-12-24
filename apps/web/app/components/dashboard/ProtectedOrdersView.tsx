"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  byUrgency,
  matchesProtectedFilter,
  PROTECTED_FILTER_LABEL,
  PROTECTED_FILTERS,
  protectedFilterCounts,
  type ProtectedFilter,
  type ProtectedOrderRowState,
} from "../../../lib/dashboard-metrics";
import { formatAmount } from "../../../lib/format-amount";
import { Countdown } from "../Countdown";

export interface ProtectedOrderListItem {
  orderId: string;
  linkId: string;
  title: string;
  amount: string;
  remaining: string;
  assetCode?: string;
  state: ProtectedOrderRowState;
  /** Ledger unix seconds. */
  acceptDeadline: number;
  /** Ledger unix seconds. */
  releaseAt?: number | null;
  /** Ledger unix seconds. */
  closedAt?: number | null;
  duplicate?: boolean;
  nearDeadline?: boolean;
}

export interface ProtectedOrdersViewProps {
  orders: ReadonlyArray<ProtectedOrderListItem>;
  /** Current ledger time in unix seconds. */
  nowSecs: number;
  onAccept?: (order: ProtectedOrderListItem) => void;
  onRefund?: (order: ProtectedOrderListItem) => void;
  onRelease?: (order: ProtectedOrderListItem) => void;
}

function badgeClass(state: ProtectedOrderRowState): string {
  if (state === "held") return "badge badge--wait";
  if (state === "released") return "badge badge--ok";
  return "badge";
}

function formatDate(secs: number): string {
  return new Date(secs * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function ProtectedOrdersView({
  orders,
  nowSecs,
  onAccept,
  onRefund,
  onRelease,
}: ProtectedOrdersViewProps) {
  const [filter, setFilter] = useState<ProtectedFilter>("all");
  const counts = useMemo(() => protectedFilterCounts(orders), [orders]);
  const visible = useMemo(
    () => byUrgency(orders.filter((o) => matchesProtectedFilter(o, filter))),
    [orders, filter],
  );

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">Protected payments</h1>
          <p className="page-sub">The contract holds each payment. Accept it in time, then collect it.</p>
        </div>
      </div>

      <div className="filters" role="group" aria-label="Filter protected orders">
        {PROTECTED_FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            className={`filter${filter === f ? " filter--on" : ""}`}
            onClick={() => setFilter(f)}
          >
            {PROTECTED_FILTER_LABEL[f]} <span className="mono">{counts[f]}</span>
          </button>
        ))}
      </div>

      <div className="card card--flush">
        {visible.length === 0 ? (
          <p className="muted" style={{ padding: 16, margin: 0 }}>
            No protected orders match this filter.
          </p>
        ) : (
          <ul className="plist plist--orders">
            {visible.map((order) => {
              const asset = order.assetCode ?? "USDC";
              const open = order.state === "held" || order.state === "accepted";
              const missed = nowSecs > order.acceptDeadline;
              const canRelease =
                order.state === "accepted" &&
                typeof order.releaseAt === "number" &&
                nowSecs >= order.releaseAt;
              return (
                <li key={order.orderId} className="prow">
                  <div className="prow__main">
                    <Link href={`/links/${order.linkId}`} className="prow__title">
                      {order.title}
                    </Link>
                    {order.duplicate ? (
                      <span className="prow__sub">
                        This link was already paid. Refund this one, or the buyer can take it back after{" "}
                        {formatDate(order.acceptDeadline)}.
                      </span>
                    ) : order.state === "held" ? (
                      <Countdown label="Accept within" deadline={order.acceptDeadline} elapsedWhen="after" />
                    ) : order.state === "accepted" && order.releaseAt && !canRelease ? (
                      <Countdown label="Collect in" deadline={order.releaseAt} elapsedWhen="at" />
                    ) : order.closedAt ? (
                      <span className="prow__sub">Ended {formatDate(order.closedAt)}</span>
                    ) : null}
                  </div>
                  <div className="prow__amount mono">
                    <span className="prow__amt">
                      {formatAmount(order.amount)} {asset}
                    </span>
                    {open && order.remaining !== order.amount && (
                      <span className="prow__fiat">
                        {formatAmount(order.remaining)} {asset} left
                      </span>
                    )}
                  </div>
                  <div className="prow__status">
                    <span className={badgeClass(order.state)}>{PROTECTED_FILTER_LABEL[order.state]}</span>
                    {order.duplicate && <span className="badge badge--wait">Duplicate payment</span>}
                    {order.state === "held" && order.nearDeadline && (
                      <span className="badge badge--wait">Deadline soon</span>
                    )}
                  </div>
                  <div className="prow__actions">
                    {open && onRefund && (
                      <button type="button" className="btn btn--ghost btn--sm" onClick={() => onRefund(order)}>
                        Refund
                      </button>
                    )}
                    {order.state === "held" && !order.duplicate && !missed && onAccept && (
                      <button type="button" className="btn btn--primary btn--sm" onClick={() => onAccept(order)}>
                        Accept
                      </button>
                    )}
                    {canRelease && onRelease && (
                      <button type="button" className="btn btn--primary btn--sm" onClick={() => onRelease(order)}>
                        Collect
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
