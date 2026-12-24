import { expect, test, type Page } from "@playwright/test";
import type { Keypair } from "@stellar/stellar-sdk";
import { loginAsSeller } from "../../../api/scripts/lib/sep10-login";
import { buyUsdc, newAccount, usdcBalance } from "../../../api/scripts/lib/testnet";
import { testnetApiUrl } from "../urls";
import { payAndAccept } from "./steps";
import { chooseFreighter, installWallet } from "./wallet";

/**
 * Protected payments through the real pages, the real API and the contract on Stellar testnet.
 * Real ledgers and the contract's shortest windows (60 s) make this minutes long, so it runs with
 * `pnpm e2e:testnet` against an API and web app that are already up.
 */
test.describe.configure({ mode: "serial", timeout: 300_000 });

const ON_CHAIN = { timeout: 90_000 };
let seller: Keypair;
let buyer: Keypair;
let sellerToken: string;

test.beforeAll(async () => {
  [seller, buyer] = [await newAccount(), await newAccount()];
  await buyUsdc(buyer, "20");
  sellerToken = (await loginAsSeller(testnetApiUrl(), seller.secret())).token;
});

async function createLink(title: string, amount: string): Promise<string> {
  const res = await fetch(`${testnetApiUrl()}/links`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${sellerToken}` },
    body: JSON.stringify({ title, amount, assetCode: "USDC", protection: { acceptSecs: 60, releaseSecs: 60 } }),
  });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { link: { id: string } }).link.id;
}

async function sign(page: Page, button: string): Promise<void> {
  await page.getByRole("button", { name: button }).click();
  await chooseFreighter(page);
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/dashboard");
  await sign(page, "Connect wallet");
}

const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
};

test("a seller who never accepts loses the order, and the buyer gets all of it back", async ({ page }) => {
  await installWallet(page, buyer);
  const id = await createLink("Leather sandals, size 42", "5.00");
  await page.goto(`/pay/${id}`);
  await expect(page.getByText("If they don't, you can take all of it back.")).toBeVisible();
  await shot(page, "1-pay");

  await sign(page, "Pay 5.00 USDC");
  await shot(page, "2-signing");
  await expect(page.getByText("Waiting for the seller to accept")).toBeVisible(ON_CHAIN);
  expect(await usdcBalance(buyer.publicKey())).toBe(15);
  await expect(page.getByRole("button", { name: /Take back/ })).toHaveCount(0);
  await shot(page, "3-held");

  await expect(page.getByRole("button", { name: "Take back 5.00 USDC" })).toBeVisible(ON_CHAIN);
  await shot(page, "4-missed");
  await sign(page, "Take back 5.00 USDC");
  await expect(page.getByText("The money is back")).toBeVisible(ON_CHAIN);
  await expect(page.getByText(/Reclaimed by buyer 1/)).toBeVisible();
  await shot(page, "5-back");
  expect(await usdcBalance(buyer.publicKey())).toBe(20);
  expect(await usdcBalance(seller.publicKey())).toBe(0);
});

test("the seller accepts from the dashboard, and the buyer releases the money", async ({ page, browser }) => {
  const id = await createLink("Aso oke headwrap", "6.00");
  await installWallet(page, buyer);
  await page.goto(`/pay/${id}`);
  await sign(page, "Pay 6.00 USDC");
  await expect(page.getByText("Waiting for the seller to accept")).toBeVisible(ON_CHAIN);

  const desk = await (await browser.newContext()).newPage();
  await installWallet(desk, seller);
  await signIn(desk);
  await desk.getByRole("button", { name: /Protected/ }).first().click();
  await shot(desk, "6-orders");
  await desk.getByRole("button", { name: "Accept", exact: true }).click();
  await shot(desk, "7-accept");
  await sign(desk, "Accept and sign");
  await expect(desk.getByRole("heading", { name: "Accepted" })).toBeVisible(ON_CHAIN);

  await expect(page.getByText("Did your order arrive?")).toBeVisible(ON_CHAIN);
  await shot(page, "8-accepted");
  await page.getByRole("button", { name: "I got my order" }).click();
  await shot(page, "9-confirm");
  await sign(page, "Pay the seller 6.00 USDC");
  await expect(page.getByText("The seller has been paid")).toBeVisible(ON_CHAIN);
  await shot(page, "10-paid");
  expect(await usdcBalance(seller.publicKey())).toBe(6);
});

test("the seller refunds part, then collects the rest once the time is up", async ({ page }) => {
  const id = await createLink("Beaded necklace, set of three", "3.00");
  await payAndAccept({ linkId: id, buyer, seller, sellerToken });

  await installWallet(page, seller);
  await signIn(page);
  await page.getByRole("button", { name: /Protected/ }).first().click();
  const row = page.locator(".prow", { hasText: "Beaded necklace" });
  await row.getByRole("button", { name: "Refund" }).click();
  await page.getByLabel("Part", { exact: true }).check();
  await page.getByLabel("Amount").fill("1.00");
  await shot(page, "11-refund");
  await sign(page, "Refund and sign");
  await expect(page.getByText("1.00 USDC went back to the buyer.")).toBeVisible(ON_CHAIN);
  await page.getByRole("button", { name: "Done" }).click();

  await row.getByRole("button", { name: "Collect" }).click(ON_CHAIN);
  await shot(page, "12-collect");
  await sign(page, "Collect to my wallet");
  await expect(page.getByRole("heading", { name: "2.00 USDC collected" })).toBeVisible(ON_CHAIN);
  expect(await usdcBalance(seller.publicKey())).toBe(8);
  expect(await usdcBalance(buyer.publicKey())).toBe(12);
});
