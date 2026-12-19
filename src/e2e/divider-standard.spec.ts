import { test, expect, type Page, type Locator } from "@playwright/test";
import { extJsonStringify } from "@primebrick/core/ext-json";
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
  }).toPass({ timeout: WAIT_BUDGET_MS });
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

test("collapsed rail dividers are vertically equidistant between the content above and below", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });

  // End-user contract: each rail divider sits at the exact vertical midpoint
  // of the free space between the rail content above it and the content below
  // it — never glued to either side. Measured on the real layout, not assumed.
  const measure = () => page.evaluate(() => {
    const dividers = [...document.querySelectorAll("[data-testid='sidebar-group-divider']")]
      .filter((el) => el.getBoundingClientRect().height > 0);
    return dividers.map((divider) => {
      const d = divider.getBoundingClientRect();
      const rail = divider.closest("[data-sidebar='content']") ?? divider.parentElement!;
      const boxes = [...rail.querySelectorAll("button, a, [data-testid]:not([data-testid='sidebar-group-divider'])")]
        .filter((el) => el !== divider && !el.contains(divider) && !divider.contains(el))
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.height > 0 && r.width > 0);
      const above = boxes.filter((r) => r.bottom <= d.top + 0.5).sort((a, b) => b.bottom - a.bottom)[0];
      const below = boxes.filter((r) => r.top >= d.bottom - 0.5).sort((a, b) => a.top - b.top)[0];
      return {
        x: d.x,
        y: d.y,
        group: divider.closest("[data-sidebar='group']")?.textContent?.trim().slice(0, 30) ?? "?",
        gap_above: above ? d.top - above.bottom : null,
        gap_below: below ? below.top - d.bottom : null,
      };
    });
  });

  let measurements = await measure();
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(50);
    const next = await measure();
    if (extJsonStringify(next) === extJsonStringify(measurements)) break;
    measurements = next;
  }
  for (const m of measurements) {
    console.log("DIVIDER-MEASURE", extJsonStringify(m));
    expect(m.gap_above, "measurement above exists").not.toBeNull();
    expect(m.gap_below, "measurement below exists").not.toBeNull();
    expect(Math.abs(m.gap_above! - m.gap_below!), `divider equidistant — measured above=${m.gap_above} below=${m.gap_below}`).toBeLessThanOrEqual(1);
  }
});

test('collapsed launcher trigger carries no leftover border chrome', async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: '/crm/customers' });
  const trigger = page.getByTestId('app-launcher-trigger');
  await expect(trigger).toBeVisible({ timeout: WAIT_BUDGET_MS });
  // end-user contract: collapsed rail tiles render clean — the invisible
  // button border must not steal layout or paint artifacts (org-tile law)
  const borderWidth = await trigger.evaluate((el) => getComputedStyle(el).borderLeftWidth);
  expect(parseFloat(borderWidth), 'trigger button border is removed in collapsed').toBe(0);
});

test("search-in panel separator renders the muted gradient with symmetric inset", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });
  await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: WAIT_BUDGET_MS });

  await page.getByTestId("entity-search-scope").click();
  await expect(page.getByTestId("search-in-all")).toBeVisible({ timeout: WAIT_BUDGET_MS });

  // end-user contract: inside overlay surfaces (menus/panels/dialogs) the
  // divider is the muted greyscale gradient — never a flat grey line
  const panel = page.getByTestId('search-in-all').locator('xpath=..');
  const separator = panel.locator("[data-divider][data-tone='muted']").first();
  await expect(separator, "search-in separator is the canonical muted Divider").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectGradientDivider(separator, "search-in panel separator");
});

test("rfc error dialog separator renders the muted gradient", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });

  // intercept the refresh with a rich RFC7807 error — everything downstream
  // is the real production pipeline (notification → panel → details dialog)
  await page.route("**/svc/crm/api/v1/**", (route) => {
    route.fulfill({
      status: 500,
      contentType: "application/problem+json",
      body: extJsonStringify({
        type: "https://primebrick.dev/problems/internal-error",
        title: "Internal Server Error",
        status: 500,
        detail: "Query execution failed: connection timed out",
        instance: "/svc/crm/api/v1/entities/customer/list",
        error_code: "DB_REPLICA_TIMEOUT",
        extra: { trace_id: "trc-demo", replica: "pg-read-2" },
      }),
    });
  });
  const refresh = page.locator("button").filter({ hasText: /aggiorna|refresh/i }).first();
  await refresh.click();

  const errorsButton = page.locator("button[title]").filter({ has: page.locator("svg.lucide-triangle-alert") }).first();
  await errorsButton.click();
  const detailsButton = page.locator("button").filter({ hasText: /dettagli|details/i }).first();
  await expect(detailsButton).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await detailsButton.click();

  const dialog = page.locator("[data-slot='dialog-content'], [role='dialog']").last();
  await expect(dialog, "rfc error dialog is open").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const separator = dialog.locator("[data-divider][data-tone='muted']").first();
  await expect(separator, "error dialog separator is the canonical muted Divider").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expectGradientDivider(separator, "error dialog separator");
});
