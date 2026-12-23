// Prepares unsigned `quay-protect` calls and relays the signed ones (4.76 - 4.78).
// Quay signs nothing. No order state changes here: an order moves only when its
// contract event is ingested (4.73).
import {
  deadlineMaxTime,
  fromStroops,
  newOrderNonce,
  protectedOrderId,
  toStroops,
  type AssetRef,
  type LinkRepository,
  type PaymentLink,
  type ProtectedOrder,
  type ProtectedOrderRepository,
  type ProtectedPreparedTx,
  type ProtectedPreparedTxRepository,
} from "@checkout/core";
import {
  ProtectClientError,
  ProtectContractError,
  PREPARE_TIMEOUT_SECS,
  type ProtectClient,
  type UnsignedCall,
} from "@checkout/soroban";
import type { ProtectPreflightResult } from "@checkout/stellar";
import { Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { metrics } from "../metrics";
import { newId } from "./ids";
import { HttpError } from "./link-service";
import { protectContractHttpError } from "./protected-errors";

export interface SendResult {
  status: "PENDING" | "DUPLICATE" | "TRY_AGAIN_LATER" | "ERROR";
  errorResult?: { result(): { switch(): { name: string } } };
}

export interface ProtectedPaymentDeps {
  links: LinkRepository;
  orders: ProtectedOrderRepository;
  prepared: ProtectedPreparedTxRepository;
  client: Pick<ProtectClient, "buildPay" | "buildAccept" | "buildRefund" | "buildRelease" | "buildReclaim" | "buildConfirm">;
  preflight: (input: {
    buyer: string;
    seller: string;
    usdc: AssetRef;
    amount: string;
    feeStroops: bigint;
  }) => Promise<ProtectPreflightResult>;
  send: (tx: Transaction) => Promise<SendResult>;
  networkPassphrase: string;
  now?: () => number;
}

export interface PreparedResponse {
  preparedId: string;
  orderId: string;
  xdr: string;
  networkPassphrase: string;
  /** Epoch ms. */
  expiresAt: number;
}

/** Used for the buyer preflight, before a simulation has named the real fee. */
const PREFLIGHT_FEE_STROOPS = 1_000_000n;

type SellerInput = { orderId?: string };

export class ProtectedPaymentService {
  constructor(private readonly deps: ProtectedPaymentDeps) {}

  async preparePay(linkId: string, buyer: string): Promise<PreparedResponse> {
    const link = await this.protectedLink(linkId);
    if (link.status !== "active") throw new HttpError(409, "link_not_payable", { status: link.status });
    const orders = await this.deps.orders.listByLink(link.id);
    if (orders.some((o) => o.state === "held" || o.state === "accepted" || o.state === "released")) {
      throw new HttpError(409, "already_paid");
    }
    if (buyer === link.destination) throw new HttpError(422, "self_payment");

    const nowSecs = this.nowSecs();
    const expirySecs = link.expiresAt === null ? Infinity : Math.floor(link.expiresAt / 1000);
    if (expirySecs <= nowSecs) throw new HttpError(409, "link_expired");

    const check = await this.deps.preflight({
      buyer,
      seller: link.destination,
      usdc: link.asset,
      amount: link.amount,
      feeStroops: PREFLIGHT_FEE_STROOPS,
    });
    if (!check.ok) {
      throw new HttpError(422, "buyer_cannot_pay", {
        reason: check.reason,
        message: check.message,
        ...(check.trustlineUri ? { trustlineUri: check.trustlineUri } : {}),
      });
    }

    const build = async () => {
      // A fresh id every time, so nobody can guess it and pay first with dust.
      const orderId = await protectedOrderId(link.reference, newOrderNonce());
      const call = await this.deps.client.buildPay({
        buyer,
        seller: link.destination,
        orderId,
        amount: toStroops(link.amount),
        acceptSecs: link.protection!.acceptSecs,
        releaseSecs: link.protection!.releaseSecs,
        maxTime: Math.min(nowSecs + PREPARE_TIMEOUT_SECS, expirySecs),
      });
      return { orderId, call };
    };
    const { orderId, call } = await mapContractErrors(async () => {
      try {
        return await build();
      } catch (err) {
        if (err instanceof ProtectContractError && err.code === 6) return build();
        throw err;
      }
    });
    return this.store(link.id, orderId, "pay", buyer, link.amount, call);
  }

  async prepareAccept(sellerId: string, linkId: string, input: SellerInput): Promise<PreparedResponse> {
    const { link, order } = await this.sellerOrder(sellerId, linkId, input.orderId);
    if (order.state !== "held") throw new HttpError(409, "not_held");
    const nowSecs = this.nowSecs();
    const maxTime = deadlineMaxTime("accept", order, nowSecs, PREPARE_TIMEOUT_SECS);
    if (maxTime === null) throw new HttpError(409, "accept_deadline_passed");
    const call = await mapContractErrors(() =>
      this.deps.client.buildAccept({ seller: link.destination, orderId: order.orderId, maxTime }),
    );
    return this.store(link.id, order.orderId, "accept", link.destination, null, call);
  }

  async prepareRefund(
    sellerId: string,
    linkId: string,
    input: SellerInput & { amount: string },
  ): Promise<PreparedResponse & { destination: string }> {
    const { link, order } = await this.sellerOrder(sellerId, linkId, input.orderId);
    if (order.state !== "held" && order.state !== "accepted") throw new HttpError(409, "order_closed");
    let amount: bigint;
    try {
      amount = toStroops(input.amount);
    } catch {
      throw new HttpError(400, "invalid_amount");
    }
    if (amount <= 0n) throw new HttpError(400, "invalid_amount");
    if (amount > toStroops(order.remaining)) {
      throw new HttpError(409, "refund_exceeds_remaining", { remaining: order.remaining });
    }
    const call = await mapContractErrors(() =>
      this.deps.client.buildRefund({ seller: link.destination, orderId: order.orderId, amount }),
    );
    const stored = await this.store(link.id, order.orderId, "refund", link.destination, fromStroops(amount), call);
    // Display only: the contract pays the buyer it stored.
    return { ...stored, destination: order.buyer };
  }

  async prepareRelease(sellerId: string, linkId: string, input: SellerInput): Promise<PreparedResponse> {
    const { link, order } = await this.sellerOrder(sellerId, linkId, input.orderId);
    if (order.state !== "accepted") throw new HttpError(409, "not_accepted");
    if (order.releaseAt === null || this.nowSecs() < order.releaseAt) {
      throw new HttpError(409, "release_not_due", {
        releaseAt: order.releaseAt === null ? null : order.releaseAt * 1000,
      });
    }
    const call = await mapContractErrors(() =>
      this.deps.client.buildRelease({ source: link.destination, orderId: order.orderId }),
    );
    return this.store(link.id, order.orderId, "release", link.destination, null, call);
  }

  /** After the accept deadline anyone may send this; the contract pays only the stored buyer (4.79). */
  async prepareReclaim(linkId: string, orderId: string, source: string) {
    const { link, order } = await this.buyerOrder(linkId, orderId);
    if (order.state === "accepted") throw new HttpError(409, "not_held");
    if (order.state !== "held") throw new HttpError(409, "order_closed");
    if (this.nowSecs() <= order.acceptDeadline) {
      throw new HttpError(409, "accept_deadline_not_passed", { acceptDeadline: order.acceptDeadline * 1000 });
    }
    // Checked first: the token's own error codes overlap the protect contract's.
    const check = await this.deps.preflight({
      buyer: order.buyer,
      seller: order.seller,
      usdc: order.asset,
      amount: order.remaining,
      feeStroops: 0n,
    });
    if (
      !check.ok &&
      ["buyer_account_not_found", "buyer_no_trustline", "buyer_trustline_not_authorized"].includes(check.reason)
    ) {
      throw new HttpError(422, "buyer_cannot_receive", { reason: check.reason });
    }
    const call = await mapContractErrors(async () => {
      try {
        return await this.deps.client.buildReclaim({ source, orderId });
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("Account not found")) {
          throw new HttpError(422, "source_account_missing");
        }
        throw err;
      }
    });
    const stored = await this.store(link.id, orderId, "reclaim", source, null, call);
    return { ...stored, isBuyer: source === order.buyer };
  }

  /** Only the paying wallet. A wrong address reads like an unknown order, so nobody can probe who paid. */
  async prepareConfirm(linkId: string, orderId: string, buyer: string): Promise<PreparedResponse> {
    const { link, order } = await this.buyerOrder(linkId, orderId);
    if (buyer !== order.buyer) throw new HttpError(404, "not_found");
    if (order.state === "held") throw new HttpError(409, "not_accepted");
    if (order.state !== "accepted") throw new HttpError(409, "order_closed");
    const call = await mapContractErrors(() => this.deps.client.buildConfirm({ buyer: order.buyer, orderId }));
    return this.store(link.id, orderId, "confirm", order.buyer, null, call);
  }

  /** An order matched to this link, or one this link prepared that was left unmatched (4.73). */
  private async buyerOrder(linkId: string, orderId: string): Promise<{ link: PaymentLink; order: ProtectedOrder }> {
    const link = await this.deps.links.findById(linkId);
    const order = await this.deps.orders.findByOrderId(orderId);
    if (!link || !order) throw new HttpError(404, "not_found");
    if (order.linkId !== linkId) {
      const prepared = await this.deps.prepared.findByOrderId(orderId, "pay");
      if (prepared?.linkId !== linkId) throw new HttpError(404, "not_found");
    }
    return { link, order };
  }

  /** The one relay for every prepared call: it must be byte for byte what was prepared. */
  async submitPrepared(linkId: string, preparedId: string, signedXdr: string) {
    const row = await this.deps.prepared.findById(preparedId);
    if (!row || row.linkId !== linkId) throw new HttpError(404, "not_found");

    let tx: Transaction;
    try {
      const parsed = TransactionBuilder.fromXDR(signedXdr, this.deps.networkPassphrase);
      if (!(parsed instanceof Transaction)) throw new Error("fee bump");
      if (parsed.operations.length !== 1 || parsed.operations[0]!.type !== "invokeHostFunction") {
        throw new Error("operations");
      }
      tx = parsed;
    } catch {
      throw new HttpError(400, "invalid_xdr");
    }
    const txHash = tx.hash().toString("hex");
    if (txHash !== row.unsignedTxHash) throw new HttpError(400, "not_the_prepared_transaction");
    if (row.submittedTxHash) return { txHash: row.submittedTxHash, status: "pending" as const };
    if ((this.deps.now ?? Date.now)() > row.expiresAt) throw new HttpError(409, "prepared_transaction_expired");

    // Claimed before sending, so two concurrent submits send once.
    if (!(await this.deps.prepared.claimSubmission(row.id, txHash))) {
      return { txHash, status: "pending" as const };
    }
    const count = (outcome: string) => metrics.protectedSubmissionsTotal.inc({ action: row.action, outcome });
    let sent: SendResult;
    try {
      sent = await this.deps.send(tx);
    } catch (err) {
      await this.deps.prepared.releaseSubmission(row.id);
      count("unreachable");
      throw new HttpError(503, "rpc_unavailable", { retryAfter: 5 });
    }
    if (sent.status === "PENDING" || sent.status === "DUPLICATE") {
      count("pending");
      return { txHash, status: "pending" as const };
    }
    await this.deps.prepared.releaseSubmission(row.id);
    if (sent.status === "TRY_AGAIN_LATER") {
      count("try_again");
      throw new HttpError(503, "try_again_later", { retryAfter: 5 });
    }
    count("rejected");
    throw new HttpError(422, "submission_rejected", { reason: sent.errorResult?.result().switch().name });
  }

  private async protectedLink(linkId: string): Promise<PaymentLink> {
    const link = await this.deps.links.findById(linkId);
    if (!link) throw new HttpError(404, "not_found");
    if (!link.protection) throw new HttpError(409, "link_not_protected");
    return link;
  }

  /** The named order, or the link's first paid one. Another seller's link reads as absent. */
  private async sellerOrder(
    sellerId: string,
    linkId: string,
    orderId?: string,
  ): Promise<{ link: PaymentLink; order: ProtectedOrder }> {
    const link = await this.deps.links.findById(linkId);
    if (!link || link.sellerId !== sellerId) throw new HttpError(404, "not_found");
    const orders = [...(await this.deps.orders.listByLink(linkId))].sort((a, b) => a.paidAt - b.paidAt);
    if (!orderId && orders.length > 1) throw new HttpError(400, "order_id_required");
    const order = orderId ? orders.find((o) => o.orderId === orderId) : orders[0];
    if (!order) throw new HttpError(404, "not_found");
    return { link, order };
  }

  private async store(
    linkId: string,
    orderId: string,
    action: ProtectedPreparedTx["action"],
    source: string,
    amount: string | null,
    call: UnsignedCall,
  ): Promise<PreparedResponse> {
    const row: ProtectedPreparedTx = {
      id: newId("ppt"),
      linkId,
      orderId,
      action,
      source,
      amount,
      unsignedTxHash: call.hash,
      expiresAt: call.expiresAt * 1000,
      submittedTxHash: null,
      createdAt: (this.deps.now ?? Date.now)(),
    };
    await this.deps.prepared.create(row);
    return {
      preparedId: row.id,
      orderId,
      xdr: call.xdr,
      networkPassphrase: call.networkPassphrase,
      expiresAt: row.expiresAt,
    };
  }

  private nowSecs(): number {
    return Math.floor((this.deps.now ?? Date.now)() / 1000);
  }
}

/** Contract refusals become their 9.14 response; raw XDR and RPC text never reach the caller. */
async function mapContractErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ProtectContractError) throw protectContractHttpError(err.code);
    if (err instanceof ProtectClientError) throw new HttpError(422, err.reason);
    throw err;
  }
}
