"use client";

import { useEffect, useState } from "react";
import { api, type PublicSellerRecord, type SellerRecordEntry, type SellerRecordKind } from "../../../lib/api";
import { explorerUrl } from "../../../lib/explorer";

const SECTIONS: readonly { kind: SellerRecordKind; title: string }[] = [
  { kind: "paid", title: "Paid" },
  { kind: "accepted", title: "Accepted" },
  { kind: "refunded", title: "Refunded" },
  { kind: "reclaimed", title: "Reclaimed by buyers" },
  { kind: "released", title: "Released" },
];

export function CopyText({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn btn--sm btn--ghost"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setCopied(true));
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

/** The snippet a seller pastes into their own site. The badge always links to the full record. */
export function BadgeSnippet({ address }: { address: string }) {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const page = `${origin}/s/${address}`;
  const snippet = `<a href="${page}"><img src="${page}/badge.svg" alt="Quay seller record" height="28"></a>`;

  return (
    <section className="seller-record__section">
      <p className="seller-record__title">Show this on your site</p>
      <pre className="seller-record__snippet">{snippet}</pre>
      <CopyText text={snippet} label="Copy snippet" />
    </section>
  );
}

function Section({
  address,
  kind,
  title,
  count,
  first,
  open,
}: {
  address: string;
  kind: SellerRecordKind;
  title: string;
  count: number;
  first: SellerRecordEntry[];
  open: boolean;
}) {
  const [entries, setEntries] = useState(first);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");

  async function showMore() {
    setState("loading");
    try {
      const page = await api.getSellerRecordPage(address, kind, entries.at(-1)?.eventId);
      setEntries((seen) => [...seen, ...page.events]);
      setState("idle");
    } catch {
      setState("failed");
    }
  }

  return (
    <details id={kind} className="seller-record__section" open={open}>
      <summary>
        {title} <span className="mono">{count}</span>
      </summary>
      {count === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <ul>
          {entries.map((entry) => (
            <li key={entry.eventId} className="receipt-row">
              <span className="muted">
                {new Date(entry.closedAt).toLocaleDateString("en-GB", {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                })}
              </span>
              <a href={explorerUrl(entry.txHash)} target="_blank" rel="noopener noreferrer" className="mono explorer-link">
                {entry.txHash.slice(0, 8)}…{entry.txHash.slice(-8)}
              </a>
            </li>
          ))}
        </ul>
      )}
      {entries.length < count && (
        <button type="button" className="btn btn--sm" onClick={() => void showMore()} disabled={state === "loading"}>
          {state === "loading" ? "Loading…" : "Show more"}
        </button>
      )}
      {state === "failed" && <p className="muted">Could not load more. Try again.</p>}
    </details>
  );
}

export function RecordSections({
  address,
  record,
  show,
}: {
  address: string;
  record: PublicSellerRecord;
  show?: string;
}) {
  useEffect(() => {
    if (show && SECTIONS.some((s) => s.kind === show)) {
      document.getElementById(show)?.scrollIntoView({ block: "start" });
    }
  }, [show]);

  return (
    <>
      {SECTIONS.map(({ kind, title }) => (
        <Section
          // A new ?show= must reopen the right section on client navigation.
          key={`${kind}-${show === kind}`}
          address={address}
          kind={kind}
          title={title}
          count={record.counts[kind]}
          first={record.recent[kind]}
          open={show === kind}
        />
      ))}
    </>
  );
}
