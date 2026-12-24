/**
 * Every signed step of a protected order, for buyer and seller: prepare, check, sign, submit, then
 * wait for the chain. Nothing is signed unless `checkPreparedContractCall` matches.
 */
import { api, CheckoutError, type ProtectedPrepared, type ProtectionView } from "./api";
import { checkPreparedContractCall, type ExpectedContractCall } from "./protected-tx";
import { signTransaction } from "./wallet";

/** The link's `protection` object, or null for an ordinary link. */
export function protectionOf(link: object): ProtectionView | null {
  const protection = (link as { protection?: Partial<ProtectionView> | null }).protection;
  return protection?.contractId && protection.orders ? (protection as ProtectionView) : null;
}

export async function signAndSubmit(
  linkId: string,
  /** A function when the server names the order, as it does for `pay`. */
  expected: ExpectedContractCall | ((prepared: ProtectedPrepared) => ExpectedContractCall),
  prepare: () => Promise<ProtectedPrepared>,
): Promise<{ txHash: string; orderId: string }> {
  const prepared = await prepare();
  const call = typeof expected === "function" ? expected(prepared) : expected;
  const mismatch = await checkPreparedContractCall(prepared, call);
  if (mismatch) throw new Error(`Not signed: the prepared transaction does not match (${mismatch}).`);
  const signed = await signTransaction(prepared.xdr, call.source);
  const { txHash } = await api.submitProtected(linkId, prepared.preparedId, signed);
  return { txHash, orderId: prepared.orderId };
}

/**
 * Prepares a call that a deadline has just unlocked. The contract reads the last ledger's time,
 * which trails the clock on screen, so a refusal in the first seconds means "not yet".
 */
export async function onceDue(
  prepare: () => Promise<ProtectedPrepared>,
  { tries = 6, everyMs = 3000 } = {},
): Promise<ProtectedPrepared> {
  for (let left = tries; ; left--) {
    try {
      return await prepare();
    } catch (err) {
      const early =
        err instanceof CheckoutError &&
        (err.detail === "accept_deadline_not_passed" || err.detail === "release_not_due");
      if (!early || left <= 1) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

/** Polls the link until `done` sees the change; false when the network is still catching up. */
export async function waitForOrder(
  linkId: string,
  orderId: string,
  done: (order: ProtectionView["orders"][number]) => boolean,
  { tries = 30, everyMs = 3000 } = {},
): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    await new Promise((resolve) => setTimeout(resolve, everyMs));
    const found = await api
      .getLink(linkId)
      .then(({ link }) => protectionOf(link)?.orders.find((o) => o.orderId === orderId))
      .catch(() => undefined);
    if (found && done(found)) return true;
  }
  return false;
}
