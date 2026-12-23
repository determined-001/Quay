import Link from "next/link";
import type { PublicSellerRecord, SellerRecordKind } from "../../lib/api";

export interface SellerRecordCardProps {
  address: string;
  record: Pick<PublicSellerRecord, "counts" | "firstSeenAt">;
  compact?: boolean;
  /** Off where the page already prints the note in full. */
  note?: boolean;
}

/** Each row reads as one sentence: the words around the count. */
const ROWS: readonly { kind: SellerRecordKind; words: (n: number) => [string, string] }[] = [
  { kind: "paid", words: (n) => ["Paid ", n === 1 ? " time" : " times"] },
  { kind: "accepted", words: () => ["Accepted ", ""] },
  { kind: "refunded", words: () => ["Refunded ", ""] },
  { kind: "reclaimed", words: (n) => [`Reclaimed by ${n === 1 ? "buyer" : "buyers"} `, ""] },
  { kind: "released", words: () => ["Released ", ""] },
];

function sinceDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-GB", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

/** A seller's counts from the `quay-protect` contract: facts only, no grading. */
export function SellerRecordCard({ address, record, compact = false, note = true }: SellerRecordCardProps) {
  const since = sinceDate(record.firstSeenAt);
  const page = `/s/${encodeURIComponent(address)}`;

  return (
    <section
      className={compact ? "seller-record seller-record--compact" : "seller-record"}
      aria-label="This seller's record with protected payments"
    >
      <p className="seller-record__title">This seller&apos;s record with protected payments</p>
      <ul>
        {ROWS.map(({ kind, words }) => {
          const count = record.counts[kind];
          const [before, after] = words(count);
          return (
            <li key={kind}>
              <Link
                href={`${page}?show=${kind}`}
                className="receipt-row explorer-link"
                aria-label={`${before}${count}${after}: see the ${count} ${count === 1 ? "transaction" : "transactions"}`}
              >
                <span>
                  {before}
                  <span className="mono">{count}</span>
                  {after}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {note && (
        <p className="muted seller-record__note">
          {since ? `Counted from the contract on Stellar since ${since}. ` : ""}
          These are counts of on-chain facts, not a rating. They include only payments made through this
          seller&apos;s Quay links, and a seller who pays their own links can still raise them.{" "}
          <Link href={`${page}#how-counted`} className="explorer-link">
            How this is counted
          </Link>
        </p>
      )}
    </section>
  );
}
