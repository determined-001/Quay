import Link from "next/link";
import type { PublicSellerRecord, SellerRecordKind } from "../../lib/api";

export interface SellerRecordCardProps {
  address: string;
  record: Pick<PublicSellerRecord, "counts" | "firstSeenAt">;
  compact?: boolean;
}

const ROWS: readonly { kind: SellerRecordKind; label: (n: number) => string }[] = [
  { kind: "paid", label: (n) => `Paid ${n} ${n === 1 ? "time" : "times"}` },
  { kind: "accepted", label: (n) => `Accepted ${n}` },
  { kind: "refunded", label: (n) => `Refunded ${n}` },
  { kind: "reclaimed", label: (n) => `Reclaimed by ${n === 1 ? "buyer" : "buyers"} ${n}` },
  { kind: "released", label: (n) => `Released ${n}` },
];

function sinceDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-GB", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

/** A seller's counts from the `quay-protect` contract: facts only, no grading. */
export function SellerRecordCard({ address, record, compact = false }: SellerRecordCardProps) {
  const since = sinceDate(record.firstSeenAt);
  const page = `/s/${encodeURIComponent(address)}`;

  return (
    <section
      className={compact ? "seller-record seller-record--compact" : "seller-record"}
      aria-label="This seller's record with protected payments"
    >
      <p className="seller-record__title">This seller&apos;s record with protected payments</p>
      <ul>
        {ROWS.map(({ kind, label }) => {
          const count = record.counts[kind];
          const text = label(count);
          return (
            <li key={kind}>
              <Link
                href={`${page}?show=${kind}`}
                className="receipt-row explorer-link"
                aria-label={`${text}: see the ${count} ${count === 1 ? "transaction" : "transactions"}`}
              >
                <span>{text}</span>
                <span className="mono">{count}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="muted seller-record__note">
        {since ? `Counted from the contract on Stellar since ${since}. ` : ""}
        These are counts of on-chain facts, not a rating. They include only payments made through this
        seller&apos;s Quay links, and a seller who pays their own links can still raise them.{" "}
        <Link href={`${page}#how-counted`} className="explorer-link">
          How this is counted
        </Link>
      </p>
    </section>
  );
}
