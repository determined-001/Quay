import { toStroops } from "@checkout/core";
import { LocalTime } from "../../components/LocalTime";
import type { ReceiptOrder } from "../../../lib/api";
import { contractUrl, explorerUrl } from "../../../lib/explorer";
import { formatAmount } from "../../../lib/format-amount";
import { PROTECTED_PAYMENTS_ENABLED } from "../../components/dashboard/config";
import { ConfirmFromReceipt } from "./ReceiptOrderAction";

type Step = ReceiptOrder["events"][number];

const STEP: Record<Step["kind"], (amount: string) => string> = {
  paid: (amount) => `${amount} paid into the contract`,
  accepted: () => "Seller accepted the order",
  refunded: (amount) => `Seller refunded ${amount}`,
  reclaimed: (amount) => `${amount} taken back: the seller didn't accept in time`,
  confirmed: (amount) => `Buyer confirmed the order, ${amount} paid to the seller`,
  released: (amount) => `Time to confirm ran out, ${amount} collected by the seller`,
};

const some = (amount: string) => toStroops(amount) > 0n;

/** Where the order stands, in the words a person holding the receipt needs. */
function Standing({ order, now }: { order: ReceiptOrder; now: number }) {
  switch (order.state) {
    case "held":
      return order.acceptDeadline > now ? (
        <>
          The seller has until <LocalTime ms={order.acceptDeadline} /> to accept. If they don&apos;t, all of it can go
          back to the buyer.
        </>
      ) : (
        <>The seller didn&apos;t accept in time. All of it can go back to the buyer.</>
      );
    case "accepted":
      return order.releaseAt !== null && order.releaseAt > now ? (
        <>
          The seller accepted. They are paid when the buyer confirms, or can collect from{" "}
          <LocalTime ms={order.releaseAt} />.
        </>
      ) : (
        <>The seller accepted, and can now collect the money.</>
      );
    case "refunded":
      return <>The seller sent all of it back to the wallet that paid.</>;
    case "reclaimed":
      return <>All of it went back to the wallet that paid.</>;
    case "released":
      return <>This order is complete.</>;
  }
}

const PILL: Record<ReceiptOrder["state"], [label: string, className: string]> = {
  held: ["Held", "pill--held"],
  accepted: ["Held, accepted", "pill--accepted"],
  refunded: ["Refunded", "pill--none"],
  reclaimed: ["Returned to buyer", "pill--reclaimed"],
  released: ["Paid to seller", "pill--released"],
};

/** One protected payment: what was paid, where every part of it is, and the proof of each step. */
export function ProtectedReceipt({
  order,
  asset,
  heading,
  now,
  linkId,
}: {
  order: ReceiptOrder;
  asset: string;
  heading?: string;
  now: number;
  /** The payment link, where the buyer acts on the order. Absent on responses from an older API. */
  linkId?: string | null;
}) {
  const money = (amount: string) => `${formatAmount(amount)} ${asset}`;
  const [label, className] = PILL[order.state];
  return (
    <section className="receipt-order" aria-label={heading ?? "Protected payment"}>
      {heading && <h2 className="receipt-order__heading">{heading}</h2>}
      <div className="receipt-row">
        <span className="receipt-label">Status</span>
        <span className={`pill ${className}`}>{label}</span>
      </div>
      <p className="receipt-standing">
        <Standing order={order} now={now} />
      </p>
      {PROTECTED_PAYMENTS_ENABLED && linkId && order.state === "held" && order.acceptDeadline <= now && (
        <div className="receipt-action">
          <a href={`/pay/${encodeURIComponent(linkId)}/reclaim`} className="btn btn--block">
            Take the money back
          </a>
        </div>
      )}
      {PROTECTED_PAYMENTS_ENABLED && linkId && order.state === "accepted" && (
        <ConfirmFromReceipt linkId={linkId} order={order} remaining={money(order.held)} />
      )}

      <div className="receipt-row">
        <span className="receipt-label">Paid</span>
        <span className="receipt-value mono">{money(order.amount)}</span>
      </div>
      {some(order.held) && (
        <div className="receipt-row">
          <span className="receipt-label">Still held by the contract</span>
          <span className="receipt-value mono">{money(order.held)}</span>
        </div>
      )}
      {some(order.returned) && (
        <div className="receipt-row">
          <span className="receipt-label">Returned to the buyer</span>
          <span className="receipt-value mono">{money(order.returned)}</span>
        </div>
      )}
      {some(order.released) && (
        <div className="receipt-row">
          <span className="receipt-label">Paid to the seller</span>
          <span className="receipt-value mono">{money(order.released)}</span>
        </div>
      )}

      <h3 className="receipt-steps__heading">What happened</h3>
      <ol className="receipt-steps">
        {order.events.map((step) => (
          <li key={step.txHash + step.kind}>
            <span>{STEP[step.kind](money(step.amount))}</span>
            <span className="receipt-steps__proof">
              <LocalTime ms={step.at} />
              <a
                href={explorerUrl(step.txHash)}
                target="_blank"
                rel="noopener noreferrer"
                className="mono explorer-link"
                aria-label={`Transaction ${step.txHash}`}
              >
                {step.txHash.slice(0, 6)}…{step.txHash.slice(-6)}
              </a>
            </span>
          </li>
        ))}
      </ol>
      <p className="receipt-standing">
        {some(order.held) ? "The money is" : "The money was"} held by a{" "}
        <a href={contractUrl(order.contractId)} target="_blank" rel="noopener noreferrer" className="explorer-link">
          contract on Stellar
        </a>
        , not by Quay. The contract has not been audited.
      </p>
    </section>
  );
}
