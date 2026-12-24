import type { Page } from "@playwright/test";
import { type Keypair, TransactionBuilder } from "@stellar/stellar-sdk";

/**
 * Answers the page as the Freighter extension would, signing with a throwaway testnet key that
 * stays in the test process. The app and its wallet kit run unmodified. The protocol is the
 * `window.postMessage` exchange in `@stellar/freighter-api`.
 */
export async function installWallet(page: Page, kp: Keypair): Promise<void> {
  await page.exposeFunction("__testSign", (xdr: string, passphrase: string) => {
    const tx = TransactionBuilder.fromXDR(xdr, passphrase);
    tx.sign(kp);
    return tx.toXDR();
  });
  await page.addInitScript((publicKey) => {
    const w = window as unknown as { __testSign: (xdr: string, passphrase: string) => Promise<string>; freighter: boolean };
    w.freighter = true;
    window.addEventListener("message", async ({ data }) => {
      if (data?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      const networkPassphrase = "Test SDF Network ; September 2015";
      const reply: Record<string, unknown> = {
        isConnected: true,
        isAllowed: true,
        publicKey,
        networkDetails: { network: "TESTNET", networkName: "Test Net", networkUrl: "", networkPassphrase },
      };
      if (data.type === "SUBMIT_TRANSACTION") {
        reply.signedTransaction = await w.__testSign(data.transactionXdr, data.networkPassphrase ?? networkPassphrase);
        reply.signerAddress = publicKey;
      }
      // "messagedId" is Freighter's own spelling.
      window.postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: data.messageId, ...reply }, "*");
    });
  }, kp.publicKey());
}

/** Picks Freighter in the wallet kit's dialog. */
export async function chooseFreighter(page: Page): Promise<void> {
  await page.getByText("Freighter", { exact: true }).first().click();
}
