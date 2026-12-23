"use client";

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
  onAccept?: (orderId: string) => void;
  onRefund?: (orderId: string) => void;
  onRelease?: (orderId: string) => void;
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
          <p className="page-sub">Payments held by the contract until you accept them.</p>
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
          <div className="plist">
            {visible.map((order) => {
              const asset = order.assetCode ?? "USDC";
              const canRelease =
                order.state === "accepted" &&
                typeof order.releaseAt === "number" &&
                nowSecs >= order.releaseAt;
              return (
                <div key={order.orderId} className="prow">
                  <div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <strong>{order.title}</strong>
                      <span className={badgeClass(order.state)}>
                        {PROTECTED_FILTER_LABEL[order.state]}
                      </span>
                      {order.duplicate && <span className="badge badge--wait">Duplicate payment</span>}
                      {order.state === "held" && order.nearDeadline && (
                        <span className="badge badge--wait">Deadline soon</span>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                      {order.duplicate ? (
                        <span>
                          This link was already paid. Refund this one, or the buyer can take it back
                          after {formatDate(order.acceptDeadline)}.
                        </span>
                      ) : order.state === "held" ? (
                        <Countdown label="Accept within" deadline={order.acceptDeadline} elapsedWhen="after" />
                      ) : order.state === "accepted" && order.releaseAt ? (
                        <Countdown label="Releases in" deadline={order.releaseAt} elapsedWhen="at" />
                      ) : order.closedAt ? (
                        <span>Ended {formatDate(order.closedAt)}</span>
                      ) : null}
                    </div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div className="mono">
                      {order.amount} {asset}
                    </div>
                    <div className="muted mono" style={{ fontSize: 12 }}>
                      Remaining: {order.remaining} {asset}
                    </div>
                    <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", marginTop: 6 }}>
                      {order.state === "held" && !order.duplicate && onAccept && (
                        <button type="button" className="btn btn--primary btn--sm" onClick={() => onAccept(order.orderId)}>
                          Accept
                        </button>
                      )}
                      {(order.state === "held" || order.state === "accepted") && onRefund && (
                        <button type="button" className="btn btn--ghost btn--sm" onClick={() => onRefund(order.orderId)}>
                          Refund
                        </button>
                      )}
                      {canRelease && onRelease && (
                        <button type="button" className="btn btn--primary btn--sm" onClick={() => onRelease(order.orderId)}>
                          Release to me
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
