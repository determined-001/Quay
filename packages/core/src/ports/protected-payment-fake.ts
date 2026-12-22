import { fromStroops, toStroops } from "../domain/money";
import type { ProtectEvent } from "../domain/protect-event";
import type { ProtectedOrder } from "../domain/protected-order";
import {
  ProtectedPaymentError,
  type PreparedContractCall,
  type ProtectEventPage,
  type ProtectFn,
  type ProtectionConfig,
  type ProtectedPaymentPort,
} from "./index";

function contractError(code: number): ProtectedPaymentError {
  return new ProtectedPaymentError("contract_error", code);
}

function fixedWidthId(n: number): string {
  return n.toString().padStart(20, "0");
}

function hashPrepared(fn: ProtectFn, orderId: string, nonce: number): string {
  const text = `fake:${fn}:${orderId}:${nonce}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    h1 ^= text.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= text.charCodeAt(i) + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const raw = `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  return raw.repeat(4).slice(0, 64);
}

export class InMemoryProtectedPayments implements ProtectedPaymentPort {
  private readonly orders = new Map<string, ProtectedOrder>();
  private readonly events: ProtectEvent[] = [];
  private readonly payDetails = new Map<string, {
    buyer: string;
    seller: string;
    amount: string;
    acceptSecs: number;
    releaseSecs: number;
  }>();
  private readonly refundDetails = new Map<string, string>();
  private ledgerSequence = 1;
  private closeTime = 1_700_000_000;
  private callNonce = 0;

  constructor(private readonly protectionConfig: ProtectionConfig) {}

  config(): ProtectionConfig {
    return this.protectionConfig;
  }

  setLedgerTime(secs: number): void {
    this.closeTime = secs;
    this.ledgerSequence++;
  }

  private prepared(
    fn: ProtectFn,
    orderId: string,
    maxTime: number,
  ): PreparedContractCall {
    this.callNonce++;
    return {
      fn,
      orderId,
      xdr: `fake:${fn}:${orderId}:${this.callNonce}`,
      hash: hashPrepared(fn, orderId, this.callNonce),
      maxTime,
      feeStroops: 100,
    };
  }

  private requireOrder(orderId: string): ProtectedOrder {
    const order = this.orders.get(orderId);
    if (!order) throw contractError(7);
    return order;
  }

  async preparePay(input: {
    buyer: string;
    seller: string;
    orderId: string;
    amount: string;
    acceptSecs: number;
    releaseSecs: number;
    maxTime: number;
  }): Promise<PreparedContractCall> {
    let amount: bigint;
    try {
      amount = toStroops(input.amount);
    } catch {
      throw contractError(2);
    }
    if (amount <= 0n) throw contractError(2);
    if (amount > toStroops(this.protectionConfig.bounds.maxAmount)) throw contractError(3);
    if (input.acceptSecs < this.protectionConfig.bounds.minAcceptSecs ||
        input.acceptSecs > this.protectionConfig.bounds.maxAcceptSecs) {
      throw contractError(4);
    }
    if (input.releaseSecs < this.protectionConfig.bounds.minReleaseSecs ||
        input.releaseSecs > this.protectionConfig.bounds.maxReleaseSecs) {
      throw contractError(5);
    }
    if (input.buyer === input.seller ||
        input.buyer === this.protectionConfig.contractId ||
        input.seller === this.protectionConfig.contractId) {
      throw contractError(15);
    }
    if (this.orders.has(input.orderId)) throw contractError(6);
    if (!Number.isSafeInteger(this.closeTime + input.acceptSecs)) throw contractError(16);
    const prepared = this.prepared("pay", input.orderId, input.maxTime);
    this.payDetails.set(prepared.hash, {
      buyer: input.buyer,
      seller: input.seller,
      amount: input.amount,
      acceptSecs: input.acceptSecs,
      releaseSecs: input.releaseSecs,
    });
    return prepared;
  }

  async prepareAccept(input: { seller: string; orderId: string; maxTime: number }): Promise<PreparedContractCall> {
    const order = this.requireOrder(input.orderId);
    if (input.seller !== order.seller) throw new ProtectedPaymentError("contract_error");
    if (order.state !== "held") throw contractError(8);
    if (this.closeTime > order.acceptDeadline) throw contractError(11);
    if (!Number.isSafeInteger(this.closeTime + (order.releaseSecs ?? 0))) throw contractError(16);
    return this.prepared("accept", input.orderId, input.maxTime);
  }

  async prepareRefund(input: { seller: string; orderId: string; amount: string; maxTime: number }): Promise<PreparedContractCall> {
    const order = this.requireOrder(input.orderId);
    if (input.seller !== order.seller) throw new ProtectedPaymentError("contract_error");
    if (order.state !== "held" && order.state !== "accepted") throw contractError(10);
    let amount: bigint;
    try {
      amount = toStroops(input.amount);
    } catch {
      throw contractError(2);
    }
    if (amount <= 0n) throw contractError(2);
    if (amount > toStroops(order.remaining)) throw contractError(14);
    const prepared = this.prepared("refund", input.orderId, input.maxTime);
    this.refundDetails.set(prepared.hash, input.amount);
    return prepared;
  }

  async prepareReclaim(input: { source: string; orderId: string; maxTime: number }): Promise<PreparedContractCall> {
    const order = this.requireOrder(input.orderId);
    if (order.state !== "held") throw contractError(8);
    if (this.closeTime <= order.acceptDeadline) throw contractError(12);
    return this.prepared("reclaim", input.orderId, input.maxTime);
  }

  async prepareConfirm(input: { buyer: string; orderId: string; maxTime: number }): Promise<PreparedContractCall> {
    const order = this.requireOrder(input.orderId);
    if (input.buyer !== order.buyer) throw new ProtectedPaymentError("contract_error");
    if (order.state !== "accepted") throw contractError(9);
    return this.prepared("confirm", input.orderId, input.maxTime);
  }

  async prepareRelease(input: { source: string; orderId: string; maxTime: number }): Promise<PreparedContractCall> {
    const order = this.requireOrder(input.orderId);
    if (order.state !== "accepted" || order.releaseAt === null) throw contractError(9);
    if (this.closeTime < order.releaseAt) throw contractError(13);
    return this.prepared("release", input.orderId, input.maxTime);
  }

  async getOrder(orderId: string): Promise<ProtectedOrder | null> {
    return this.orders.get(orderId) ?? null;
  }

  async ledgerNow(): Promise<{ sequence: number; closeTime: number }> {
    return { sequence: this.ledgerSequence, closeTime: this.closeTime };
  }

  async fetchEvents(
    from: { cursor: string } | { startLedger: number },
    limit: number,
  ): Promise<ProtectEventPage> {
    if (limit <= 0) throw new ProtectedPaymentError("simulation_failed");

    let selected: ProtectEvent[];
    if ("startLedger" in from) {
      selected = this.events.filter((event) => event.ledger >= from.startLedger);
    } else {
      if (from.cursor !== "" && from.cursor !== "0" &&
          !this.events.some((event) => event.id === from.cursor)) {
        throw new ProtectedPaymentError("cursor_out_of_range");
      }
      const index = from.cursor === "" || from.cursor === "0"
        ? -1
        : this.events.findIndex((event) => event.id === from.cursor);
      selected = this.events.slice(index + 1);
    }
    const page = selected.slice(0, limit);
    const cursor = page.length > 0
      ? page[page.length - 1]!.id
      : ("cursor" in from ? from.cursor : "0");
    const ledgers = this.events.map((event) => event.ledger);
    return {
      events: page,
      cursor,
      latestLedger: ledgers.length > 0 ? ledgers[ledgers.length - 1]! : this.ledgerSequence,
      oldestLedger: ledgers.length > 0 ? ledgers[0]! : this.ledgerSequence,
    };
  }

  execute(prepared: PreparedContractCall, signer: string): void {
    const order = this.orders.get(prepared.orderId);
    if (prepared.fn === "pay") {
      const details = this.payDetails.get(prepared.hash);
      if (!details) throw new ProtectedPaymentError("simulation_failed");
      if (signer !== details.buyer) throw new ProtectedPaymentError("contract_error");
      if (this.orders.has(prepared.orderId)) throw contractError(6);
      let amount: bigint;
      try {
        amount = toStroops(details.amount);
      } catch {
        throw contractError(2);
      }
      if (amount <= 0n) throw contractError(2);
      if (amount > toStroops(this.protectionConfig.bounds.maxAmount)) throw contractError(3);
      const acceptDeadline = this.closeTime + details.acceptSecs;
      if (!Number.isSafeInteger(acceptDeadline)) throw contractError(16);
      const next: ProtectedOrder = {
        orderId: prepared.orderId,
        contractId: this.protectionConfig.contractId,
        linkId: null,
        seller: details.seller,
        buyer: details.buyer,
        asset: this.protectionConfig.token,
        amount: fromStroops(amount),
        remaining: fromStroops(amount),
        refundedTotal: "0",
        releasedAmount: "0",
        reclaimedAmount: "0",
        state: "held",
        paidAt: this.closeTime,
        acceptDeadline,
        releaseSecs: details.releaseSecs,
        acceptedAt: null,
        releaseAt: null,
        closedAt: null,
        lastEventId: fixedWidthId(this.events.length + 1),
        createdAt: this.closeTime * 1000,
        updatedAt: this.closeTime * 1000,
      };
      this.orders.set(next.orderId, next);
      this.append({
        kind: "paid",
        id: fixedWidthId(this.events.length + 1),
        contractId: next.contractId,
        ledger: this.ledgerSequence,
        closedAt: this.closeTime * 1000,
        txHash: prepared.hash,
        orderId: next.orderId,
        seller: next.seller,
        buyer: next.buyer,
        amount: next.amount,
        remaining: next.remaining,
        asset: next.asset,
        acceptDeadline,
      });
      return;
    }
    if (!order) throw contractError(7);

    if (prepared.fn === "accept") {
      if (signer !== order.seller) throw new ProtectedPaymentError("contract_error");
      if (order.state !== "held") throw contractError(8);
      if (this.closeTime > order.acceptDeadline) throw contractError(11);
      const releaseSecs = order.releaseSecs;
      if (releaseSecs === null) throw contractError(16);
      const releaseAt = this.closeTime + releaseSecs;
      if (!Number.isSafeInteger(releaseAt)) throw contractError(16);
      const next: ProtectedOrder = {
        ...order,
        state: "accepted",
        acceptedAt: this.closeTime,
        releaseAt,
        updatedAt: this.closeTime * 1000,
      };
      this.orders.set(order.orderId, next);
      this.append({
        kind: "accepted",
        id: fixedWidthId(this.events.length + 1),
        contractId: next.contractId,
        ledger: this.ledgerSequence,
        closedAt: this.closeTime * 1000,
        txHash: prepared.hash,
        orderId: next.orderId,
        seller: next.seller,
        buyer: next.buyer,
        amount: "0",
        remaining: next.remaining,
        releaseAt,
      });
      return;
    }

    if (prepared.fn === "refund") {
      if (signer !== order.seller) throw new ProtectedPaymentError("contract_error");
      if (order.state !== "held" && order.state !== "accepted") throw contractError(10);
      const amountText = this.refundDetails.get(prepared.hash);
      if (!amountText) throw new ProtectedPaymentError("simulation_failed");
      let amount: bigint;
      try {
        amount = toStroops(amountText);
      } catch {
        throw contractError(2);
      }
      if (amount <= 0n) throw contractError(2);
      const remaining = toStroops(order.remaining);
      if (amount > remaining) throw contractError(14);
      const nextRemaining = remaining - amount;
      const state = nextRemaining === 0n ? "refunded" as const : order.state;
      const next: ProtectedOrder = {
        ...order,
        state,
        remaining: fromStroops(nextRemaining),
        refundedTotal: fromStroops(toStroops(order.refundedTotal) + amount),
        closedAt: nextRemaining === 0n ? this.closeTime : order.closedAt,
        updatedAt: this.closeTime * 1000,
      };
      this.orders.set(order.orderId, next);
      this.append({
        kind: "refunded",
        id: fixedWidthId(this.events.length + 1),
        contractId: next.contractId,
        ledger: this.ledgerSequence,
        closedAt: this.closeTime * 1000,
        txHash: prepared.hash,
        orderId: next.orderId,
        seller: next.seller,
        buyer: next.buyer,
        amount: fromStroops(amount),
        remaining: next.remaining,
      });
      return;
    }

    if (prepared.fn === "reclaim") {
      if (order.state !== "held") throw contractError(8);
      if (this.closeTime <= order.acceptDeadline) throw contractError(12);
      const reclaimedAmount = order.remaining;
      const next: ProtectedOrder = {
        ...order,
        state: "reclaimed",
        remaining: "0",
        reclaimedAmount,
        acceptedAt: null,
        closedAt: this.closeTime,
        updatedAt: this.closeTime * 1000,
      };
      this.orders.set(order.orderId, next);
      this.append({
        kind: "reclaimed",
        id: fixedWidthId(this.events.length + 1),
        contractId: next.contractId,
        ledger: this.ledgerSequence,
        closedAt: this.closeTime * 1000,
        txHash: prepared.hash,
        orderId: next.orderId,
        seller: next.seller,
        buyer: next.buyer,
        amount: reclaimedAmount,
        remaining: "0",
      });
      return;
    }

    if (prepared.fn === "confirm") {
      if (signer !== order.buyer) throw new ProtectedPaymentError("contract_error");
      if (order.state !== "accepted") throw contractError(9);
      this.releaseOrder(prepared, order, "confirmed");
      return;
    }

    if (prepared.fn === "release") {
      if (order.state !== "accepted" || order.releaseAt === null) throw contractError(9);
      if (this.closeTime < order.releaseAt) throw contractError(13);
      this.releaseOrder(prepared, order, "released");
    }
  }

  /** Execute a prepared pay call. `signer` must be the stored buyer. */
  pay(prepared: PreparedContractCall, signer: string): void {
    this.execute(prepared, signer);
  }

  private releaseOrder(
    prepared: PreparedContractCall,
    order: ProtectedOrder,
    kind: "confirmed" | "released",
  ): void {
    const releasedAmount = order.remaining;
    const next: ProtectedOrder = {
      ...order,
      state: "released",
      remaining: "0",
      releasedAmount,
      closedAt: this.closeTime,
      updatedAt: this.closeTime * 1000,
    };
    this.orders.set(order.orderId, next);
    this.append({
      kind,
      id: fixedWidthId(this.events.length + 1),
      contractId: next.contractId,
      ledger: this.ledgerSequence,
      closedAt: this.closeTime * 1000,
      txHash: prepared.hash,
      orderId: next.orderId,
      seller: next.seller,
      buyer: next.buyer,
      amount: releasedAmount,
      remaining: "0",
    });
  }

  private append(event: ProtectEvent): void {
    this.events.push(event);
  }
}
