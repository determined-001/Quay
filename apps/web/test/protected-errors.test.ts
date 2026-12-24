import { describe, expect, it } from "vitest";
import {
  CONTRACT_ERROR_NAMES,
  describeProtectedError,
  POST_SUBMIT_ERROR_CODES,
  protectedErrorCopy,
  toProtectedError,
} from "../lib/protected-errors";
import { CheckoutError } from "../lib/api";

describe("protected-errors", () => {
  it("maps every contract error code from 9.14 (1..16) to a non-empty sentence", () => {
    const entries = Object.entries(CONTRACT_ERROR_NAMES);
    expect(entries).toHaveLength(16);

    for (const [code, name] of entries) {
      expect(toProtectedError(new Error(`HostError: Error(Contract, #${code})`))).toBe(name);
      const copy = protectedErrorCopy(name, {
        cap: "50",
        remaining: "12.50",
        deadline: "Dec 25, 2026",
        date: "Dec 28, 2026",
      });
      expect(copy.length).toBeGreaterThan(10);
    }
  });

  it("classifies wallet rejection, unsupported wallet, and simulation failure with distinct copy", () => {
    const rejected = toProtectedError(new Error("User rejected the request"));
    const unsupported = toProtectedError(new Error("Unsupported wallet for Soroban contract call"));
    const simFailed = toProtectedError(new Error("Transaction simulation failed"));

    expect(rejected).toBe("user_rejected");
    expect(unsupported).toBe("unsupported_wallet");
    expect(simFailed).toBe("simulation_failed");

    const c1 = protectedErrorCopy(rejected);
    const c2 = protectedErrorCopy(unsupported);
    const c3 = protectedErrorCopy(simFailed);

    expect(c1).toContain("cancelled");
    expect(c2).toContain("Freighter or xBull");
    expect(c3).toContain("could not check");
    expect(new Set([c1, c2, c3]).size).toBe(3);
  });

  it("supports buyer and seller wording for AcceptDeadlinePassed", () => {
    expect(protectedErrorCopy("AcceptDeadlinePassed", { role: "buyer" })).toContain(
      "You can take the money back instead.",
    );
    expect(protectedErrorCopy("AcceptDeadlinePassed", { role: "seller" })).toContain(
      "The buyer can now take the money back.",
    );
  });

  it("extracts contract error codes from CheckoutError details", () => {
    const err = new CheckoutError("conflict", 409, "above cap", undefined, {
      contractErrorCode: 3,
    });
    expect(toProtectedError(err)).toBe("AmountAboveCap");
    expect(protectedErrorCopy("AmountAboveCap", { cap: "50" })).toContain("50 USDC limit");
  });

  it("never says 'Nothing was sent' for post-submit error codes", () => {
    for (const code of POST_SUBMIT_ERROR_CODES) {
      expect(protectedErrorCopy(code).toLowerCase()).not.toContain("nothing was sent");
    }
  });
});

describe("describeProtectedError", () => {
  it("reads the API's error names and never shows them", () => {
    const say = (status: number, detail: string, details = {}, action: "pay" | "reclaim" | "accept" = "pay") =>
      describeProtectedError(new CheckoutError("conflict", status, detail, undefined, details), { action });
    expect(say(409, "already_paid")).toContain("already moved on");
    expect(say(409, "release_not_due")).toContain("release window");
    expect(say(422, "self_payment")).toContain("your own link");
    expect(say(422, "Your wallet does not have 5 USDC available.", { reason: "buyer_insufficient_balance" })).toBe(
      "Your wallet does not have 5 USDC available. Nothing was sent.",
    );
    expect(say(422, "buyer_cannot_receive", { reason: "buyer_no_trustline" }, "reclaim")).toContain("stays held");
  });

  it("understands the plain objects wallets reject with", () => {
    expect(describeProtectedError({ code: -4, message: "User declined access" })).toContain("cancelled");
  });
});
