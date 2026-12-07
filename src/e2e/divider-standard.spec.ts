import { test, expect, type Page, type Locator } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/* Divider standard — end-user visual contract:
 * every chrome divider renders the branded sky→indigo gradient the ELT
 * toolbar established as baseline — never a flat grey line. */

type BootOptions = { width: number; height: number; path: string };

async function boot(page: Page, { width, height, path }: BootOptions) {
  await page.setViewportSize({ width, height });
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("app-launcher-trigger"), "authenticated shell is mounted").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await page.evaluate(() => document.fonts.ready);
}

async function expectGradientDivider(divider: Locator, message: string) {
  const background = await divider.evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(background, `${message} — renders a gradient, never a flat grey`).toContain("linear-gradient");
}

test("ELT toolbar dividers render the gradient through the canonical Divider component", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });

  const divider = page.locator("[data-divider]:visible").first();
  await expect(divider, "canonical Divider is rendered in the ELT toolbar").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectGradientDivider(divider, "ELT toolbar divider");
});

test("app topbar vertical divider renders the branded gradient", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });

  const divider = page.getByTestId("topbar-divider");
  await expect(divider, "topbar divider is present").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectGradientDivider(divider, "topbar divider");
});

test("collapsed rail group dividers render the branded gradient", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });

  const divider = page.getByTestId("sidebar-group-divider").first();
  await expect(divider, "rail group divider is present").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectGradientDivider(divider, "rail group divider");
});

test("org popover menu separator renders the muted gradient", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });

  await page.getByTestId("sidebar-org-switcher-trigger").click();
  const separator = page.getByTestId("sidebar-org-switcher-menu").locator("[data-divider][data-tone='muted']").first();
  await expect(separator, "org popover separator is the canonical muted Divider").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectGradientDivider(separator, "org popover separator");

  // End-user contract: the separator shares the exact left/right inset of the
  // menu option rows — never bleeding past them into the panel padding.
  // Box reads poll until the popover open-transition settles (scale transform
  // makes mid-animation reads asymmetric — noise, not geometry).
  const item = page.getByTestId("sidebar-org-switcher-item").first();
  await expect(async () => {
    const sepBox = await separator.boundingBox();
    const itemBox = await item.boundingBox();
    expect(sepBox).not.toBeNull();
    expect(itemBox).not.toBeNull();
    expect(Math.abs((sepBox!.x - itemBox!.x) - 8), "divider left edge inset by exactly the option padding (px-2)").toBeLessThanOrEqual(1);
    expect(Math.abs(((itemBox!.x + itemBox!.width) - (sepBox!.x + sepBox!.width)) - 8), "divider right edge inset by exactly the option padding (px-2)").toBeLessThanOrEqual(1);
  }).toPass({ timeout: 5000 });
});

test("row actions menu separator renders the muted gradient", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });

  await page.getByTestId("row-actions-trigger").first().click();
  const separator = page.locator("[role='menu'] [data-divider][data-tone='muted'], [data-slot='dropdown-menu-content'] [data-divider][data-tone='muted']").first();
  await expect(separator, "row actions separator is the canonical muted Divider").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectGradientDivider(separator, "row actions separator");
});

test("profile popover separator renders the muted gradient", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });

  await page.getByTestId("sidebar-profile-menu-trigger").click();
  const separator = page.getByTestId("sidebar-profile-menu").locator("[data-divider][data-tone='muted']").first();
  await expect(separator, "profile popover separator is the canonical muted Divider").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectGradientDivider(separator, "profile popover separator");
});
