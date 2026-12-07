import { test, expect, type Page } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.configure({ mode: "serial" });

/* Collapsed rail leaf items — end-user contract:
 * a leaf in the icon rail is unreadable (ellipsized by construction) and a
 * blind click would navigate without the user knowing what it is. Hovering
 * the leaf opens a popover whose single row IS the leaf itself, pixel-perfect
 * overlapped, showing the full untruncated label; the popover row is the
 * navigation anchor. Groups keep the click-based behavior. */

async function bootCollapsed(page: Page, path: string) {
  await page.setViewportSize({ width: 1024, height: 550 });
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("app-launcher-trigger"), "authenticated shell is mounted").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await page.evaluate(() => document.fonts.ready);
}

function railLeaf(page: Page) {
  return page.locator('[data-sidebar="sidebar"] a[href*="/crm/customers"]').first();
}

test("hovering a collapsed rail leaf opens the self popover with the full untruncated label, pixel-perfect overlapped", async ({ page }) => {
  await bootCollapsed(page, "/crm/customers");

  const leaf = railLeaf(page);
  await expect(leaf, "rail leaf item is rendered").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await leaf.hover();

  const popover = page.getByTestId("sidebar-collapsed-leaf-popover");
  await expect(popover, "hovering the leaf opens its self popover").toBeVisible({ timeout: WAIT_BUDGET_MS });

  // Full label, no ellipsis: the row label is never truncated in the overlay.
  const labelSpan = popover.locator("span").filter({ hasText: /Clienti/ }).first();
  await expect(labelSpan, "popover row carries the leaf label").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const truncation = await labelSpan.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(truncation.scroll, "label renders untruncated — no ellipsing of any kind").toBeLessThanOrEqual(truncation.client + 1);

  // Surface standard: the leaf popover IS the same surface as the submenu
  // overlay — fixed w-64 replicated-column width, never adaptive width.
  const popBox = await popover.boundingBox();
  expect(popBox).not.toBeNull();
  expect(Math.round(popBox!.width), 'leaf popover carries the standard overlay width (w-64 = 256px), same surface as the submenu').toBe(256);

  // Pixel-perfect overlap: the repeated row icon sits exactly on the rail
  // leaf icon — poll until geometry settles (animation is suppressed by
  // contract but floating-ui placement resolves async).
  await expect(async () => {
    const railBox = await leaf.boundingBox();
    const rowBox = await popover.getByTestId("sidebar-collapsed-leaf-popover-row").boundingBox();
    expect(railBox).not.toBeNull();
    expect(rowBox).not.toBeNull();
    expect(Math.abs(rowBox!.y - railBox!.y), "popover row overlaps the rail leaf vertically").toBeLessThanOrEqual(1);
    expect(Math.abs(rowBox!.x - railBox!.x), "popover row overlaps the rail leaf horizontally").toBeLessThanOrEqual(1);
  }).toPass({ timeout: WAIT_BUDGET_MS });
});

test("the leaf popover row is the navigation anchor to the leaf href", async ({ page }) => {
  await bootCollapsed(page, "/crm/customers");

  const leaf = railLeaf(page);
  await expect(leaf).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await leaf.hover();

  const row = page.getByTestId("sidebar-collapsed-leaf-popover-row");
  await expect(row, "popover row is rendered").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const tag = await row.evaluate((el) => el.tagName.toLowerCase());
  expect(tag, "the popover row is a real anchor — click navigates natively").toBe("a");
  await expect(row, "row href resolves to the leaf destination").toHaveAttribute("href", /\/crm\/customers/);
});
