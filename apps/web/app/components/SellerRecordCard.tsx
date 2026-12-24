import Link from "next/link";
import type { PublicSellerRecord, SellerRecordKind } from "../../lib/api";

export interface SellerRecordCardProps {
  address: string;
  record: Pick<PublicSellerRecord, "counts" | "firstSeenAt" | "transactionsPublic">;
  compact?: boolean;
  /** Off where the page already prints the note in full. */
  note?: boolean;
}

type Counts = PublicSellerRecord["counts"];

/**
 * Each row reads as one sentence: the words around the count. Money the seller received is split
 * in two, because a buyer saying "it arrived" and a timer running out are different facts.
 */
const ROWS: readonly {
  id: string;
  kind: SellerRecordKind;
  count: (c: Counts) => number;
  words: (n: number) => [string, string];
}[] = [
  { id: "paid", kind: "paid", count: (c) => c.paid, words: (n) => ["Paid ", n === 1 ? " time" : " times"] },
  { id: "accepted", kind: "accepted", count: (c) => c.accepted, words: () => ["Accepted ", ""] },
  {
    id: "confirmed",
    kind: "released",
    count: (c) => c.confirmedByBuyer,
    words: (n) => [`Confirmed by ${n === 1 ? "buyer" : "buyers"} `, ""],
  },
  {
    id: "timeout",
    kind: "released",
    count: (c) => c.released - c.confirmedByBuyer,
    words: () => ["Collected on timeout ", ""],
  },
  { id: "refunded", kind: "refunded", count: (c) => c.refunded, words: () => ["Refunded ", ""] },
  {
    id: "reclaimed",
    kind: "reclaimed",
    count: (c) => c.reclaimed,
    words: (n) => [`Reclaimed by ${n === 1 ? "buyer" : "buyers"} `, ""],
  },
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
        {ROWS.map(({ id, kind, count: countOf, words }) => {
          const count = countOf(record.counts);
          const [before, after] = words(count);
          if (!record.transactionsPublic) {
            return (
              <li key={id}>
                <p className="receipt-row">
                  <span>
                    {before}
                    <span className="mono">{count}</span>
                    {after}
                  </span>
                </p>
              </li>
            );
          }
          return (
            <li key={id}>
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
