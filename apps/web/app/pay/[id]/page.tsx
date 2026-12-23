import type { Metadata } from "next";
import { api, CheckoutError } from "../../../lib/api";
import { getProtectedSellerRecord, protectedPaymentsEnabled } from "../../../lib/protected-payments";
import { SellerRecordCard } from "../../components/SellerRecordCard";
import CheckoutClient from "../../components/CheckoutClient";
import Logo from "../../components/Logo";
import NetworkChip from "../../components/NetworkChip";
import { PublicErrorPanel } from "../../components/PublicErrorPanel";
import ThemeToggle from "../../components/ThemeToggle";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;

  try {
    const data = await api.getLink(id);
    const title = `${data.link.title}: ${data.link.amount} ${data.link.asset.code}`;

    if (protectedPaymentsEnabled()) {
      const record = getProtectedSellerRecord(data);
      if (record) {
        const description = `Protected payment. Seller record: paid ${record.paid}, refunded ${record.refunded}, reclaimed ${record.reclaimed}. Counts, not a rating.`;
        return {
          title,
          description,
          openGraph: {
            title,
            description,
            images: [{ url: `/pay/${encodeURIComponent(id)}/preview`, width: 1200, height: 630 }],
          },
        };
      }
    }

    return { title };
  } catch {
    return { title: "Payment link" };
  }
}

export default async function PayPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ embed?: string; pay?: string }>;
}) {
  const { id } = await params;
  const { embed, pay } = await searchParams;
  const isEmbed = embed === "true";

  let data;
  try {
    data = await api.getLink(id);
  } catch (err) {
    // Only a real 404 means the link doesn't exist (issue 5.42). A sleeping
    // API answers 502/503 or nothing at all while it boots; telling a buyer
    // their valid link "was removed" would be false.
    const isNotFound = err instanceof CheckoutError && (err.code === "not_found" || err.status === 404);
    const isUnreachable = !isNotFound;

    return (
      <PublicErrorPanel
        isUnreachable={isUnreachable}
        isEmbed={isEmbed}
        refreshHref={`/pay/${id}`}
      />
    );
  }

  // A failed record fetch never blocks payment: the card is simply absent.
  const protectedLink =
    protectedPaymentsEnabled() && Boolean(data.protection) && data.protection?.enabled !== false;
  const record = protectedLink
    ? await api.getSellerRecord(data.link.destination).catch(() => null)
    : null;

  return (
    <main className={isEmbed ? "shell shell--embed" : "shell shell--narrow"}>
      {!isEmbed && (
        <header className="masthead">
          <Logo />
          <span className="masthead__right">
            {/* Which chain this payment settles on (issue 5.43): the checkout
                takes real money on mainnet and must say so. */}
            <NetworkChip />
            <span className="net mono">{data.link.asset.code}</span>
            <ThemeToggle />
          </span>
        </header>
      )}
      <div className={isEmbed ? "panel panel--embed" : "panel"}>
        <CheckoutClient initial={data} embed={isEmbed} payWith={pay === "link-asset" ? "link-asset" : "any"} />
        {record?.counts && (
          <SellerRecordCard address={data.link.destination} record={record} compact={isEmbed} />
        )}
      </div>
    </main>
  );
}
