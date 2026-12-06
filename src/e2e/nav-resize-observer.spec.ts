import { test, expect, type Page, type Locator } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.configure({ mode: "serial" });

/* Enum interaction inside the launcher popover must never surface runtime
 * unhandled errors. User evidence: starting on Sequenze, opening the launcher,
 * expanding Enumeratori and entering the enum leaf column surfaced
 * "ResizeObserver loop completed with undelivered notifications". */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
});

function launcherRows(page: Page, col: number): Locator {
  return page.getByTestId("app-launcher-panel").locator(`[data-launcher-col="${col}"] [data-launcher-row]`);
}

test("interacting with enum leaves inside the launcher never surfaces ResizeObserver unhandled errors", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 1024, height: 550 });
  await page.goto("/crm/settings/sequences", { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-sidebar="sidebar"] a[href="/crm/settings/sequences"]'), "sidebar hydration gate").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await page.getByTestId("app-launcher-trigger").click();
  await expect(page.getByTestId("app-launcher-panel"), "launcher opens").toBeVisible({ timeout: WAIT_BUDGET_MS });

  await launcherRows(page, 1).filter({ hasText: "Impostazioni" }).first().click();
  await expect(launcherRows(page, 2).filter({ hasText: "Enumeratori" }), "Enumeratori renders in the recursive cascade").toHaveCount(1, { timeout: WAIT_BUDGET_MS });
  await launcherRows(page, 2).filter({ hasText: "Enumeratori" }).first().click();
  const enumLeaf = launcherRows(page, 3).filter({ hasText: "Dimensioni aziendali" }).first();
  await expect(enumLeaf, "Dimensioni aziendali renders in the enum cascade").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await enumLeaf.hover();
  await expect(page.getByTestId("app-launcher-path"), "enum leaf preview path is visible").toContainText("Dimensioni aziendali", { timeout: WAIT_BUDGET_MS });

  // Give ResizeObserver exactly the frame pump it needs to deliver queued
  // notifications while the popover is still open. Deterministic render evidence, never a sleep.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  expect(pageErrors, "no unhandled browser error reaches the user").toEqual([]);
  await expect(page.locator("vite-error-overlay"), "vite unhandled-error overlay never opens").toHaveCount(0);
});
