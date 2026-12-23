import { describe, expect, it } from "vitest";
import {
  InMemoryProtectedPayments,
  reduceProtectEvents,
  type ProtectionConfig,
} from "../src/index";

const usdc = { code: "USDC", issuer: "GISSUER" };
const config: ProtectionConfig = {
  contractId: "CPROTECT",
  token: usdc,
  bounds: {
    maxAmount: "50",
    minAcceptSecs: 60,
    maxAcceptSecs: 7_776_000,
    minReleaseSecs: 60,
    maxReleaseSecs: 7_776_000,
  },
};

const orderId = "a".repeat(64);

describe("InMemoryProtectedPayments", () => {
  it("runs pay, accept, partial refund, and confirm", async () => {
    const fake = new InMemoryProtectedPayments(config);
    fake.setLedgerTime(1_700_000_000);
    const pay = await fake.preparePay({
      buyer: "GBUYER",
      seller: "GSELLER",
      orderId,
      amount: "10",
      acceptSecs: 3600,
      releaseSecs: 7200,
      maxTime: 1_700_003_600,
    });
    fake.execute(pay, "GBUYER");

    const accept = await fake.prepareAccept({
      seller: "GSELLER",
      orderId,
      maxTime: 1_700_003_600,
    });
    fake.execute(accept, "GSELLER");

    const refund = await fake.prepareRefund({
      seller: "GSELLER",
      orderId,
      amount: "2",
      maxTime: 1_700_003_600,
    });
    fake.execute(refund, "GSELLER");

    const confirm = await fake.prepareConfirm({
      buyer: "GBUYER",
      orderId,
      maxTime: 1_700_003_600,
    });
    fake.execute(confirm, "GBUYER");

    const order = await fake.getOrder(orderId);
    expect(order?.state).toBe("released");
    expect(order?.remaining).toBe("0");
    expect(order?.refundedTotal).toBe("2");
    expect(order?.releasedAmount).toBe("8");
  });

  it("rejects wrong signers", async () => {
    const fake = new InMemoryProtectedPayments(config);
    const pay = await fake.preparePay({
      buyer: "GBUYER",
      seller: "GSELLER",
      orderId,
      amount: "10",
      acceptSecs: 3600,
      releaseSecs: 7200,
      maxTime: 1_700_003_600,
    });
    expect(() => fake.execute(pay, "GSELLER")).toThrow();
    fake.execute(pay, "GBUYER");

    const accept = await fake.prepareAccept({
      seller: "GSELLER",
      orderId,
      maxTime: 1_700_003_600,
    });
    expect(() => fake.execute(accept, "GBUYER")).toThrow();
  });

  it("emits events that reduce to the fake order state", async () => {
    const fake = new InMemoryProtectedPayments(config);
    fake.setLedgerTime(1_700_000_000);
    const pay = await fake.preparePay({
      buyer: "GBUYER",
      seller: "GSELLER",
      orderId,
      amount: "10",
      acceptSecs: 3600,
      releaseSecs: 7200,
      maxTime: 1_700_003_600,
    });
    fake.execute(pay, "GBUYER");
    const accept = await fake.prepareAccept({
      seller: "GSELLER",
      orderId,
      maxTime: 1_700_003_600,
    });
    fake.execute(accept, "GSELLER");
    fake.setLedgerTime(1_700_010_800);
    const release = await fake.prepareRelease({
      source: "GANYONE",
      orderId,
      maxTime: 1_700_014_400,
    });
    fake.execute(release, "GANYONE");

    const page = await fake.fetchEvents({ cursor: "0" }, 100);
    const reduced = reduceProtectEvents(page.events, usdc);
    expect(reduced.orders.get(orderId)?.state).toBe("released");
  });

  it("runs reclaim after the accept deadline", async () => {
    const fake = new InMemoryProtectedPayments(config);
    fake.setLedgerTime(1_700_000_000);
    const pay = await fake.preparePay({
      buyer: "GBUYER",
      seller: "GSELLER",
      orderId,
      amount: "10",
      acceptSecs: 60,
      releaseSecs: 120,
      maxTime: 1_700_003_600,
    });
    fake.execute(pay, "GBUYER");
    fake.setLedgerTime(1_700_000_061);
    const reclaim = await fake.prepareReclaim({
      source: "GANYONE",
      orderId,
      maxTime: 1_700_003_600,
    });
    fake.execute(reclaim, "GANYONE");
    expect((await fake.getOrder(orderId))?.state).toBe("reclaimed");
  });

  it("rejects invalid pay preconditions", async () => {
    const fake = new InMemoryProtectedPayments(config);
    await expect(fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "0",
      acceptSecs: 60, releaseSecs: 120, maxTime: 1_700_003_600,
    })).rejects.toMatchObject({ contractErrorCode: 2 });
    await expect(fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "51",
      acceptSecs: 60, releaseSecs: 120, maxTime: 1_700_003_600,
    })).rejects.toMatchObject({ contractErrorCode: 3 });
    await expect(fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 59, releaseSecs: 120, maxTime: 1_700_003_600,
    })).rejects.toMatchObject({ contractErrorCode: 4 });
    await expect(fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 60, releaseSecs: 59, maxTime: 1_700_003_600,
    })).rejects.toMatchObject({ contractErrorCode: 5 });
    await expect(fake.preparePay({
      buyer: "GBUYER", seller: "GBUYER", orderId, amount: "10",
      acceptSecs: 60, releaseSecs: 120, maxTime: 1_700_003_600,
    })).rejects.toMatchObject({ contractErrorCode: 15 });
  });

  it("rejects wrong refund and confirm signers and terminal operations", async () => {
    const fake = new InMemoryProtectedPayments(config);
    const pay = await fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1_700_003_600,
    });
    fake.execute(pay, "GBUYER");
    const refund = await fake.prepareRefund({
      seller: "GSELLER", orderId, amount: "2", maxTime: 1_700_003_600,
    });
    expect(() => fake.execute(refund, "GBUYER")).toThrow();
    await expect(fake.prepareRefund({
      seller: "GSELLER", orderId, amount: "11", maxTime: 1_700_003_600,
    })).rejects.toMatchObject({ contractErrorCode: 14 });

    await expect(fake.prepareConfirm({
      buyer: "GBUYER", orderId, maxTime: 1_700_003_600,
    })).rejects.toMatchObject({ contractErrorCode: 9 });
    await fake.prepareAccept({
      seller: "GSELLER", orderId, maxTime: 1_700_003_600,
    }).then((accept) => fake.execute(accept, "GSELLER"));
    await expect(fake.prepareConfirm({
      buyer: "GSELLER", orderId, maxTime: 1_700_003_600,
    })).rejects.toBeInstanceOf(Error);
  });

  it("supports cursor paging and rejects bad cursors", async () => {
    const fake = new InMemoryProtectedPayments(config);
    const pay = await fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1_700_003_600,
    });
    fake.execute(pay, "GBUYER");
    const first = await fake.fetchEvents({ cursor: "0" }, 1);
    expect(first.events).toHaveLength(1);
    const second = await fake.fetchEvents({ cursor: first.cursor }, 1);
    expect(second.events).toHaveLength(0);
    await expect(fake.fetchEvents({ cursor: "missing" }, 1))
      .rejects.toMatchObject({ code: "cursor_out_of_range" });
  });

  it("keeps 200 lifecycle sequences reducible", async () => {
    for (let i = 0; i < 200; i++) {
      const id = i.toString(16).padStart(64, "0");
      const fake = new InMemoryProtectedPayments(config);
      fake.setLedgerTime(1_700_000_000 + i);
      const pay = await fake.preparePay({
        buyer: `GBUYER${i}`, seller: `GSELLER${i}`, orderId: id, amount: "10",
        acceptSecs: 3600, releaseSecs: 7200, maxTime: 1_700_003_600,
      });
      fake.execute(pay, `GBUYER${i}`);
      if (i % 3 === 0) {
        const accept = await fake.prepareAccept({
          seller: `GSELLER${i}`, orderId: id, maxTime: 1_700_003_600,
        });
        fake.execute(accept, `GSELLER${i}`);
        fake.setLedgerTime(1_700_010_800 + i);
        const release = await fake.prepareRelease({
          source: "GANYONE", orderId: id, maxTime: 1_700_014_400,
        });
        fake.execute(release, "GANYONE");
      } else if (i % 3 === 1) {
        fake.setLedgerTime(1_700_003_601 + i);
        const reclaim = await fake.prepareReclaim({
          source: "GANYONE", orderId: id, maxTime: 1_700_007_200,
        });
        fake.execute(reclaim, "GANYONE");
      } else {
        const refund = await fake.prepareRefund({
          seller: `GSELLER${i}`, orderId: id, amount: "10",
          maxTime: 1_700_003_600,
        });
        fake.execute(refund, `GSELLER${i}`);
      }
      const page = await fake.fetchEvents({ startLedger: 1 }, 100);
      const reduced = reduceProtectEvents(page.events, usdc);
      expect(reduced.orders.get(id)?.state).toBe(
        i % 3 === 0 ? "released" : i % 3 === 1 ? "reclaimed" : "refunded",
      );
    }
  });

  it("covers preparation errors and terminal-state checks", async () => {
    const fake = new InMemoryProtectedPayments(config);

    await expect(fake.prepareAccept({ seller: "GSELLER", orderId: "missing", maxTime: 1 }))
      .rejects.toMatchObject({ contractErrorCode: 7 });
    await expect(fake.prepareRefund({ seller: "GSELLER", orderId: "missing", amount: "1", maxTime: 1 }))
      .rejects.toMatchObject({ contractErrorCode: 7 });
    await expect(fake.prepareReclaim({ source: "GANYONE", orderId: "missing", maxTime: 1 }))
      .rejects.toMatchObject({ contractErrorCode: 7 });
    await expect(fake.prepareConfirm({ buyer: "GBUYER", orderId: "missing", maxTime: 1 }))
      .rejects.toMatchObject({ contractErrorCode: 7 });
    await expect(fake.prepareRelease({ source: "GANYONE", orderId: "missing", maxTime: 1 }))
      .rejects.toMatchObject({ contractErrorCode: 7 });

    const pay = await fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    });
    fake.execute(pay, "GBUYER");

    await expect(fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 6 });
    await expect(fake.prepareAccept({
      seller: "OTHER", orderId, maxTime: 1,
    })).rejects.toMatchObject({ code: "contract_error" });
    await expect(fake.prepareRefund({
      seller: "OTHER", orderId, amount: "1", maxTime: 1,
    })).rejects.toMatchObject({ code: "contract_error" });
    await expect(fake.prepareRefund({
      seller: "GSELLER", orderId, amount: "bad", maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 2 });
    await expect(fake.prepareRefund({
      seller: "GSELLER", orderId, amount: "0", maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 2 });
    await expect(fake.prepareReclaim({
      source: "GANYONE", orderId, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 12 });
    await expect(fake.prepareRelease({
      source: "GANYONE", orderId, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 9 });

    const accept = await fake.prepareAccept({
      seller: "GSELLER", orderId, maxTime: 1,
    });
    const held = await fake.getOrder(orderId);
    if (held) held.releaseSecs = null;
    expect(() => fake.execute(accept, "GSELLER")).toThrow();

    await expect(fake.prepareReclaim({
      source: "GANYONE", orderId, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 12 });
    await expect(fake.prepareRefund({
      seller: "GSELLER", orderId, amount: "1", maxTime: 1,
    })).resolves.toBeTruthy();

    await expect(fake.prepareConfirm({
      buyer: "GBUYER", orderId, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 9 });
    await expect(fake.prepareConfirm({
      buyer: "GBUYER", orderId, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 9 });
    await expect(fake.prepareRelease({
      source: "GANYONE", orderId, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 9 });
  });

  it("covers execute and ledger edge cases", async () => {
    await expect(new InMemoryProtectedPayments(config).fetchEvents(
      { cursor: "" }, 0,
    )).rejects.toMatchObject({ code: "simulation_failed" });

    const fake = new InMemoryProtectedPayments(config);
    await fake.ledgerNow();
    const empty = await fake.fetchEvents({ cursor: "" }, 10);
    expect(empty.cursor).toBe("");
    expect(empty.latestLedger).toBe(1);
    expect(empty.oldestLedger).toBe(1);

    const pay = await fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    });
    expect(() => fake.execute(pay, "OTHER")).toThrow();
    fake.execute(pay, "GBUYER");
    expect(() => fake.execute(pay, "GBUYER")).toThrow();

    expect(() => fake.execute({
      fn: "pay",
      orderId: "different",
      xdr: "fake",
      hash: "missing",
      maxTime: 1,
      feeStroops: 100,
    }, "GBUYER")).toThrow();
    expect(() => fake.execute({
      fn: "refund",
      orderId,
      xdr: "fake",
      hash: "missing",
      maxTime: 1,
      feeStroops: 100,
    }, "GSELLER")).toThrow();
  });

  it("rejects deadline and release-time boundary calls", async () => {
    const fake = new InMemoryProtectedPayments(config);
    fake.setLedgerTime(1_700_000_060);
    const pay = await fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 60, releaseSecs: 120, maxTime: 1,
    });
    fake.execute(pay, "GBUYER");

    await expect(fake.prepareReclaim({
      source: "GANYONE", orderId, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 12 });
    fake.setLedgerTime(1_700_000_121);
    await expect(fake.prepareAccept({
      seller: "GSELLER", orderId, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 11 });
    await fake.prepareRefund({
      seller: "GSELLER", orderId, amount: "1", maxTime: 1,
    }).then((refund) => fake.execute(refund, "GSELLER"));

    const exact = new InMemoryProtectedPayments(config);
    exact.setLedgerTime(Number.MAX_SAFE_INTEGER - 100);
    await expect(exact.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 16 });
  });

  it("covers execute state branches and cursor fallback paths", async () => {
    const fake = new InMemoryProtectedPayments(config);
    expect(await fake.getOrder("missing")).toBeNull();
    expect((await fake.fetchEvents({ cursor: "0" }, 10)).cursor).toBe("0");
    expect((await fake.fetchEvents({ startLedger: 999 }, 10)).events).toEqual([]);

    const pay = await fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    });
    fake.execute(pay, "GBUYER");

    const accept = await fake.prepareAccept({
      seller: "GSELLER", orderId, maxTime: 1,
    });
    expect(() => fake.execute(accept, "OTHER")).toThrow();
    fake.execute(accept, "GSELLER");

    await expect(fake.prepareRefund({
      seller: "GSELLER", orderId, amount: "1", maxTime: 1,
    })).resolves.toBeTruthy();
    const refund = await fake.prepareRefund({
      seller: "GSELLER", orderId, amount: "1", maxTime: 1,
    });
    expect(() => fake.execute(refund, "OTHER")).toThrow();

    const confirm = await fake.prepareConfirm({
      buyer: "GBUYER", orderId, maxTime: 1,
    });
    expect(() => fake.execute(confirm, "OTHER")).toThrow();
    fake.execute(confirm, "GBUYER");
    await expect(fake.prepareRefund({
      seller: "GSELLER", orderId, amount: "1", maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 10 });

    expect(() => fake.execute({
      fn: "reclaim",
      orderId,
      xdr: "fake",
      hash: "missing",
      maxTime: 1,
      feeStroops: 100,
    }, "GANYONE")).toThrow();

    expect(() => fake.execute({
      fn: "release",
      orderId,
      xdr: "fake",
      hash: "missing",
      maxTime: 1,
      feeStroops: 100,
    }, "GANYONE")).toThrow();

    const overflowFake = new InMemoryProtectedPayments(config);
    overflowFake.setLedgerTime(Number.MAX_SAFE_INTEGER - 100);
    await expect(overflowFake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId: "b".repeat(64),
      amount: "10", acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 16 });
  });

  it("covers deadline shifts and execute-time rechecks", async () => {
    const fake = new InMemoryProtectedPayments(config);
    fake.setLedgerTime(1_700_000_000);
    const pay = await fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 60, releaseSecs: 120, maxTime: 1,
    });
    fake.execute(pay, "GBUYER");

    const accept = await fake.prepareAccept({
      seller: "GSELLER", orderId, maxTime: 1,
    });
    fake.setLedgerTime(1_700_000_061);
    expect(() => fake.execute(accept, "GSELLER")).toThrow();

    const reclaimFake = new InMemoryProtectedPayments(config);
    reclaimFake.setLedgerTime(1_700_000_000);
    const reclaimPay = await reclaimFake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId: "c".repeat(64), amount: "10",
      acceptSecs: 60, releaseSecs: 120, maxTime: 1,
    });
    reclaimFake.execute(reclaimPay, "GBUYER");
    reclaimFake.setLedgerTime(1_700_000_061);
    const reclaim = await reclaimFake.prepareReclaim({
      source: "GANYONE", orderId: "c".repeat(64), maxTime: 1,
    });
    reclaimFake.setLedgerTime(1_700_000_060);
    expect(() => reclaimFake.execute(reclaim, "GANYONE")).toThrow();

    const releaseFake = new InMemoryProtectedPayments(config);
    releaseFake.setLedgerTime(1_700_000_000);
    const releasePay = await releaseFake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId: "d".repeat(64), amount: "10",
      acceptSecs: 60, releaseSecs: 120, maxTime: 1,
    });
    releaseFake.execute(releasePay, "GBUYER");
    const releaseAccept = await releaseFake.prepareAccept({
      seller: "GSELLER", orderId: "d".repeat(64), maxTime: 1,
    });
    releaseFake.execute(releaseAccept, "GSELLER");
    releaseFake.setLedgerTime(1_700_000_120);
    const release = await releaseFake.prepareRelease({
      source: "GANYONE", orderId: "d".repeat(64), maxTime: 1,
    });
    releaseFake.setLedgerTime(1_700_000_119);
    expect(() => releaseFake.execute(release, "GANYONE")).toThrow();

    const refundFake = new InMemoryProtectedPayments(config);
    const refundPay = await refundFake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId: "e".repeat(64), amount: "10",
      acceptSecs: 60, releaseSecs: 120, maxTime: 1,
    });
    refundFake.execute(refundPay, "GBUYER");
    const refund = await refundFake.prepareRefund({
      seller: "GSELLER", orderId: "e".repeat(64), amount: "1", maxTime: 1,
    });
    const refundOrder = await refundFake.getOrder("e".repeat(64));
    if (refundOrder) refundOrder.remaining = "0";
    expect(() => refundFake.execute(refund, "GSELLER")).toThrow();
  });

  it("covers prepared-detail mutation and terminal accept paths", async () => {
    const fake = new InMemoryProtectedPayments(config);
    const pay = await fake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId, amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    });
    const internals = fake as unknown as {
      payDetails: Map<string, { buyer: string; seller: string; amount: string; acceptSecs: number; releaseSecs: number }>;
    };
    const payDetail = internals.payDetails.get(pay.hash);
    if (payDetail) payDetail.amount = "0";
    expect(() => fake.execute(pay, "GBUYER")).toThrow();

    const fake2 = new InMemoryProtectedPayments(config);
    const pay2 = await fake2.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId: "f".repeat(64), amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    });
    const internals2 = fake2 as unknown as {
      payDetails: Map<string, { buyer: string; seller: string; amount: string; acceptSecs: number; releaseSecs: number }>;
    };
    const payDetail2 = internals2.payDetails.get(pay2.hash);
    if (payDetail2) payDetail2.amount = "51";
    expect(() => fake2.execute(pay2, "GBUYER")).toThrow();

    const acceptFake = new InMemoryProtectedPayments(config);
    acceptFake.setLedgerTime(1_700_000_000);
    const acceptPay = await acceptFake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId: "1".repeat(64), amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    });
    acceptFake.execute(acceptPay, "GBUYER");
    const firstAccept = await acceptFake.prepareAccept({
      seller: "GSELLER", orderId: "1".repeat(64), maxTime: 1,
    });
    acceptFake.execute(firstAccept, "GSELLER");
    await expect(acceptFake.prepareAccept({
      seller: "GSELLER", orderId: "1".repeat(64), maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 8 });
    await expect(acceptFake.prepareReclaim({
      source: "GANYONE", orderId: "1".repeat(64), maxTime: 1,
    })).rejects.toMatchObject({ contractErrorCode: 8 });

    acceptFake.setLedgerTime(1_700_010_800);
    await expect(acceptFake.prepareRelease({
      source: "GANYONE", orderId: "1".repeat(64), maxTime: 1,
    })).resolves.toBeTruthy();

    const refundFake = new InMemoryProtectedPayments(config);
    const refundPay = await refundFake.preparePay({
      buyer: "GBUYER", seller: "GSELLER", orderId: "2".repeat(64), amount: "10",
      acceptSecs: 3600, releaseSecs: 7200, maxTime: 1,
    });
    refundFake.execute(refundPay, "GBUYER");
    const refund = await refundFake.prepareRefund({
      seller: "GSELLER", orderId: "2".repeat(64), amount: "1", maxTime: 1,
    });
    const refundInternals = refundFake as unknown as {
      refundDetails: Map<string, string>;
    };
    refundInternals.refundDetails.set(refund.hash, "0");
    expect(() => refundFake.execute(refund, "GSELLER")).toThrow();
  });
});
