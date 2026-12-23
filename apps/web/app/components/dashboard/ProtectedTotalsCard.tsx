"use client";

import type { ProtectedTotals } from "../../../lib/dashboard-metrics";

export type ProtectedTotalsFilterTarget = "held" | "accepted" | "refunded" | "reclaimed";

export interface ProtectedTotalsCardProps {
  enabled: boolean;
  totals: ProtectedTotals;
  onSelectFilter?: (filter: ProtectedTotalsFilterTarget) => void;
}

function formatDate(unixSecs: number): string {
  return new Date(unixSecs * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function ProtectedTotalsCard({ enabled, totals, onSelectFilter }: ProtectedTotalsCardProps) {
  if (!enabled || !totals.hasProtectedLink) return null;

  return (
    <section className="card" aria-label="Protected payments">
      <div className="eyebrow">Protected payments</div>
      <div className="stats" style={{ marginTop: 12 }}>
        <button
          type="button"
          className="stat"
          style={{ textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer" }}
          onClick={() => onSelectFilter?.("held")}
        >
          <span className="figure figure--md mono">{totals.heldAmount} USDC</span>
          <span className="muted">Held, waiting for you to accept</span>
          <span className="muted" style={{ fontSize: 12 }}>
            {totals.heldCount === 1 ? "1 order" : `${totals.heldCount} orders`}
          </span>
        </button>

        <button
          type="button"
          className="stat"
          style={{ textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer" }}
          onClick={() => onSelectFilter?.("accepted")}
        >
          <span className="figure figure--md mono">{totals.acceptedAmount} USDC</span>
          <span className="muted">Accepted, to be released to you</span>
          {totals.soonestReleaseAt !== null && (
            <span className="muted" style={{ fontSize: 12 }}>
              next on {formatDate(totals.soonestReleaseAt)}
            </span>
          )}
        </button>

        <button
          type="button"
          className="stat"
          style={{ textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer" }}
          onClick={() => onSelectFilter?.("refunded")}
        >
          <span className="figure figure--md mono">{totals.refundedAmount} USDC</span>
          <span className="muted">Refunded to buyers</span>
        </button>

        <button
          type="button"
          className="stat"
          style={{ textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer" }}
          onClick={() => onSelectFilter?.("reclaimed")}
        >
          <span className="figure figure--md mono">{totals.reclaimedAmount} USDC</span>
          <span className="muted">Taken back by buyers</span>
        </button>
      </div>

      {totals.nearDeadlineCount > 0 && (
        <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--amber, #e8b84b)" }}>
          {totals.nearDeadlineCount === 1
            ? "1 order needs accepting within a day."
            : `${totals.nearDeadlineCount} orders need accepting within a day.`}
        </p>
      )}

      <p className="fine" style={{ margin: "10px 0 0" }}>
        Held money is in the contract on Stellar, not in your wallet and not with Quay.
      </p>
    </section>
  );
}
