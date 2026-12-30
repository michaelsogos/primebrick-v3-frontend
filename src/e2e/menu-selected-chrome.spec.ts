import { test, expect, type Locator, type Page } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

type ChromeMeasurement = {
  border_top_width: string;
  border_right_width: string;
  border_bottom_width: string;
  border_left_width: string;
  border_top_left_radius: string;
  border_top_right_radius: string;
  border_bottom_right_radius: string;
  border_bottom_left_radius: string;
  box_shadow: string;
  background_image: string;
  device_pixel_ratio: number;
  visual_viewport_scale: number;
  reference_three_px_width: string;
};

async function boot(page: Page, path: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("app-launcher-trigger"), "authenticated shell is mounted").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await page.evaluate(() => document.fonts.ready);
}

async function measureChrome(row: Locator): Promise<ChromeMeasurement> {
  return row.evaluate((el) => {
    const style = getComputedStyle(el);
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;width:0;height:0;visibility:hidden;pointer-events:none;border-left:3px solid transparent";
    document.body.appendChild(probe);
    const reference_three_px_width = getComputedStyle(probe).borderLeftWidth;
    probe.remove();
    return {
      border_top_width: style.borderTopWidth,
      border_right_width: style.borderRightWidth,
      border_bottom_width: style.borderBottomWidth,
      border_left_width: style.borderLeftWidth,
      border_top_left_radius: style.borderTopLeftRadius,
      border_top_right_radius: style.borderTopRightRadius,
      border_bottom_right_radius: style.borderBottomRightRadius,
      border_bottom_left_radius: style.borderBottomLeftRadius,
      box_shadow: style.boxShadow,
      background_image: style.backgroundImage,
      device_pixel_ratio: window.devicePixelRatio,
      visual_viewport_scale: window.visualViewport?.scale ?? 1,
      reference_three_px_width,
    };
  });
}

async function expectSelectedChrome(row: Locator, label: string) {
  await expect(row, `${label} is visible`).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const measured = await measureChrome(row);
  console.log(`MENU-SELECTED-CHROME ${label}`, measured);
  expect(measured.border_left_width, `${label}: left border width matches a 3px reference in the same rendering context`).toBe(measured.reference_three_px_width);
  expect(parseFloat(measured.border_top_width), `${label}: top border width`).toBe(0);
  expect(parseFloat(measured.border_right_width), `${label}: right border width`).toBe(0);
  expect(parseFloat(measured.border_bottom_width), `${label}: bottom border width`).toBe(0);
  expect(parseFloat(measured.border_top_left_radius), `${label}: top-left radius`).toBe(0);
  expect(parseFloat(measured.border_top_right_radius), `${label}: top-right radius`).toBe(0);
  expect(parseFloat(measured.border_bottom_right_radius), `${label}: bottom-right radius`).toBe(0);
  expect(parseFloat(measured.border_bottom_left_radius), `${label}: bottom-left radius`).toBe(0);
  expect(measured.box_shadow, `${label}: selected inset shadow remains`).toContain("inset");
  expect(measured.background_image, `${label}: branded gradient remains`).toContain("linear-gradient");
}

test("active sidebar row wears the experimental selected chrome", async ({ page }) => {
  await boot(page, "/crm/customers");
  const row = page.locator("[data-sidebar='content'] a[data-active='true']").first();
  await expectSelectedChrome(row, "sidebar active row");
});

test("selected app launcher row wears the experimental selected chrome", async ({ page }) => {
  await boot(page, "/crm/customers");
  await page.getByTestId("app-launcher-trigger").click();
  const column = page.getByTestId("app-launcher-apps");
  await expect(column, "app launcher root column is open").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const row = column.locator("[data-launcher-row][aria-selected='true']").first();
  await expectSelectedChrome(row, "app launcher selected row");
});

test("selected language row wears the experimental selected chrome", async ({ page }) => {
  await boot(page, "/crm/customers");
  await page.getByRole("button", { name: /^Language:/ }).click();
  const row = page.getByRole("menuitem", { name: /^Italiano$/ });
  await expectSelectedChrome(row, "language selected row");
});

test("selected explorer tree row wears the experimental selected chrome", async ({ page }) => {
  await boot(page, "/avalon/files/personal");
  await expect(page.getByTestId("explorer-page"), "file explorer is mounted").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const root = page.getByTestId("tree-root-personal");
  await expect(root, "personal tree root is selected").toHaveAttribute("aria-selected", "true", { timeout: WAIT_BUDGET_MS });
  const row = root.locator("button").first();
  await expectSelectedChrome(row, "explorer selected row");
});
