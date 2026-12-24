import type { PaymentLink, ProtectedOrder, ProtectEvent } from "@checkout/core";

/** What an alert says, before it is laid out as an email. */
export interface Alert {
  subject: string;
  /** Plain sentences. Never the buyer's wallet: an inbox is not the place to tie it to a purchase. */
  lines: string[];
  action: string;
}

type AlertLink = Pick<PaymentLink, "title" | "amount" | "paidAmount" | "asset">;

/** "5" -> "5.00 USDC"; more decimals are kept. */
function money(amount: string, code: string): string {
  const [whole, fraction = ""] = amount.split(".");
  return `${whole}.${fraction.padEnd(2, "0")} ${code}`;
}

/** The seller's time zone is not known, so the zone is always written out. */
function when(ms: number): string {
  const text = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }).format(ms);
  return `${text} UTC`;
}

/** The alert for one step of a protected order, or null for a step the seller just took alone. */
export function orderAlert(
  link: AlertLink,
  order: Pick<ProtectedOrder, "acceptDeadline">,
  event: Pick<ProtectEvent, "kind" | "amount" | "remaining">,
  now: number,
  duplicate = false,
): Alert | null {
  const { title } = link;
  const amount = money(event.amount, link.asset.code);
  const deadline = order.acceptDeadline * 1000;
  switch (event.kind) {
    case "paid":
      if (now > deadline) {
        return {
          subject: `You missed an order: ${title}`,
          lines: [
            `Someone paid ${amount} for "${title}", and the time to accept ended at ${when(deadline)}.`,
            "The buyer can take all of the money back.",
          ],
          action: "See the order",
        };
      }
      return {
        subject: duplicate ? `Paid twice: ${title}` : `New order: ${title}, ${amount}`,
        lines: [
          `Someone paid ${amount} for "${title}". A contract on Stellar is holding it.`,
          ...(duplicate ? ["This link was already paid once. If that was a mistake, refund this payment."] : []),
          `Accept the order before ${when(deadline)}. If you don't, the buyer can take all of it back.`,
        ],
        action: "Open the order",
      };
    case "refunded":
      return {
        subject: `Refund sent: ${amount} for ${title}`,
        lines: [
          `${amount} went back to the buyer for "${title}".`,
          event.remaining === "0"
            ? "That was all of it, so the order is closed."
            : `The contract still holds ${money(event.remaining, link.asset.code)}.`,
        ],
        action: "See the order",
      };
    case "reclaimed":
      return {
        subject: `Order lost: ${title}`,
        lines: [
          `The buyer took back ${amount} for "${title}", because it was not accepted before ${when(deadline)}.`,
          "Don't send the goods. This now shows on your public record.",
        ],
        action: "See the order",
      };
    case "confirmed":
      return {
        subject: `You've been paid ${amount}: ${title}`,
        lines: [`The buyer confirmed they got "${title}". ${amount} is in your wallet.`],
        action: "See the payment",
      };
    case "released":
      return {
        subject: `You've been paid ${amount}: ${title}`,
        lines: [`The buyer's time to confirm "${title}" ran out. ${amount} is in your wallet.`],
        action: "See the payment",
      };
    case "accepted":
      return null;
  }
}

/** Below this the email would arrive too late to act on. */
const TOO_LATE_SECS = 120;

export function deadlineAlert(link: AlertLink, data: { amount: string; acceptDeadline: string; secondsLeft: number }): Alert | null {
  if (data.secondsLeft < TOO_LATE_SECS) return null;
  const minutes = Math.floor(data.secondsLeft / 60);
  const left = minutes < 120 ? `${minutes} minutes` : `${Math.floor(minutes / 60)} hours`;
  return {
    subject: `${left} left to accept: ${link.title}`,
    lines: [
      `You have not accepted ${money(data.amount, link.asset.code)} for "${link.title}" yet.`,
      `After ${when(Date.parse(data.acceptDeadline))} the buyer can take all of it back.`,
    ],
    action: "Open the order",
  };
}

export function paidAlert(link: AlertLink): Alert {
  const amount = money(link.paidAmount ?? link.amount, link.asset.code);
  return {
    subject: `You've been paid ${amount}: ${link.title}`,
    lines: [`Someone paid ${amount} for "${link.title}". It is in your wallet.`],
    action: "See the payment",
  };
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Lays an alert out as plain text and as HTML. Everything in it is escaped: titles are typed by people. */
export function renderEmail(options: {
  subject: string;
  lines: readonly string[];
  button?: { label: string; url: string };
  footer: string;
  testnet: boolean;
}): { subject: string; text: string; html: string } {
  const { lines, button, footer, testnet } = options;
  // A title can hold a line break; a subject cannot.
  const subject = `${testnet ? "[Testnet] " : ""}${options.subject}`.replace(/\s+/g, " ").trim();
  const notes = [...(testnet ? ["This is Stellar testnet: no real money moved."] : []), footer];
  const p = (text: string, style: string) => `<p style="margin:0 0 14px;${style}">${escape(text)}</p>`;
  return {
    subject,
    text: [...lines, ...(button ? [`${button.label}: ${button.url}`] : []), ...notes].join("\n\n"),
    html: `<!doctype html><html lang="en"><body style="margin:0;padding:24px 12px;background:#f3f5f2;color:#080c0b;font-family:Geist,system-ui,-apple-system,'Segoe UI',sans-serif">
<div style="max-width:480px;margin:0 auto;padding:28px;background:#ffffff;border:1px solid #dde2de;border-radius:14px">
<p style="margin:0 0 20px;font-size:15px;font-weight:600">Quay</p>
${lines.map((line) => p(line, "font-size:15px;line-height:1.55")).join("\n")}
${button ? `<p style="margin:22px 0"><a href="${escape(button.url)}" style="display:inline-block;padding:12px 20px;border-radius:999px;background:#0a7d5e;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none">${escape(button.label)}</a></p>` : ""}
${notes.map((line) => p(line, "font-size:12.5px;line-height:1.5;color:#5b6662")).join("\n")}
</div></body></html>`,
  };
}
