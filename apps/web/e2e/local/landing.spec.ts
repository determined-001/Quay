import { test, expect } from "@playwright/test";

test("landing page, dashboard gate, and theme persistence", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.getByRole("link", { name: "Open dashboard" }).first().click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByText("Connect your wallet")).toBeVisible();

  await page.goto("/");
  await page.getByRole("button", { name: "Light", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // Start from a dark system so that switching it to light is a real change:
  // the browser default is already light.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("button", { name: "Match system" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");

  expect(consoleErrors).toEqual([]);
});
