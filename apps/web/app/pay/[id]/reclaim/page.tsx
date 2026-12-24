import { api, CheckoutError } from "../../../../lib/api";
import { protectedPaymentsEnabled } from "../../../../lib/protected-payments";
import Logo from "../../../components/Logo";
import NetworkChip from "../../../components/NetworkChip";
import { PublicErrorPanel } from "../../../components/PublicErrorPanel";
import ThemeToggle from "../../../components/ThemeToggle";
import { ReclaimFlow } from "./ReclaimFlow";
import type { ReclaimOrderView } from "./ReclaimClient";

export default async function ReclaimPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  if (!protectedPaymentsEnabled()) {
    return (
      <div className="pay-shell">
        <PublicErrorPanel title="Not available" message="Protected payments are not enabled on this deployment." />
      </div>
    );
  }

  let data;
  try {
    data = await api.getLink(id);
  } catch (err) {
    const isNotFound = err instanceof CheckoutError && err.status === 404;
    return (
      <div className="pay-shell">
        <PublicErrorPanel
          title={isNotFound ? "Payment link not found" : "Could not load payment"}
          message={
            isNotFound
              ? "This payment link does not exist."
              : "The payment service is temporarily unavailable. Please try again."
          }
        />
      </div>
    );
  }

  const protection = (
    data.link as unknown as {
      protection?: {
        contractId: string;
        orders?: Array<{
          orderId: string;
          amount: string;
          state: ReclaimOrderView["state"];
          acceptDeadline: number;
          releaseAt?: number | null;
        }>;
      } | null;
    }
  ).protection;

  const firstOrder = protection?.orders?.[0];
  if (!protection || !firstOrder) {
    return (
      <div className="pay-shell">
        <PublicErrorPanel
          title="No protected payment"
          message="There is no held protected payment to reclaim on this link."
        />
      </div>
    );
  }

  return (
    <div className="pay-shell">
      <header className="pay-head">
        <Logo />
        <div className="pay-head__right">
          <NetworkChip />
          <ThemeToggle />
        </div>
      </header>
      <main>
        <ReclaimFlow
          linkId={id}
          contractId={protection.contractId}
          order={{
            orderId: firstOrder.orderId,
            amount: firstOrder.amount,
            assetCode: data.link.asset.code,
            state: firstOrder.state,
            acceptDeadline: firstOrder.acceptDeadline,
            releaseAt: firstOrder.releaseAt ?? null,
          }}
          serverNowSecs={Math.floor(Date.now() / 1000)}
        />
      </main>
    </div>
  );
}
