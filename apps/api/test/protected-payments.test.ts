import { describe, expect, it } from "vitest";
import type { PaymentLink, ProtectedOrder, ProtectedPreparedTx } from "@checkout/core";
import { ProtectContractError } from "@checkout/soroban";
import { Account, Keypair, Networks, Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { parseProtectContractId, parseProtectedPaymentsEnabled } from "../src/env";
import { toProtectionView } from "../src/routes/protection-view";
import { ProtectConfigReader } from "../src/services/protect-config";
import { ProtectedPaymentService, type SendResult } from "../src/services/protected-payment-service";

const seller = Keypair.random().publicKey();
const buyer = Keypair.random().publicKey();
const NOW = 1_800_000_000_000;

/** A real envelope with one invokeHostFunction, so parsing and hashing are real. */
function envelope(source = buyer): Transaction {
  return new TransactionBuilder(new Account(source, "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM", function: "pay", args: [] }))
    .setTimeout(300)
    .build();
}

const link = {
  id: "lnk_1",
  reference: "ref1",
  sellerId: "sel_1",
  destination: seller,
  amount: "10",
  asset: { code: "USDC", issuer: buyer },
  status: "active",
  expiresAt: null,
  protection: { acceptSecs: 86_400, releaseSecs: 259_200 },
} as unknown as PaymentLink;

function order(over: Partial<ProtectedOrder> = {}): ProtectedOrder {
  return {
    orderId: "a".repeat(64),
    linkId: "lnk_1",
    buyer,
    seller,
    amount: "10",
    remaining: "10",
    state: "held",
    paidAt: NOW / 1000 - 10,
    acceptDeadline: NOW / 1000 + 100,
    releaseAt: null,
    ...over,
  } as ProtectedOrder;
}

function setup(options: { orders?: ProtectedOrder[]; send?: () => Promise<SendResult>; buildFails?: number[] } = {}) {
  const rows = new Map<string, ProtectedPreparedTx>();
  const tx = envelope();
  const failures = [...(options.buildFails ?? [])];
  const orderIds: string[] = [];
  let sends = 0;
  const call = async (input: { orderId: string }) => {
    orderIds.push(input.orderId);
    const code = failures.shift();
    if (code) throw new ProtectContractError(code);
    return { xdr: tx.toXDR(), hash: tx.hash().toString("hex"), networkPassphrase: Networks.TESTNET, feeStroops: 100, expiresAt: NOW / 1000 + 300 };
  };
  const service = new ProtectedPaymentService({
    links: { findById: async (id: string) => (id === "lnk_1" ? link : null) } as never,
    orders: { listByLink: async () => options.orders ?? [] } as never,
    prepared: {
      create: async (row: ProtectedPreparedTx) => void rows.set(row.id, { ...row }),
      findById: async (id: string) => (rows.has(id) ? { ...rows.get(id)! } : null),
      claimSubmission: async (id: string, hash: string) => {
        const row = rows.get(id)!;
        if (row.submittedTxHash) return false;
        row.submittedTxHash = hash;
        return true;
      },
      releaseSubmission: async (id: string) => void (rows.get(id)!.submittedTxHash = null),
    } as never,
    client: { buildPay: call, buildAccept: call, buildRefund: call, buildRelease: call, buildReclaim: call, buildConfirm: call },
    preflight: async () => ({ ok: true }),
    send: async () => {
      sends++;
      return options.send ? options.send() : { status: "PENDING" };
    },
    networkPassphrase: Networks.TESTNET,
    now: () => NOW,
  });
  return { service, rows, tx, orderIds, sends: () => sends };
}

describe("protected payments: prepare", () => {
  it("uses a fresh order id and retries once when the contract already has it", async () => {
    const { service, orderIds, rows } = setup({ buildFails: [6] });
    const prepared = await service.preparePay("lnk_1", buyer);
    expect(orderIds).toHaveLength(2);
    expect(orderIds[0]).not.toBe(orderIds[1]);
    expect(prepared.orderId).toBe(orderIds[1]);
    expect(rows.get(prepared.preparedId)).toMatchObject({ action: "pay", source: buyer, amount: "10" });
  });

  it("refuses a second payment, the seller paying themselves, and maps contract refusals", async () => {
    await expect(setup({ orders: [order()] }).service.preparePay("lnk_1", buyer)).rejects.toThrow("already_paid");
    await expect(setup().service.preparePay("lnk_1", seller)).rejects.toThrow("self_payment");
    await expect(setup({ buildFails: [3] }).service.preparePay("lnk_1", buyer)).rejects.toThrow("amount_above_cap");
  });

  it("lets only the link's seller act, and only in the right state", async () => {
    const { service } = setup({ orders: [order()] });
    await expect(service.prepareAccept("sel_other", "lnk_1", {})).rejects.toThrow("not_found");
    await expect(service.prepareRelease("sel_1", "lnk_1", {})).rejects.toThrow("not_accepted");
    await expect(service.prepareRefund("sel_1", "lnk_1", { amount: "10.0000001" })).rejects.toThrow("refund_exceeds_remaining");
    await expect(service.prepareRefund("sel_1", "lnk_1", { amount: "4" })).resolves.toMatchObject({ destination: buyer });
    const late = setup({ orders: [order({ acceptDeadline: NOW / 1000 - 1 })] });
    await expect(late.service.prepareAccept("sel_1", "lnk_1", {})).rejects.toThrow("accept_deadline_passed");
  });

  it("requires the order id when the link has duplicates", async () => {
    const { service } = setup({ orders: [order(), order({ orderId: "b".repeat(64) })] });
    await expect(service.prepareAccept("sel_1", "lnk_1", {})).rejects.toThrow("order_id_required");
  });
});

describe("protected payments: submit", () => {
  it("sends the prepared transaction once, however often it is posted", async () => {
    const { service, tx, sends } = setup();
    const { preparedId } = await service.preparePay("lnk_1", buyer);
    await service.submitPrepared("lnk_1", preparedId, tx.toXDR());
    await expect(service.submitPrepared("lnk_1", preparedId, tx.toXDR())).resolves.toMatchObject({ status: "pending" });
    expect(sends()).toBe(1);
  });

  it("refuses anything but the prepared transaction, and another link's id", async () => {
    const { service, tx, sends } = setup();
    const { preparedId } = await service.preparePay("lnk_1", buyer);
    await expect(service.submitPrepared("lnk_1", preparedId, envelope(seller).toXDR())).rejects.toThrow("not_the_prepared_transaction");
    await expect(service.submitPrepared("lnk_2", preparedId, tx.toXDR())).rejects.toThrow("not_found");
    await expect(service.submitPrepared("lnk_1", preparedId, "junk")).rejects.toThrow("invalid_xdr");
    expect(sends()).toBe(0);
  });

  it("can be retried after the network asks to try again", async () => {
    let attempt = 0;
    const { service, tx, sends } = setup({ send: async () => ({ status: attempt++ ? "PENDING" : "TRY_AGAIN_LATER" }) });
    const { preparedId } = await service.preparePay("lnk_1", buyer);
    await expect(service.submitPrepared("lnk_1", preparedId, tx.toXDR())).rejects.toThrow("try_again_later");
    await expect(service.submitPrepared("lnk_1", preparedId, tx.toXDR())).resolves.toMatchObject({ status: "pending" });
    expect(sends()).toBe(2);
  });
});

describe("protection on link responses", () => {
  it("leaves the buyer out of the public view and marks later orders duplicate", () => {
    const config = { contractId: "C1", view: null };
    const orders = [order({ orderId: "b".repeat(64), paidAt: 2 }), order({ paidAt: 1 })];
    const open = toProtectionView(link, orders, config, "public")!;
    expect(open.cap).toBeNull();
    expect(open.orders.map((o) => o.duplicate)).toEqual([false, true]);
    expect(open.orders[0]).not.toHaveProperty("buyer");
    expect(toProtectionView(link, orders, config, "seller")!.orders[0]).toHaveProperty("buyer", buyer);
    expect(toProtectionView({ protection: null }, orders, config, "seller")).toBeNull();
  });
});

describe("contract config and boot checks", () => {
  const raw = { token: "USDC_SAC", max_amount: 500_000_000n, min_accept_secs: 60n, max_accept_secs: 600n, min_release_secs: 60n, max_release_secs: 600n };

  it("caches the first good read and refuses another token's contract", async () => {
    let reads = 0;
    const good = new ProtectConfigReader({ contractId: "C1", usdc: "USDC_SAC", read: async () => (reads++, raw) });
    expect(await good.get()).toMatchObject({ cap: "50", acceptSecs: { min: 60, max: 600 } });
    await good.get();
    expect(reads).toBe(1);
    const wrong = new ProtectConfigReader({ contractId: "C1", usdc: "OTHER", read: async () => raw });
    expect(await wrong.get()).toBeNull();
  });

  it("does not boot on a typo or a missing contract id", () => {
    expect(() => parseProtectedPaymentsEnabled("yes")).toThrow("PROTECTED_PAYMENTS_ENABLED");
    expect(() => parseProtectContractId("G123", true)).toThrow("PROTECT_CONTRACT_ID");
    expect(parseProtectContractId("nonsense", false)).toBe("nonsense");
  });
});
