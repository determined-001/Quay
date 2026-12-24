"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import { CopyText } from "../../s/[address]/RecordSections";

/** What strangers can see about this seller, and the one choice they have over it. */
export default function PublicRecordCard({ address }: { address: string }) {
  const [listed, setListed] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
    let live = true;
    api
      .getSellerSettings()
      .then((s) => live && setListed(s.showTransactions))
      .catch(() => live && setError("Couldn't load this setting. Reload the page to try again."));
    return () => {
      live = false;
    };
  }, []);

  async function change(next: boolean) {
    setSaving(true);
    setError(null);
    setListed(next);
    try {
      await api.saveSellerSettings({ showTransactions: next });
    } catch {
      setListed(!next);
      setError("Couldn't save that. Nothing changed; try again.");
    } finally {
      setSaving(false);
    }
  }

  const page = `${origin}/s/${address}`;
  const snippet = `<a href="${page}"><img src="${page}/badge.svg" alt="Quay seller record" height="28"></a>`;

  return (
    <section className="card" aria-labelledby="record-h">
      <h2 id="record-h">Your public record</h2>
      <p className="card__hint">
        Buyers see how many protected orders you accepted, refunded and completed. They see totals only, unless
        you list the transactions too.
      </p>
      <label className="protect-option__toggle">
        <input
          type="checkbox"
          checked={listed ?? false}
          disabled={listed === null || saving}
          onChange={(e) => void change(e.target.checked)}
        />
        List each transaction on my page
      </label>
      <p className="card__hint">
        With this off, Quay doesn&apos;t list them. They are still on Stellar&apos;s public ledger, like every payment.
      </p>
      {error && (
        <p className="error-banner__text" role="alert">
          {error}
        </p>
      )}
      <p className="card__hint">
        <Link href={`/s/${address}`} className="explorer-link">
          See your page
        </Link>
      </p>
      <details className="record-badge">
        <summary>Show it on your own site</summary>
        <pre className="seller-record__snippet">{snippet}</pre>
        <CopyText text={snippet} label="Copy snippet" />
      </details>
    </section>
  );
}
