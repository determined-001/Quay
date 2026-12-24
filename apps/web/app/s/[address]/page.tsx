import { StrKey } from "@stellar/stellar-sdk";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Logo from "../../components/Logo";
import NetworkChip from "../../components/NetworkChip";
import { PublicErrorPanel } from "../../components/PublicErrorPanel";
import { SellerRecordCard } from "../../components/SellerRecordCard";
import ThemeToggle from "../../components/ThemeToggle";
import { api, CheckoutError, type PublicSellerRecord } from "../../../lib/api";
import { addressUrl, contractUrl, networkLabel } from "../../../lib/explorer";
import { protectedPaymentsEnabled } from "../../../lib/protected-payments";
import { CopyText, RecordSections } from "./RecordSections";

type Params = Promise<{ address: string }>;

const short = (value: string) => `${value.slice(0, 4)}…${value.slice(-4)}`;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { address } = await params;
  const title = `Seller record for ${short(address)}`;
  if (!protectedPaymentsEnabled() || !StrKey.isValidEd25519PublicKey(address)) return { title };
  try {
    const { counts } = await api.getSellerRecord(address);
    return {
      title,
      description: `Protected payments: paid ${counts.paid}, refunded ${counts.refunded}, reclaimed ${counts.reclaimed}. Counts, not a rating.`,
    };
  } catch {
    return { title };
  }
}

export default async function SellerRecordPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Promise<{ show?: string }>;
}) {
  const { address } = await params;
  const { show } = await searchParams;
  if (!protectedPaymentsEnabled() || !StrKey.isValidEd25519PublicKey(address)) notFound();

  let record: PublicSellerRecord | null = null;
  try {
    record = await api.getSellerRecord(address);
  } catch (err) {
    const isNotFound = err instanceof CheckoutError && (err.code === "not_found" || err.status === 404);
    if (!isNotFound) {
      return (
        <PublicErrorPanel isUnreachable refreshHref={`/s/${address}`} title="Unable to load this seller record" />
      );
    }
  }

  return (
    <main className="shell shell--narrow">
      <header className="masthead">
        <Logo />
        <span className="masthead__right">
          <NetworkChip />
          <ThemeToggle />
        </span>
      </header>
      <div className="panel">
        <h1 className="seller-record__heading">Seller record</h1>
        <p className="mono seller-record__address">{address}</p>
        <p className="seller-record__actions">
          <CopyText text={address} label="Copy address" />
          <a href={addressUrl(address)} target="_blank" rel="noopener noreferrer" className="explorer-link">
            View account
          </a>
        </p>

        {record === null || record.counts.paid === 0 ? (
          <p className="empty">No protected payments for this address yet.</p>
        ) : (
          <>
            <SellerRecordCard address={address} record={record} note={false} />
            {record.transactionsPublic && <RecordSections address={address} record={record} show={show} />}
          </>
        )}

        <footer id="how-counted" className="muted seller-record__note">
          {record && (
            <p>
              Counted from contract{" "}
              <a
                href={contractUrl(record.contractId)}
                target="_blank"
                rel="noopener noreferrer"
                className="mono explorer-link"
              >
                {short(record.contractId)}
              </a>{" "}
              on Stellar {networkLabel()}.
            </p>
          )}
          {record && record.counts.paid > 0 && (
            <p>
              &ldquo;Confirmed by buyers&rdquo; means the buyer said the order arrived. &ldquo;Collected on
              timeout&rdquo; means nobody said anything and the seller took the money when the wait ended.
            </p>
          )}
          {record && !record.transactionsPublic && (
            <p>
              This page shows totals only. The seller has not chosen to list each transaction, but every one
              of them is on Stellar&apos;s public ledger.
            </p>
          )}
          <p>
            These are counts of on-chain facts, not a rating. They include only payments made through this
            seller&apos;s Quay links, and a seller who pays their own links can still raise them.
          </p>
          <p>
            Counts come from the contract&apos;s events, for orders matched to one of the seller&apos;s payment
            links by exact amount and asset. Orders made directly on the contract are not counted.
          </p>
        </footer>
      </div>
    </main>
  );
}
