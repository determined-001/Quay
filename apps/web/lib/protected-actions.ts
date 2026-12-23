/**
 * The seller's side of a protected order: prepare, check, sign, submit, then wait
 * for the chain. Nothing is signed unless `checkPreparedContractCall` matches.
 */
import { api, type ProtectedPrepared, type ProtectionView } from "./api";
import { checkPreparedContractCall, type ExpectedContractCall } from "./protected-tx";
import { signTransaction } from "./wallet";

/** The link's `protection` object, or null for an ordinary link. */
export function protectionOf(link: object): ProtectionView | null {
  const protection = (link as { protection?: Partial<ProtectionView> | null }).protection;
  return protection?.contractId && protection.orders ? (protection as ProtectionView) : null;
}

export async function signAndSubmit(
  linkId: string,
  expected: ExpectedContractCall,
  prepare: () => Promise<ProtectedPrepared>,
): Promise<{ txHash: string }> {
  const prepared = await prepare();
  const mismatch = await checkPreparedContractCall(prepared, expected);
  if (mismatch) throw new Error(`Not signed: the prepared transaction does not match (${mismatch}).`);
  const signed = await signTransaction(prepared.xdr, expected.source);
  return api.submitProtected(linkId, prepared.preparedId, signed);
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
