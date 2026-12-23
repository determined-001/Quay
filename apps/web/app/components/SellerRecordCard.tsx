import Link from "next/link";

export interface SellerRecordCounts {
  paid: number;
  accepted: number;
  refunded: number;
  reclaimed: number;
  released: number;
  firstEventAt?: number | string | null;
}

export interface SellerRecordCardProps {
  address: string;
  record: SellerRecordCounts;
  compact?: boolean;
  methodHref?: string;
}

type RecordRowKey = "paid" | "accepted" | "refunded" | "reclaimed" | "released";

function rowLabel(key: RecordRowKey, count: number): string {
  switch (key) {
    case "paid":
      return count === 1 ? "Paid 1 time" : `Paid ${count} times`;
    case "accepted":
      return `Accepted ${count}`;
    case "refunded":
      return `Refunded ${count}`;
    case "reclaimed":
      return count === 1 ? "Reclaimed by buyer 1" : `Reclaimed by buyers ${count}`;
    case "released":
      return `Released ${count}`;
  }
}

function rowAriaLabel(label: string, count: number): string {
  return count === 1
    ? `${label}: see the 1 transaction`
    : `${label}: see the ${count} transactions`;
}

function formatSinceDate(value?: number | string | null): string | null {
  if (value === null || value === undefined || value === "") return null;
  const date = typeof value === "number" ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

const ROW_KEYS: readonly RecordRowKey[] = ["paid", "accepted", "refunded", "reclaimed", "released"];

/**
 * Displays a seller's factual counts from the `quay-protect` contract.
 * Intentionally contains no percentages, ratings, stars, or grading colors.
 */
export function SellerRecordCard({
  address,
  record,
  compact = false,
  methodHref = "/docs/seller-record-method",
}: SellerRecordCardProps) {
  const since = formatSinceDate(record.firstEventAt);

  return (
    <section
      className="pay-choice"
      aria-label="This seller's record with protected payments"
      style={{ textAlign: "left", marginTop: compact ? 8 : 12 }}
    >
      <p style={{ margin: "0 0 8px", fontWeight: 600 }}>
        This seller&apos;s record with protected payments
      </p>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {ROW_KEYS.map((key) => {
          const count = record[key];
          const label = rowLabel(key, count);
          const href = `/s/${encodeURIComponent(address)}?show=${key}`;
          return (
            <li key={key} className="receipt-row" style={{ padding: compact ? "4px 0" : "6px 0" }}>
              <Link
                href={href}
                aria-label={rowAriaLabel(label, count)}
                className="explorer-link"
                style={{ display: "flex", justifyContent: "space-between", width: "100%" }}
              >
                <span>{label}</span>
                <span className="mono" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {count}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="muted" style={{ margin: "8px 0 0", fontSize: 12 }}>
        {since ? `Counted from the contract on Stellar since ${since}. ` : ""}
        These are counts of on-chain facts, not a rating. They include only payments made through
        this seller&apos;s Quay links, and a seller who pays their own links can still raise them.{" "}
        <a href={methodHref} className="explorer-link">
          How this is counted
        </a>
      </p>
    </section>
  );
}
