import { fromStroops, toStroops, type ProtectedOrder, type ProtectEvent } from "@checkout/core";

/**
 * Protected orders as a receipt shows them: where the money went and the transaction behind each
 * step. Like every public view, it leaves out the buyer's wallet. Times are epoch ms.
 */
export function toReceiptOrders(orders: readonly ProtectedOrder[], events: readonly ProtectEvent[]) {
  return [...orders]
    .sort((a, b) => a.paidAt - b.paidAt)
    .map((order) => ({
      orderId: order.orderId,
      contractId: order.contractId,
      state: order.state,
      amount: order.amount,
      held: order.remaining,
      returned: fromStroops(toStroops(order.refundedTotal) + toStroops(order.reclaimedAmount)),
      released: order.releasedAmount,
      paidAt: order.paidAt * 1000,
      acceptDeadline: order.acceptDeadline * 1000,
      releaseAt: order.releaseAt === null ? null : order.releaseAt * 1000,
      events: events
        .filter((event) => event.orderId === order.orderId)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map(({ kind, amount, txHash, closedAt }) => ({ kind, amount, txHash, at: closedAt })),
    }));
}
