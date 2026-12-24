import { type Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { testnetApiUrl } from "../urls";

async function step(linkId: string, action: string, signer: Keypair, body: object, token?: string): Promise<void> {
  const post = async (path: string, payload: object) => {
    const res = await fetch(`${testnetApiUrl()}/links/${linkId}/protected/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
    return (await res.json()) as { preparedId: string; xdr: string; networkPassphrase: string };
  };
  const prepared = await post(action, body);
  const tx = TransactionBuilder.fromXDR(prepared.xdr, prepared.networkPassphrase);
  tx.sign(signer);
  await post("submit", { preparedId: prepared.preparedId, signedXdr: tx.toXDR() });
}

async function reached(linkId: string, state: string): Promise<void> {
  for (const until = Date.now() + 90_000; Date.now() < until; await new Promise((r) => setTimeout(r, 2000))) {
    const { link } = (await (await fetch(`${testnetApiUrl()}/links/${linkId}`)).json()) as {
      link: { protection: { orders: { state: string }[] } };
    };
    if (link.protection.orders[0]?.state === state) return;
  }
  throw new Error(`The order never became ${state}`);
}

/** Gets an order to "accepted" without the browser, for tests about what comes after. */
export async function payAndAccept(o: { linkId: string; buyer: Keypair; seller: Keypair; sellerToken: string }) {
  await step(o.linkId, "pay", o.buyer, { buyer: o.buyer.publicKey() });
  await reached(o.linkId, "held");
  await step(o.linkId, "accept", o.seller, {}, o.sellerToken);
  await reached(o.linkId, "accepted");
}
