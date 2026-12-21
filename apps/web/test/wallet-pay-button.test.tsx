// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const wallet = vi.hoisted(() => ({
  connectWallet: vi.fn(),
  getWalletNetwork: vi.fn(),
  signTransaction: vi.fn(),
}));
const apiMock = vi.hoisted(() => ({
  getLink: vi.fn(),
  submitPayment: vi.fn(),
  getPayOptions: vi.fn(),
}));
/** What the mock SDK was asked to build: one entry per `TransactionBuilder`. */
interface BuiltTransaction {
  options: { timebounds?: { minTime: number; maxTime: number } };
  operations: Record<string, unknown>[];
  /** The argument of `setTimeout`, or null when it was not called. */
  timeout: number | null;
}
const sdk = vi.hoisted(() => ({ loadAccount: vi.fn(), memos: [] as string[], built: [] as BuiltTransaction[] }));

vi.mock("../lib/wallet", () => ({
  NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  connectWallet: wallet.connectWallet,
  getWalletNetwork: wallet.getWalletNetwork,
  signTransaction: wallet.signTransaction,
}));

vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return { ...actual, api: apiMock };
});

// Only the late path (after the link is confirmed payable) reaches the SDK.
vi.mock("@stellar/stellar-sdk", () => {
  class Builder {
    private readonly record: BuiltTransaction;
    constructor(_source: unknown, options: BuiltTransaction["options"]) {
      this.record = { options, operations: [], timeout: null };
      sdk.built.push(this.record);
    }
    addOperation(operation: Record<string, unknown>) {
      this.record.operations.push(operation);
      return this;
    }
    addMemo(memo: string) {
      sdk.memos.push(memo);
      return this;
    }
    setTimeout(seconds: number) {
      this.record.timeout = seconds;
      return this;
    }
    build() {
      return { toXDR: () => "UNSIGNED_XDR" };
    }
  }
  return {
    Horizon: { Server: class { loadAccount = sdk.loadAccount; } },
    Account: class {},
    Asset: Object.assign(
      class {
        constructor(
          readonly code: string,
          readonly issuer: string,
        ) {}
      },
      { native: () => ({ native: true }) },
    ),
    Memo: { text: (m: string) => m },
    Operation: {
      payment: (o: object) => ({ kind: "payment", ...o }),
      pathPaymentStrictReceive: (o: object) => ({ kind: "path", ...o }),
    },
    TransactionBuilder: Builder,
  };
});

import WalletPayButton, { buildPaymentXdr, type PaymentBuildContext } from "../app/components/WalletPayButton";
import { countdownMilestone, formatPayOption, sameAsset } from "../app/components/PayWithChoice";
import {
  CheckoutError,
  setServerSkewForTest,
  type LinkWithRequest,
  type PayOption,
  type PayOptions,
} from "../lib/api";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const PASSPHRASE = "Test SDF Network ; September 2015";
/** The 8.30 flag as the link response carries it (issue 5.47). */
const ENABLED: NonNullable<LinkWithRequest["pay"]> = { pathPayments: true, maxSlippageBps: 50 };

function link(
  over: Partial<LinkWithRequest["link"]> = {},
  pay?: LinkWithRequest["pay"],
): LinkWithRequest {
  return {
    link: { id: "lnk_1", status: "active", amount: "10", paidAmount: null, ...over },
    request: {
      uri: "web+stellar:pay?x",
      destination: "GSELLER",
      amount: "10",
      asset: { code: "USDC", issuer: ISSUER },
      memo: "ref_1",
    },
    ...(pay ? { pay } : {}),
  } as unknown as LinkWithRequest;
}

/** One 4.64 quote, with fresh timestamps so a long run never starts expired. */
function payOption(over: Partial<PayOption> = {}): PayOption {
  const now = Date.now();
  return {
    sourceAsset: { code: "XLM", issuer: null },
    sourceAmount: "24.1234567",
    sendMax: "24.3646913",
    path: [],
    quotedAt: now,
    expiresAt: now + 30_000,
    ...over,
  };
}

function payOptions(options: PayOption[] = [payOption()]): PayOptions {
  return { linkAsset: { code: "USDC", issuer: ISSUER }, amount: "10", options };
}

const fundedAccount = {
  sequence: "100",
  balances: [
    { asset_type: "native", balance: "50.0000000" },
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "100.0000000" },
  ],
};

describe("WalletPayButton", () => {
  let container: HTMLDivElement;
  let root: Root;
  const onSubmitted = vi.fn();

  async function mount(
    initial: LinkWithRequest = link(),
    buildTransaction?: (context: PaymentBuildContext) => Promise<string>,
  ) {
    await act(async () =>
      root.render(
        <WalletPayButton initial={initial} onSubmitted={onSubmitted} buildTransaction={buildTransaction} />,
      ),
    );
  }
  async function pay() {
    const button = container.querySelector("button")!;
    await act(async () => {
      button.click();
    });
  }
  const button = () => container.querySelector("button")!;
  const radios = () =>
    Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? null;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk.memos.length = 0;
    sdk.built.length = 0;
    wallet.connectWallet.mockResolvedValue("GBUYER");
    wallet.getWalletNetwork.mockResolvedValue({ network: "TESTNET", networkPassphrase: PASSPHRASE });
    wallet.signTransaction.mockResolvedValue("SIGNED_XDR");
    apiMock.getLink.mockResolvedValue(link());
    apiMock.submitPayment.mockResolvedValue({ txHash: "tx_abc" });
    // Default: one quoted alternative, so the choice renders unless a test
    // says otherwise.
    apiMock.getPayOptions.mockResolvedValue(payOptions());
    sdk.loadAccount.mockResolvedValue(fundedAccount);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("renders the cancelled copy when the wallet is dismissed at connect", async () => {
    wallet.connectWallet.mockResolvedValue(null);
    await mount();
    await pay();
    expect(alertText()).toBe("The wallet request was cancelled.");
    expect(apiMock.getLink).not.toHaveBeenCalled();
  });

  it("refuses a wallet on the wrong network before touching the API", async () => {
    wallet.getWalletNetwork.mockResolvedValue({ network: "PUBLIC", networkPassphrase: "Public Global Stellar Network ; September 2015" });
    await mount();
    await pay();
    expect(alertText()).toContain("wrong Stellar network");
    expect(apiMock.getLink).not.toHaveBeenCalled();
  });

  it("carries on when the wallet cannot report its network", async () => {
    wallet.getWalletNetwork.mockRejectedValue(new Error("unsupported"));
    await mount();
    await pay();
    expect(onSubmitted).toHaveBeenCalledWith("tx_abc");
  });

  it.each(["paid", "cancelled", "expired"] as const)("shows the unavailable copy when the link is %s", async (status) => {
    apiMock.getLink.mockResolvedValue(link({ status }));
    await mount();
    await pay();
    expect(alertText()).toContain("could not be prepared");
    expect(wallet.signTransaction).not.toHaveBeenCalled();
  });

  it("maps a CheckoutError from the API through apiErrorCode", async () => {
    const cases: Array<[ConstructorParameters<typeof CheckoutError>[0], string]> = [
      ["insufficient_balance", "does not have enough balance"],
      ["missing_trustline", "needs a trustline"],
      ["price_moved", "The price changed while you were signing. Get a new price and try again."],
      ["no_path", "not enough market depth to pay this in the selected asset right now. Pay in USDC instead."],
      ["wrong_network", "wrong Stellar network"],
      ["wallet_rejected", "The wallet request was cancelled."],
      // Not specially handled, so it falls to the default copy.
      ["payment_rejected", "could not be prepared"],
      ["server_error", "could not be prepared"],
    ];
    for (const [code, copy] of cases) {
      apiMock.submitPayment.mockRejectedValueOnce(new CheckoutError(code, 409, "x"));
      await mount();
      await pay();
      expect(alertText(), code).toContain(copy);
    }
  });

  it("treats an unexpected thrown value as unavailable", async () => {
    apiMock.getLink.mockRejectedValue(new Error("network down"));
    await mount();
    await pay();
    expect(alertText()).toContain("could not be prepared");
  });

  it("reports a cancelled signature as user_rejected", async () => {
    wallet.signTransaction.mockRejectedValue(new Error("User declined"));
    await mount();
    await pay();
    expect(alertText()).toBe("The wallet request was cancelled.");
    expect(apiMock.submitPayment).not.toHaveBeenCalled();
  });

  it("reports an unfunded wallet as insufficient_balance", async () => {
    sdk.loadAccount.mockRejectedValue(new Error("404"));
    await mount();
    await pay();
    expect(alertText()).toContain("does not have enough balance");
    expect(wallet.signTransaction).not.toHaveBeenCalled();
  });

  it("reports a wallet with no trustline as missing_trustline", async () => {
    sdk.loadAccount.mockResolvedValue({ sequence: "1", balances: [{ asset_type: "native", balance: "50.0000000" }] });
    await mount();
    await pay();
    expect(alertText()).toContain("needs a trustline");
  });

  it("reports a balance below the amount as insufficient_balance", async () => {
    sdk.loadAccount.mockResolvedValue({
      sequence: "1",
      balances: [
        { asset_type: "native", balance: "50.0000000" },
        { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "1.0000000" },
      ],
    });
    await mount();
    await pay();
    expect(alertText()).toContain("does not have enough balance");
  });

  it("only owes the outstanding amount on an underpaid link, and refuses a fully paid one", async () => {
    apiMock.getLink.mockResolvedValue(link({ status: "underpaid", paidAmount: "10" }));
    await mount();
    await pay();
    expect(alertText()).toContain("could not be prepared");
    expect(wallet.signTransaction).not.toHaveBeenCalled();
  });

  it("on success signs, submits the signed XDR and reports the hash with no error shown", async () => {
    await mount();
    await pay();

    expect(wallet.signTransaction).toHaveBeenCalledWith("UNSIGNED_XDR", "GBUYER");
    expect(apiMock.submitPayment).toHaveBeenCalledWith("lnk_1", "SIGNED_XDR");
    expect(onSubmitted).toHaveBeenCalledWith("tx_abc");
    expect(alertText()).toBeNull();
    expect(sdk.memos).toEqual(["ref_1"]);
  });

  it("clears a previous error when the buyer tries again", async () => {
    wallet.connectWallet.mockResolvedValueOnce(null);
    await mount();
    await pay();
    expect(alertText()).not.toBeNull();

    await pay();
    expect(alertText()).toBeNull();
    expect(onSubmitted).toHaveBeenCalledWith("tx_abc");
  });

  it("is disabled when told to be", async () => {
    await act(async () => root.render(<WalletPayButton initial={link()} disabled onSubmitted={onSubmitted} />));
    expect(container.querySelector("button")!.disabled).toBe(true);
  });

  describe("paying with another asset (issue 5.47)", () => {
    it("does not ask for options or show a choice when path payments are off", async () => {
      await mount();
      await pay();

      expect(apiMock.getPayOptions).not.toHaveBeenCalled();
      expect(container.querySelector("fieldset")).toBeNull();
      expect(onSubmitted).toHaveBeenCalledWith("tx_abc");
    });

    it("shows no choice when the merchant asked for the link asset only (issue 5.49)", async () => {
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      await act(async () =>
        root.render(<WalletPayButton initial={link({}, ENABLED)} linkAssetOnly onSubmitted={onSubmitted} />),
      );
      await pay();

      expect(apiMock.getPayOptions).not.toHaveBeenCalled();
      expect(container.querySelector("fieldset")).toBeNull();
      expect(onSubmitted).toHaveBeenCalledWith("tx_abc");
    });

    it("keeps the one-press flow when the account has no other options", async () => {
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      apiMock.getPayOptions.mockResolvedValue(payOptions([]));
      await mount();
      await pay();

      expect(apiMock.getPayOptions).toHaveBeenCalledWith("lnk_1", "GBUYER");
      expect(container.querySelector("fieldset")).toBeNull();
      expect(onSubmitted).toHaveBeenCalledWith("tx_abc");
    });

    it("falls back to the link asset when the quote request fails", async () => {
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      apiMock.getPayOptions.mockRejectedValue(new CheckoutError("server_error", 503, "down"));
      await mount();
      await pay();

      expect(container.querySelector("fieldset")).toBeNull();
      expect(onSubmitted).toHaveBeenCalledWith("tx_abc");
    });

    it("lists the link asset first, then each quote with its maximum", async () => {
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      await mount();
      await pay();

      const fieldset = container.querySelector("fieldset")!;
      expect(fieldset.querySelector("legend")!.textContent).toBe("Pay with");
      const inputs = radios();
      expect(inputs).toHaveLength(2);
      expect(inputs[0]!.checked).toBe(true);
      expect(inputs[0]!.closest("label")!.textContent).toBe("10 USDC");
      expect(inputs[1]!.closest("label")!.textContent).toBe(
        "about 24.1234567 XLM, at most 24.3646913 XLM",
      );
      expect(fieldset.textContent).toContain("Quote valid for");
      expect(fieldset.textContent).toContain("The QR code always pays in USDC.");
    });

    it("exposes one labelled radio group with a polite status region", async () => {
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      await mount();
      await pay();

      const fieldset = container.querySelector("fieldset")!;
      const inputs = radios();
      expect(new Set(inputs.map((input) => input.name)).size).toBe(1);
      // The group is entered at its first radio, so Tab and Shift+Tab move past
      // the whole choice rather than through every option.
      expect(document.activeElement).toBe(inputs[0]);
      // Spaced like the visible text: the computed name is not "10USDC".
      expect(inputs[0]!.getAttribute("aria-label")).toBe("10 USDC");

      const status = fieldset.querySelector('[role="status"]')!;
      expect(status.getAttribute("aria-live")).toBe("polite");
      // The once-a-second clock must not be in the live region.
      expect(status.textContent).not.toContain("Quote valid for");
    });

    it("moves the selection and the focus with the arrow keys", async () => {
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      await mount();
      await pay();

      radios()[0]!.focus();
      await act(async () => {
        radios()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      expect(radios()[1]!.checked).toBe(true);
      expect(document.activeElement).toBe(radios()[1]);

      await act(async () => {
        radios()[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      });
      expect(radios()[0]!.checked).toBe(true);
      expect(document.activeElement).toBe(radios()[0]);

      // Wrap-around, so the group never dead-ends.
      await act(async () => {
        radios()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      });
      expect(radios()[1]!.checked).toBe(true);
    });

    it("passes the chosen option to the builder and submits its transaction", async () => {
      const build = vi.fn(async (_context: PaymentBuildContext) => "UNSIGNED_XDR");
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      await mount(link(), build);
      await pay();

      await act(async () => radios()[1]!.click());
      expect(button().textContent).toBe("Pay with XLM");

      await pay();
      const context = build.mock.calls[0]![0] as PaymentBuildContext;
      expect(context.address).toBe("GBUYER");
      expect(context.payOption?.sourceAsset).toEqual({ code: "XLM", issuer: null });
      expect(context.payOption?.sendMax).toBe("24.3646913");
      expect(wallet.signTransaction).toHaveBeenCalledWith("UNSIGNED_XDR", "GBUYER");
      expect(apiMock.submitPayment).toHaveBeenCalledWith("lnk_1", "SIGNED_XDR");
      expect(onSubmitted).toHaveBeenCalledWith("tx_abc");
    });

    it("passes no path option when the buyer keeps the link asset", async () => {
      const build = vi.fn(async (_context: PaymentBuildContext) => "UNSIGNED_XDR");
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      await mount(link(), build);
      await pay();

      await act(async () => radios()[1]!.click());
      await act(async () => radios()[0]!.click());
      expect(button().textContent).toBe("Pay with USDC");

      await pay();
      expect((build.mock.calls[0]![0] as PaymentBuildContext).payOption).toBeNull();
    });

    it("re-quotes an expired quote and keeps the chosen asset", async () => {
      const soon = Date.now() + 300;
      const fresh = Date.now() + 60_000;
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      apiMock.getPayOptions
        .mockResolvedValueOnce(payOptions([payOption({ expiresAt: soon })]))
        .mockResolvedValueOnce(
          payOptions([payOption({ sourceAmount: "25.0000000", sendMax: "25.2500000", expiresAt: fresh })]),
        );

      await mount();
      await pay();
      await act(async () => radios()[1]!.click());
      expect(button().textContent).toBe("Pay with XLM");

      // One tick of the countdown carries the quote past its deadline.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
      });

      expect(apiMock.getPayOptions).toHaveBeenCalledTimes(2);
      expect(radios()[1]!.checked).toBe(true);
      expect(radios()[1]!.closest("label")!.textContent).toBe(
        "about 25.0000000 XLM, at most 25.2500000 XLM",
      );
      expect(button().textContent).toBe("Pay with XLM");
    });

    it("re-reads the link at press time, so a link settled elsewhere is refused", async () => {
      const build = vi.fn(async (_context: PaymentBuildContext) => "UNSIGNED_XDR");
      apiMock.getLink
        .mockResolvedValueOnce(link({}, ENABLED))
        .mockResolvedValueOnce(link({ status: "paid" }, ENABLED));
      await mount(link(), build);
      await pay();
      expect(container.querySelector("fieldset")).not.toBeNull();

      await pay();
      expect(alertText()).toContain("could not be prepared");
      expect(build).not.toHaveBeenCalled();
      expect(wallet.signTransaction).not.toHaveBeenCalled();
    });

    it("draws the amount just read, which is the amount the builder signs", async () => {
      const build = vi.fn(async (_context: PaymentBuildContext) => "UNSIGNED_XDR");
      apiMock.getLink
        .mockResolvedValueOnce(link({}, ENABLED))
        .mockResolvedValueOnce(link({ status: "underpaid", paidAmount: "4" }, ENABLED));
      await mount(link(), build);
      await pay();
      expect(radios()[0]!.closest("label")!.textContent).toBe("10 USDC");

      await pay();
      expect(radios()[0]!.closest("label")!.textContent).toBe("6 USDC");
      const context = build.mock.calls[0]![0] as PaymentBuildContext;
      expect(context.initial.link.status).toBe("underpaid");
      expect(context.initial.link.paidAmount).toBe("4");
    });

    it("pays with the chosen asset: one strict-receive path payment, expiring with the quote", async () => {
      apiMock.getLink.mockResolvedValue(link({}, ENABLED));
      const chosen = payOption();
      apiMock.getPayOptions.mockResolvedValue(payOptions([chosen]));
      await mount();
      await pay();
      await act(async () => radios()[1]!.click());
      await pay();

      expect(sdk.built).toHaveLength(1);
      const tx = sdk.built[0]!;
      expect(tx.operations).toEqual([
        {
          kind: "path",
          sendAsset: { native: true },
          sendMax: "24.3646913",
          destination: "GSELLER",
          destAsset: { code: "USDC", issuer: ISSUER },
          destAmount: "10",
          path: [],
        },
      ]);
      expect(tx.options.timebounds).toEqual({ minTime: 0, maxTime: Math.floor(chosen.expiresAt / 1000) });
      expect(tx.timeout).toBeNull();
      expect(sdk.memos).toEqual(["ref_1"]);
      expect(wallet.signTransaction).toHaveBeenCalledWith("UNSIGNED_XDR", "GBUYER");
      expect(onSubmitted).toHaveBeenCalledWith("tx_abc");
      expect(alertText()).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
//  The default builder with another asset (issue 5.48). What the transaction
//  contains is read back from real XDR in `payment-transaction.test.ts`; here
//  the SDK is the mock above, which records what the builder asked it to build.
// ---------------------------------------------------------------------------

describe("buildPaymentXdr: paying with another asset", () => {
  const NOW = 1_763_560_000_000;
  const XLM = { code: "XLM", issuer: null };
  const EURC = { code: "EURC", issuer: "GEURCISSUER" };
  const option = (over: Partial<PayOption> = {}): PayOption =>
    payOption({ quotedAt: NOW, expiresAt: NOW + 30_000, ...over });
  const build = (chosen: PayOption | null, initial: LinkWithRequest = link()) =>
    buildPaymentXdr({ address: "GBUYER", initial, payOption: chosen });
  const built = () => {
    expect(sdk.built).toHaveLength(1);
    return sdk.built[0]!;
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    sdk.memos.length = 0;
    sdk.built.length = 0;
    apiMock.getPayOptions.mockResolvedValue(payOptions([]));
    // A buyer who holds XLM and has no USDC trustline at all.
    sdk.loadAccount.mockResolvedValue({ sequence: "100", balances: [{ asset_type: "native", balance: "50.0000000" }] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends the transaction no later than the link does, and builds nothing after that", async () => {
    const usdc = option({ sourceAsset: { code: "USDC", issuer: ISSUER } });
    sdk.loadAccount.mockResolvedValue(fundedAccount);
    await build(usdc, link({ expiresAt: NOW + 60_000 }));
    expect(built().options.timebounds).toEqual({ minTime: 0, maxTime: NOW / 1000 + 60 });

    sdk.built.length = 0;
    await expect(build(usdc, link({ expiresAt: NOW }))).rejects.toMatchObject({ code: "unavailable" });
    expect(sdk.built).toEqual([]);
  });

  it("delivers only what an underpaid link still owes", async () => {
    await build(option({ sendMax: "14" }), link({ status: "underpaid", paidAmount: "4.25" }));
    expect(built().operations[0]).toMatchObject({ kind: "path", destAmount: "5.75", sendMax: "14" });
  });

  it("passes the option's path and source asset through, and keeps the memo", async () => {
    await build(option({ sourceAsset: XLM, path: [EURC] }));
    expect(built().operations[0]).toMatchObject({ kind: "path", path: [{ code: "EURC", issuer: "GEURCISSUER" }] });
    expect(sdk.memos).toEqual(["ref_1"]);
  });

  it("checks the balance of the asset the buyer pays with, not of the link's asset", async () => {
    // 50 XLM, no USDC trustline: fine for a path payment from XLM.
    await expect(build(option())).resolves.toBe("UNSIGNED_XDR");
  });

  it("refuses a wallet that holds less than sendMax, with the reserve and the fee counted", async () => {
    // 25 XLM covers 24.36 on its own, but not with the 1 XLM reserve and the fee.
    sdk.loadAccount.mockResolvedValue({ sequence: "100", balances: [{ asset_type: "native", balance: "25.0000000" }] });
    await expect(build(option())).rejects.toMatchObject({ code: "insufficient_balance" });
    expect(sdk.built).toEqual([]);

    // To the stroop: enough for sendMax + 1 XLM reserve + fee, and one stroop less is not.
    sdk.loadAccount.mockResolvedValue({ sequence: "100", balances: [{ asset_type: "native", balance: "25.3647012" }] });
    await expect(build(option())).rejects.toMatchObject({ code: "insufficient_balance" });
    sdk.loadAccount.mockResolvedValue({ sequence: "100", balances: [{ asset_type: "native", balance: "25.3647013" }] });
    await expect(build(option())).resolves.toBe("UNSIGNED_XDR");
  });

  it("refuses a wallet that does not hold the issued asset it would pay with", async () => {
    await expect(build(option({ sourceAsset: EURC, sendMax: "9.3" }))).rejects.toMatchObject({
      code: "missing_trustline",
    });
  });

  it("asks for a fresh quote when the chosen one has under ten seconds left, and builds from it", async () => {
    const fresh = option({ sourceAmount: "24", sendMax: "24.24", path: [EURC], expiresAt: NOW + 30_000 });
    apiMock.getPayOptions.mockResolvedValue(payOptions([option({ sourceAsset: EURC }), fresh]));

    await build(option({ expiresAt: NOW + 9_999 }));

    expect(apiMock.getPayOptions).toHaveBeenCalledWith("lnk_1", "GBUYER");
    const tx = built();
    expect(tx.operations[0]).toMatchObject({ kind: "path", sendMax: "24.24", path: [{ code: "EURC", issuer: "GEURCISSUER" }] });
    expect(tx.options.timebounds).toEqual({ minTime: 0, maxTime: (NOW + 30_000) / 1000 });
  });

  it("counts the time left on the server's clock, not the buyer's", async () => {
    // The buyer's clock is a minute slow: a quote that looks 30 seconds from
    // its expiry there ran out half a minute ago where it will be checked.
    setServerSkewForTest(60_000);
    try {
      apiMock.getPayOptions.mockResolvedValue(payOptions([option({ sendMax: "24.3", expiresAt: NOW + 90_000 })]));
      await build(option({ expiresAt: NOW + 30_000 }));
      expect(apiMock.getPayOptions).toHaveBeenCalledTimes(1);
      expect(built().options.timebounds?.maxTime).toBe((NOW + 90_000) / 1000);
    } finally {
      setServerSkewForTest(0);
    }
  });

  it("keeps a quote with exactly ten seconds left", async () => {
    await build(option({ expiresAt: NOW + 10_000 }));
    expect(apiMock.getPayOptions).not.toHaveBeenCalled();
    expect(built().options.timebounds?.maxTime).toBe((NOW + 10_000) / 1000);
  });

  it("builds nothing when the fresh quote would cost more than the buyer was shown", async () => {
    apiMock.getPayOptions.mockResolvedValue(payOptions([option({ sendMax: "24.3646914" })]));
    await expect(build(option({ expiresAt: NOW + 2_000 }))).rejects.toMatchObject({ code: "quote_changed" });
    expect(sdk.built).toEqual([]);
  });

  it("builds nothing when the asset is no longer offered", async () => {
    apiMock.getPayOptions.mockResolvedValue(payOptions([option({ sourceAsset: EURC })]));
    await expect(build(option({ expiresAt: NOW - 1 }))).rejects.toMatchObject({ code: "quote_changed" });
    expect(sdk.built).toEqual([]);
  });

  it("does not guess when the fresh quote cannot be had", async () => {
    apiMock.getPayOptions.mockRejectedValue(new CheckoutError("server_error", 503, "horizon_unavailable"));
    await expect(build(option({ expiresAt: NOW + 1_000 }))).rejects.toBeInstanceOf(CheckoutError);
    expect(sdk.built).toEqual([]);
  });

  it("does not mistake an issued asset for the link asset by its code alone", async () => {
    // The wallet holds the link's USDC, not another issuer's. A USDC from
    // another issuer is another asset, so this is a path payment and is refused
    // for the missing trustline, not built as a plain payment.
    sdk.loadAccount.mockResolvedValue(fundedAccount);
    await expect(
      build(option({ sourceAsset: { code: "USDC", issuer: "GOTHERISSUER" }, sendMax: "10.05" })),
    ).rejects.toMatchObject({ code: "missing_trustline" });
    expect(sdk.built).toEqual([]);
  });

  it("pays with a plain payment when the chosen option is the link's own asset", async () => {
    sdk.loadAccount.mockResolvedValue(fundedAccount);
    await build(option({ sourceAsset: { code: "USDC", issuer: ISSUER }, sourceAmount: "10", sendMax: "10", expiresAt: NOW + 1 }));
    const tx = built();
    expect(tx.operations).toEqual([{ kind: "payment", destination: "GSELLER", asset: { code: "USDC", issuer: ISSUER }, amount: "10" }]);
    expect(tx.options.timebounds).toEqual({ minTime: 0, maxTime: NOW / 1000 + 300 });
    // Nothing is quoted for a plain payment, so its expiry does not matter.
    expect(apiMock.getPayOptions).not.toHaveBeenCalled();
  });
});

describe("PayWithChoice helpers", () => {
  it("treats an asset as itself only when code and issuer both match", () => {
    expect(sameAsset({ code: "XLM", issuer: null }, { code: "XLM", issuer: null })).toBe(true);
    expect(sameAsset({ code: "USDC", issuer: ISSUER }, { code: "USDC", issuer: ISSUER })).toBe(true);
    expect(sameAsset({ code: "USDC", issuer: ISSUER }, { code: "USDC", issuer: null })).toBe(false);
    expect(sameAsset({ code: "USDC", issuer: ISSUER }, { code: "EURC", issuer: ISSUER })).toBe(false);
  });

  it("formats a quote as the about/at-most pair the buyer is shown", () => {
    expect(formatPayOption(payOption())).toBe("about 24.1234567 XLM, at most 24.3646913 XLM");
  });

  it("announces only actionable thresholds, never the ticking clock", () => {
    expect(countdownMilestone(120_000)).toBeNull();
    expect(countdownMilestone(60_000)).toBe("Quote expires in under a minute.");
    expect(countdownMilestone(30_000)).toBe("Quote expires in under 30 seconds.");
    expect(countdownMilestone(10_000)).toBe("Quote expires in under 10 seconds.");
    expect(countdownMilestone(0)).toBe("Quote expired — getting a new price.");
  });
});
