export const PROTECTION_COPY = {
  heading: "Your payment is protected",
  heldByContract: "Your money is held by a contract on Stellar, not by Quay and not by the seller.",
  acceptWindow: (window: string) =>
    `The seller has ${window} after you pay to accept the order. If they don't, you can take your money back.`,
  releaseWindow: (window: string) =>
    `Once they accept, the money goes to them when you confirm, or after ${window}.`,
  refundDestination: "A refund can only go back to the wallet you pay from.",
  smallPrint:
    "No one at Quay decides disputes. If you and the seller disagree after they accept, talk to the seller.",
  howItWorksLabel: "How this works",
} as const;

export interface ProtectionExplainerData {
  acceptSecs?: number | null;
  releaseSecs?: number | null;
  orders?: ReadonlyArray<unknown>;
}

/**
 * Formats a contract window in seconds as whole days (when divisible by 86400)
 * or whole hours (rounding down to at least 1 hour for positive values).
 * Returns null when no positive window was supplied.
 */
export function formatProtectionWindow(seconds?: number | null): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const wholeHours = Math.max(1, Math.floor(seconds / 3600));
  if (wholeHours >= 24 && wholeHours % 24 === 0) {
    const days = wholeHours / 24;
    return days === 1 ? "1 day" : `${days} days`;
  }
  return wholeHours === 1 ? "1 hour" : `${wholeHours} hours`;
}

export interface ProtectionExplainerProps {
  protection?: ProtectionExplainerData | null;
  enabled: boolean;
  payable: boolean;
  guideHref?: string;
}

export function shouldShowProtectionExplainer({
  protection,
  enabled,
  payable,
}: Pick<ProtectionExplainerProps, "protection" | "enabled" | "payable">): boolean {
  if (!enabled || !payable || !protection) return false;
  if (protection.orders && protection.orders.length > 0) return false;
  return true;
}

/**
 * Plain-word explanation of how `quay-protect` handles the buyer's funds,
 * rendered above the pay button on protected, payable links.
 * Reuses the `.pay-choice` visual container so it fits `.checkout--embed`.
 */
export function ProtectionExplainer({
  protection,
  enabled,
  payable,
  guideHref = "https://github.com/determined-001/Quay/blob/dev/docs/BUYER-PROTECTED-PAYMENTS.md",
}: ProtectionExplainerProps) {
  if (!shouldShowProtectionExplainer({ protection, enabled, payable })) {
    return null;
  }

  const acceptWindow = formatProtectionWindow(protection?.acceptSecs);
  const releaseWindow = formatProtectionWindow(protection?.releaseSecs);

  return (
    <section
      className="pay-choice"
      aria-label={PROTECTION_COPY.heading}
      style={{ textAlign: "left", marginBottom: 12 }}
    >
      <p style={{ margin: "0 0 6px", fontWeight: 600 }}>{PROTECTION_COPY.heading}</p>
      <p style={{ margin: "0 0 6px", fontSize: 13 }}>{PROTECTION_COPY.heldByContract}</p>
      {acceptWindow && (
        <p style={{ margin: "0 0 6px", fontSize: 13 }}>{PROTECTION_COPY.acceptWindow(acceptWindow)}</p>
      )}
      {releaseWindow && (
        <p style={{ margin: "0 0 6px", fontSize: 13 }}>{PROTECTION_COPY.releaseWindow(releaseWindow)}</p>
      )}
      <p style={{ margin: "0 0 8px", fontSize: 13 }}>{PROTECTION_COPY.refundDestination}</p>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>
        {PROTECTION_COPY.smallPrint}{" "}
        <a href={guideHref} className="explorer-link">
          {PROTECTION_COPY.howItWorksLabel}
        </a>
      </p>
    </section>
  );
}
