import { CheckoutError } from "./api";

/**
 * Contract error codes defined by `quay-protect` (issue 9.14 / #636).
 *
 * TODO(9.19 / #641): Once `@checkout/soroban` exports the generated error code
 * table, import and re-export it here instead of keeping this local copy.
 */
export const CONTRACT_ERROR_NAMES = {
  1: "InvalidConfig",
  2: "InvalidAmount",
  3: "AmountAboveCap",
  4: "AcceptWindowOutOfBounds",
  5: "ReleaseWindowOutOfBounds",
  6: "OrderExists",
  7: "OrderNotFound",
  8: "NotHeld",
  9: "NotAccepted",
  10: "OrderClosed",
  11: "AcceptDeadlinePassed",
  12: "AcceptDeadlineNotPassed",
  13: "ReleaseNotDue",
  14: "RefundExceedsRemaining",
  15: "SelfPayment",
  16: "Overflow",
} as const;

export type ContractErrorCode = keyof typeof CONTRACT_ERROR_NAMES;
export type ContractErrorName = (typeof CONTRACT_ERROR_NAMES)[ContractErrorCode];

export type ProtectedErrorCode =
  // Wallet
  | "unsupported_wallet"
  | "user_rejected"
  | "wrong_network"
  // Prepare / simulation
  | "simulation_failed"
  | ContractErrorName
  // Balance / trustline
  | "insufficient_balance"
  | "missing_trustline"
  | "no_fee_balance"
  // Submit
  | "transaction_expired"
  | "submit_failed"
  // Fallback
  | "unavailable";

export const POST_SUBMIT_ERROR_CODES: ReadonlySet<ProtectedErrorCode> = new Set([
  "transaction_expired",
  "submit_failed",
  "unavailable",
]);

export interface ProtectedErrorContext {
  role?: "buyer" | "seller";
  cap?: string;
  remaining?: string;
  deadline?: string;
  date?: string;
  /** Names of supported wallets from the 2.30 matrix once merged. */
  supportedWallets?: string;
}

const CONTRACT_NAME_SET = new Set<string>(Object.values(CONTRACT_ERROR_NAMES));

function extractContractErrorCode(cause: unknown): ContractErrorName | null {
  if (cause instanceof CheckoutError) {
    const rawCode = cause.details.contractErrorCode ?? cause.details.errorCode;
    if (typeof rawCode === "number" && Object.hasOwn(CONTRACT_ERROR_NAMES, rawCode)) {
      return CONTRACT_ERROR_NAMES[rawCode as ContractErrorCode];
    }
    const rawName = cause.details.contractError ?? cause.details.reason;
    if (typeof rawName === "string" && CONTRACT_NAME_SET.has(rawName)) {
      return rawName as ContractErrorName;
    }
  }
  const msg = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const match = /Error\(Contract,\s*#(\d+)\)/.exec(msg);
  if (match) {
    const num = Number(match[1]);
    if (Object.hasOwn(CONTRACT_ERROR_NAMES, num)) {
      return CONTRACT_ERROR_NAMES[num as ContractErrorCode];
    }
  }
  return null;
}

/**
 * Classifies wallet, prepare/simulation, contract, balance, and submit failures
 * into a stable `ProtectedErrorCode`.
 */
export function toProtectedError(cause: unknown): ProtectedErrorCode {
  const contractErr = extractContractErrorCode(cause);
  if (contractErr) return contractErr;

  if (cause instanceof CheckoutError) {
    switch (cause.code) {
      case "wallet_rejected":
        return "user_rejected";
      case "wrong_network":
        return "wrong_network";
      case "insufficient_balance":
        return "insufficient_balance";
      case "missing_trustline":
        return "missing_trustline";
      case "refund_expired":
        return "transaction_expired";
      case "payment_rejected":
        return "submit_failed";
      case "unreachable":
      case "server_error":
        return "unavailable";
    }
  }

  const rawMsg = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const msg = rawMsg.toLowerCase();

  if (
    msg.includes("unsupported") &&
    (msg.includes("wallet") || msg.includes("soroban") || msg.includes("contract"))
  ) {
    return "unsupported_wallet";
  }
  if (msg.includes("user rejected") || msg.includes("user declined") || msg.includes("cancelled")) {
    return "user_rejected";
  }
  if (msg.includes("wrong network") || msg.includes("network passphrase")) {
    return "wrong_network";
  }
  if (msg.includes("simulation") || msg.includes("simulate")) {
    return "simulation_failed";
  }
  if (msg.includes("insufficient xlm") || msg.includes("no_fee_balance") || msg.includes("fee balance")) {
    return "no_fee_balance";
  }
  if (msg.includes("insufficient balance")) {
    return "insufficient_balance";
  }
  if (msg.includes("trustline")) {
    return "missing_trustline";
  }
  if (msg.includes("expired") || msg.includes("tx_too_late")) {
    return "transaction_expired";
  }
  if (msg.includes("submit")) {
    return "submit_failed";
  }

  return "unavailable";
}

/**
 * Plain-word copy for every `ProtectedErrorCode`.
 *
 * Pre-submit messages say "Nothing was sent." when no funds moved.
 * Post-submit messages (`transaction_expired`, `submit_failed`, `unavailable`)
 * never say "Nothing was sent." because the signed transaction may have landed.
 */
export function protectedErrorCopy(
  code: ProtectedErrorCode,
  context: ProtectedErrorContext = {},
): string {
  const wallets = context.supportedWallets ?? "Freighter or xBull";

  switch (code) {
    case "unsupported_wallet":
      return `This wallet can't sign this kind of payment yet. Use ${wallets}, or pay from your phone with the QR code.`;
    case "user_rejected":
      return "The wallet request was cancelled. Nothing was sent.";
    case "wrong_network":
      return "Your wallet is on the wrong Stellar network. Switch networks and try again. Nothing was sent.";
    case "simulation_failed":
      return "The network could not check this payment. Nothing was sent. Try again in a minute.";
    case "insufficient_balance":
      return "Your wallet does not have enough USDC for this payment. Nothing was sent.";
    case "missing_trustline":
      return "Your wallet needs a USDC trustline before it can make this payment. Nothing was sent.";
    case "no_fee_balance":
      return "Your wallet does not have enough XLM for the network fee. Nothing was sent.";
    case "transaction_expired":
      return "The signed transaction expired before the network accepted it. Refresh the order before trying again.";
    case "submit_failed":
      return "The network did not confirm this transaction. Refresh the order to check its status before trying again.";
    case "unavailable":
      return "The payment service could not be reached. Refresh the order to check its status and try again shortly.";
    // Contract error codes (9.14 / #636)
    case "InvalidConfig":
    case "AcceptWindowOutOfBounds":
    case "ReleaseWindowOutOfBounds":
    case "Overflow":
      return "This payment could not be prepared. Nothing was sent.";
    case "InvalidAmount":
      return "Enter an amount greater than zero. Nothing was sent.";
    case "AmountAboveCap":
      return context.cap
        ? `This is over the ${context.cap} USDC limit for protected payments. Nothing was sent.`
        : "This is over the limit for protected payments. Nothing was sent.";
    case "OrderExists":
      // Callers retry automatically with a fresh order id (5.57); fallback copy only.
      return "This payment could not be prepared with that order ID. Nothing was sent. Try again.";
    case "OrderNotFound":
      return "This protected order could not be found. Refresh the page. Nothing was sent.";
    case "NotHeld":
    case "NotAccepted":
    case "OrderClosed":
      return "This order has already moved on. Refresh to see where it stands. Nothing was sent.";
    case "AcceptDeadlinePassed":
      return context.role === "seller"
        ? "The time to accept has ended. The buyer can now take the money back. Nothing was sent."
        : "The seller's time to accept has ended. You can take the money back instead. Nothing was sent.";
    case "AcceptDeadlineNotPassed":
      return context.deadline
        ? `The seller still has until ${context.deadline} to accept. You can take the money back after that. Nothing was sent.`
        : "The seller's time to accept has not ended yet. You can take the money back after that. Nothing was sent.";
    case "ReleaseNotDue":
      return context.date
        ? `The money can be released on ${context.date}. Nothing was sent.`
        : "The release window has not ended yet. Nothing was sent.";
    case "RefundExceedsRemaining":
      return context.remaining
        ? `That is more than is left in this order (${context.remaining} USDC). Nothing was sent.`
        : "That is more than is left in this order. Nothing was sent.";
    case "SelfPayment":
      return "You can't pay your own link from the wallet it pays into. Nothing was sent.";
  }
}
