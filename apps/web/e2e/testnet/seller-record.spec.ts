import { expect, test, type Page } from "@playwright/test";
import type { Keypair } from "@stellar/stellar-sdk";
import { newAccount } from "../../../api/scripts/lib/testnet";
import { testnetApiUrl } from "../urls";
import { chooseFreighter, installWallet } from "./wallet";

/** What a stranger can read about a seller, before and after the seller changes their mind. */
test.describe.configure({ timeout: 120_000 });

async function openSettings(page: Page, seller: Keypair) {
  await installWallet(page, seller);
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await chooseFreighter(page);
  await page.getByRole("button", { name: "Settings" }).first().click();
}

test("a seller chooses whether their page lists transactions", async ({ page }) => {
  const seller = await newAccount();
  const listed = async () => {
    const res = await fetch(`${testnetApiUrl()}/sellers/${seller.publicKey()}/record`);
    return ((await res.json()) as { transactionsPublic: boolean }).transactionsPublic;
  };
  await openSettings(page, seller);

  const choice = page.getByLabel("List each transaction on my page");
  await expect(choice).toBeEnabled();
  await expect(choice).not.toBeChecked();
  expect(await listed()).toBe(false);

  await choice.check();
  await expect.poll(listed).toBe(true);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/settings.png`, fullPage: true });

  await expect(choice).toBeEnabled();
  await choice.uncheck();
  await expect.poll(listed).toBe(false);
});
