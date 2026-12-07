import { test, expect, type Page } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.configure({ mode: "serial" });

/* Sidebar collapsed overlay — end-user contract:
 * small-viewport sessions default to the icon rail; explicit user choice wins;
 * rail icons open overlays over the rail instead of expanding it. */

type BootOptions = {
  width: number;
  height: number;
  path: string;
};

async function boot(page: Page, { width, height, path }: BootOptions) {
  await page.setViewportSize({ width, height });
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("app-launcher-trigger"), "authenticated shell is mounted").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await page.evaluate(() => document.fonts.ready);
}

async function sidebarMetrics(page: Page) {
  const sidebar = page.locator('[data-sidebar="sidebar"]').first();
  await expect(sidebar, "sidebar rail is rendered").toBeVisible({ timeout: WAIT_BUDGET_MS });
  return sidebar.evaluate((el) => {
    const stateEl = el.closest("[data-state]");
    const rect = el.getBoundingClientRect();
    return {
      x: rect.x,
      width: rect.width,
      state: stateEl?.getAttribute("data-state") ?? null,
    };
  });
}

function expectCollapsed(metrics: { width: number; state: string | null }) {
  expect(metrics.state, "sidebar state is collapsed").toBe("collapsed");
  expect(metrics.width, "collapsed rail keeps icon width").toBeLessThanOrEqual(56);
}

function expectExpanded(metrics: { width: number; state: string | null }) {
  expect(metrics.state, "sidebar state is expanded").toBe("expanded");
  expect(metrics.width, "expanded sidebar keeps full width").toBeGreaterThanOrEqual(240);
}

async function expectLeftEdgeAligned(page: Page, panel: ReturnType<Page["getByTestId"]>, message: string) {
  const sidebarBox = await page.locator('[data-sidebar="sidebar"]').first().boundingBox();
  const panelBox = await panel.boundingBox();
  expect(sidebarBox).not.toBeNull();
  expect(panelBox).not.toBeNull();
  expect(Math.abs(panelBox!.x - sidebarBox!.x), message).toBeLessThanOrEqual(1);
}

test("application trigger icon follows the selected settings group", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/settings/customer_types" });

  const icon = page.getByTestId("app-launcher-trigger-icon");
  await expect(icon, "trigger icon is a semantic part of the application selector").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(icon, "settings context renders the settings group icon").toHaveAttribute("data-icon-name", "settings", { timeout: WAIT_BUDGET_MS });
});

test("application trigger icon follows the selected operational group", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });

  const icon = page.getByTestId("app-launcher-trigger-icon");
  await expect(icon, "trigger icon is a semantic part of the application selector").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(icon, "customer-management context renders the authored group icon").toHaveAttribute("data-icon-name", "users-round", { timeout: WAIT_BUDGET_MS });
});

test("1024-wide viewport defaults to the collapsed icon rail without an explicit preference", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });

  expectCollapsed(await sidebarMetrics(page));

  await test.info().attach("sidebar-collapsed-default-1024-visual-evidence", {
    body: await page.locator('[data-sidebar="sidebar"]').first().screenshot(),
    contentType: "image/png",
  });
});

test("1440-wide viewport defaults to the expanded sidebar without an explicit preference", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });

  expectExpanded(await sidebarMetrics(page));
});

test("explicit user expansion wins over the responsive default after reload", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });
  expectCollapsed(await sidebarMetrics(page));

  const toggle = page.locator('[data-sidebar="trigger"]').first();
  await expect(toggle, "topbar sidebar toggle is available").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await toggle.click();
  await page.waitForTimeout(250);
  expectExpanded(await sidebarMetrics(page));

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("app-launcher-trigger"), "shell remounts after reload").toBeVisible({ timeout: WAIT_BUDGET_MS });
  expectExpanded(await sidebarMetrics(page));
});

test("collapsed nav group opens an overlay without expanding the rail", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/settings/customer_types" });
  expectCollapsed(await sidebarMetrics(page));

  const groupTrigger = page.locator('[data-testid="sidebar-nav-group-item"][data-node-id="enumerators"]').first();
  await expect(groupTrigger, "collapsed Enumeratori group icon is visible").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await groupTrigger.click();

  const popover = page.getByTestId("sidebar-collapsed-nav-popover");
  await expect(popover, "group content opens as an overlay popover").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(
    popover.locator('a[href="/crm/settings/customer_types"]'),
    "the overlay exposes the same enum leaf the expanded sidebar exposes",
  ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectLeftEdgeAligned(page, popover, "nav overlay starts exactly over the rail, not detached to its right");
  expectCollapsed(await sidebarMetrics(page));

  await test.info().attach("sidebar-collapsed-nav-popover-visual-evidence", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});

test("collapsed nav overlay repeats the group icon with zero visual drift", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/settings/customer_types" });

  const groupTrigger = page.locator('[data-testid="sidebar-nav-group-item"][data-node-id="enumerators"]').first();
  await expect(groupTrigger, "collapsed Enumeratori group icon is visible").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const railIconBox = await groupTrigger.locator("svg").first().boundingBox();
  expect(railIconBox).not.toBeNull();
  await groupTrigger.click();

  const popover = page.getByTestId("sidebar-collapsed-nav-popover");
  await expect(popover, "group content opens as an overlay popover").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const overlayIcon = popover.getByTestId("sidebar-collapsed-nav-popover-trigger-icon");
  await expect(overlayIcon, "overlay repeats the clicked group icon").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const overlayIconBox = await overlayIcon.boundingBox();
  expect(overlayIconBox).not.toBeNull();

  const railCenter = { x: railIconBox!.x + railIconBox!.width / 2, y: railIconBox!.y + railIconBox!.height / 2 };
  const overlayCenter = { x: overlayIconBox!.x + overlayIconBox!.width / 2, y: overlayIconBox!.y + overlayIconBox!.height / 2 };
  expect(Math.abs(overlayCenter.x - railCenter.x), "repeated icon has zero horizontal drift").toBeLessThanOrEqual(1);
  expect(Math.abs(overlayCenter.y - railCenter.y), "repeated icon has zero vertical drift").toBeLessThanOrEqual(1);
});

test("org and app special overlays remain usable and open over the collapsed rail", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });
  expectCollapsed(await sidebarMetrics(page));

  const orgTrigger = page.getByTestId("sidebar-org-switcher-trigger");
  await expect(orgTrigger, "org selector trigger is semantically addressable").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await orgTrigger.click();
  const orgMenu = page.getByTestId("sidebar-org-switcher-menu");
  await expect(orgMenu, "org selector keeps its special organization-choice surface").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectLeftEdgeAligned(page, orgMenu, "org dropdown starts exactly over the rail");
  expectCollapsed(await sidebarMetrics(page));

  await test.info().attach("sidebar-collapsed-org-overlay-visual-evidence", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  await page.keyboard.press("Escape");
  await expect(orgMenu, "org overlay closes before opening the app launcher").toBeHidden({ timeout: WAIT_BUDGET_MS });

  await page.getByTestId("app-launcher-trigger").click();
  const appPanel = page.getByTestId("app-launcher-panel");
  await expect(appPanel, "app selector keeps its special Finder cascade").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectLeftEdgeAligned(page, appPanel, "app cascade starts exactly over the rail");
  expectCollapsed(await sidebarMetrics(page));

  await test.info().attach("sidebar-collapsed-app-overlay-visual-evidence", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});
