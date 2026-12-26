import type { Metadata } from "next";
import Logo from "../../components/Logo";
import { LocalTime } from "../../components/LocalTime";
import NetworkChip from "../../components/NetworkChip";
import { PublicErrorPanel } from "../../components/PublicErrorPanel";
import ThemeToggle from "../../components/ThemeToggle";
import { api, CheckoutError, type PublicReceipt } from "../../../lib/api";
import { addressUrl, explorerUrl, networkLabel } from "../../../lib/explorer";
import { formatAmount } from "../../../lib/format-amount";
import { ProtectedReceipt } from "./ProtectedReceipt";
import { ReceiptClient } from "./ReceiptClient";

/** Whoever has the link can read it, but it is one person's purchase: keep it out of search. */
export const metadata: Metadata = { title: "Receipt", robots: { index: false, follow: false } };

export default async function ReceiptPage({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;

  let receipt: PublicReceipt;
  try {
    receipt = await api.getReceipt(reference);
  } catch (err) {
    const missing = err instanceof CheckoutError && (err.code === "not_found" || err.status === 404);
    return missing ? (
      <PublicErrorPanel
        title="Receipt not found"
        message="Nobody has paid this link yet, or the reference is wrong."
        refreshHref={`/r/${encodeURIComponent(reference)}`}
      />
    ) : (
      <PublicErrorPanel
        isUnreachable
        title="Unable to load this receipt"
        refreshHref={`/r/${encodeURIComponent(reference)}`}
      />
    );
  }

  const { asset } = receipt;
  const orders = receipt.orders ?? [];
  const now = Date.now();

  return (
    <main className="shell shell--receipt">
      <header className="masthead">
        <Logo />
        <span className="masthead__right">
          <NetworkChip />
          <ThemeToggle />
        </span>
      </header>

      <article className="panel receipt">
        <h1 className="receipt-kind">{orders.length ? "Receipt for a protected payment" : "Receipt"}</h1>
        {/* The link's title only: never KYC or payout details. */}
        <p className="receipt-merchant">{receipt.title}</p>
        <div className="amount-hero receipt-hero">
          {formatAmount(orders[0]?.amount ?? receipt.paidAmount ?? receipt.amount)}
          <span className="asset">{asset.code}</span>
        </div>

        <div className="receipt-divider" />

        {orders.length ? (
          orders.map((order, index) => (
            <ProtectedReceipt
              key={order.orderId}
              order={order}
              asset={asset.code}
              heading={orders.length > 1 ? `Payment ${index + 1} of ${orders.length}` : undefined}
              now={now}
              linkId={receipt.linkId}
            />
          ))
        ) : (
          <>
            <div className="receipt-row">
              <span className="receipt-label">Status</span>
              <span className="pill pill--paid">Paid</span>
            </div>
            <div className="receipt-row">
              <span className="receipt-label">Amount paid</span>
              <span className="receipt-value mono">
                {receipt.paidAmount ?? receipt.amount} {asset.code}
              </span>
            </div>
            {receipt.paidWith?.map((item, index) => (
              <div className="receipt-row" key={index}>
                <span className="receipt-label">Paid with</span>
                <span className="receipt-value mono">
                  {item.amount} {item.asset.code}
                </span>
              </div>
            ))}
          </>
        )}

        {/* What the buyer got back (issue 5.45): confirmed refunds only. */}
        {receipt.refunds?.map((refund, index) => (
          <div className="receipt-row" key={`refund-${index}`}>
            <span className="receipt-label">
              Refunded {refund.amount} {asset.code}
            </span>
            {refund.txHash && (
              <a
                href={explorerUrl(refund.txHash)}
                target="_blank"
                rel="noopener noreferrer"
                className="mono explorer-link"
                aria-label={`Refund transaction ${refund.txHash}`}
              >
                {refund.txHash.slice(0, 6)}…{refund.txHash.slice(-6)}
              </a>
            )}
          </div>
        ))}

        {receipt.refunds && receipt.refunds.length > 1 && receipt.refundedAmount && (
          <div className="receipt-row">
            <span className="receipt-label">Total refunded</span>
            <span className="receipt-value mono">
              {receipt.refundedAmount} {asset.code}
            </span>
          </div>
        )}

        {orders.length === 0 && receipt.payer && (
          <div className="receipt-row">
            <span className="receipt-label">From</span>
            <a
              href={addressUrl(receipt.payer)}
              target="_blank"
              rel="noopener noreferrer"
              className="mono explorer-link"
            >
              {receipt.payer.slice(0, 6)}…{receipt.payer.slice(-6)}
            </a>
          </div>
        )}

        {orders.length === 0 && receipt.txHash && (
          <div className="receipt-row">
            <span className="receipt-label">Transaction</span>
            <a
              href={explorerUrl(receipt.txHash)}
              target="_blank"
              rel="noopener noreferrer"
              className="mono explorer-link"
            >
              {receipt.txHash.slice(0, 6)}…{receipt.txHash.slice(-6)}
            </a>
          </div>
        )}

        <div className="receipt-divider" />

        <div className="receipt-row">
          <span className="receipt-label">Reference</span>
          <span className="receipt-value mono">{receipt.reference}</span>
        </div>
        <div className="receipt-row">
          <span className="receipt-label">Paid on</span>
          <span className="receipt-value">
            <LocalTime ms={orders[0]?.paidAt ?? receipt.paidAt ?? receipt.updatedAt} />
          </span>
        </div>
        <div className="receipt-row">
          <span className="receipt-label">Network</span>
          <span className="receipt-value">Stellar {networkLabel()}</span>
        </div>
      </article>

      <ReceiptClient />
    </main>
  );
}
