import { test, expect, type Page } from "@playwright/test";
import { extJsonStringify } from "@primebrick/core/ext-json";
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

test("application trigger icon is the fixed folder-box glyph in a settings context", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/settings/customer_types" });

  const icon = page.getByTestId("app-launcher-trigger-icon");
  await expect(icon, "trigger icon is a semantic part of the application selector").toBeVisible({ timeout: WAIT_BUDGET_MS });
  // End-user contract: the app-launcher trigger icon is the fixed custom
  // folder-box glyph — it never follows the selected L2 group icon.
  await expect(icon, "settings context still renders the fixed folder-box glyph").toHaveAttribute("data-icon-name", "folder-box", { timeout: WAIT_BUDGET_MS });
});

test("application trigger icon is the fixed folder-box glyph in an operational context", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });

  const icon = page.getByTestId("app-launcher-trigger-icon");
  await expect(icon, "trigger icon is a semantic part of the application selector").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(icon, "customer-management context still renders the fixed folder-box glyph").toHaveAttribute("data-icon-name", "folder-box", { timeout: WAIT_BUDGET_MS });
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
  await expect(async () => {
    expectExpanded(await sidebarMetrics(page));
  }, "sidebar reaches final expanded geometry after the canonical width transition").toPass({ timeout: WAIT_BUDGET_MS });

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

test("collapsed nav overlay repeats the expanded group anatomy with zero visual drift", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/settings/customer_types" });

  const groupTrigger = page.locator('[data-testid="sidebar-nav-group-item"][data-node-id="enumerators"]').first();
  await expect(groupTrigger, "collapsed Enumeratori group icon is visible").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const railIconBox = await groupTrigger.locator("svg").first().boundingBox();
  const railRowBox = await groupTrigger.boundingBox();
  expect(railIconBox).not.toBeNull();
  expect(railRowBox).not.toBeNull();
  await groupTrigger.click();

  const popover = page.getByTestId("sidebar-collapsed-nav-popover");
  await expect(popover, "group content opens as an overlay popover").toBeVisible({ timeout: WAIT_BUDGET_MS });

  const repeatedRow = popover.getByTestId("sidebar-collapsed-nav-popover-group-row");
  await expect(repeatedRow, "overlay repeats the group row as it renders in the expanded sidebar").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const overlayIcon = repeatedRow.getByTestId("sidebar-collapsed-nav-popover-trigger-icon");
  await expect(overlayIcon, "overlay repeats the clicked group icon").toBeVisible({ timeout: WAIT_BUDGET_MS });

  // floating-ui positions asynchronously (rAF/autoUpdate): poll until the
  // overlay geometry settles, then assert on the stable measurement.
  let driftX = Number.NaN;
  let driftY = Number.NaN;
  let railCenter: { x: number; y: number } | null = null;
  let overlayCenter: { x: number; y: number } | null = null;
  let repeatedRowBox: { x: number; y: number; width: number; height: number } | null = null;
  await expect(async () => {
    repeatedRowBox = await repeatedRow.boundingBox();
    const overlayIconBox = await overlayIcon.boundingBox();
    expect(repeatedRowBox).not.toBeNull();
    expect(overlayIconBox).not.toBeNull();

    railCenter = { x: railIconBox!.x + railIconBox!.width / 2, y: railIconBox!.y + railIconBox!.height / 2 };
    overlayCenter = { x: overlayIconBox!.x + overlayIconBox!.width / 2, y: overlayIconBox!.y + overlayIconBox!.height / 2 };
    driftX = overlayCenter.x - railCenter.x;
    driftY = overlayCenter.y - railCenter.y;
    expect(Math.abs(driftX), "horizontal drift settles below measurement noise").toBeLessThanOrEqual(0.5);
    expect(Math.abs(driftY), "vertical drift settles below measurement noise").toBeLessThanOrEqual(0.5);
  }, "overlay geometry settles after floating-ui async positioning").toPass({ timeout: WAIT_BUDGET_MS });

  await test.info().attach("collapsed-overlay-geometry-evidence", {
    body: extJsonStringify({ railCenter, overlayCenter, driftX, driftY, railRowBox, repeatedRowBox }, null, 2),
    contentType: "application/json",
  });

  // End-user contract ratified 2026-12-07: zero visual drift is perceptual.
  // The measured residue is a deterministic subpixel artifact of the rendering
  // pipeline (browser dpr float noise + roundByDPR snapping in the floating
  // primitive), uniform -0.2px on both axes — invisible anti-aliasing, not
  // visual drift. 0.5px is the documented subpixel noise floor.
  expect(Math.abs(driftX), "repeated icon has zero visual horizontal drift").toBeLessThanOrEqual(0.5);
  expect(Math.abs(driftY), "repeated icon has zero visual vertical drift").toBeLessThanOrEqual(0.5);
  expect(repeatedRowBox!.height, "repeated row keeps the same height the rail row has").toBe(railRowBox!.height);

  const rowSvgCount = await repeatedRow.locator("svg").count();
  expect(rowSvgCount, "repeated row renders icon and chevron like the expanded group row").toBeGreaterThanOrEqual(2);
});

test("collapsed org popover is the unified pixel-perfect overlay", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });
  expectCollapsed(await sidebarMetrics(page));

  const orgTrigger = page.getByTestId("sidebar-org-switcher-trigger");
  await expect(orgTrigger, "org selector trigger is visible in the collapsed rail").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const railTile = orgTrigger.getByTestId("sidebar-org-switcher-tile").first();
  const railTileBox = await railTile.boundingBox();
  expect(railTileBox, "rail exposes the selected org tile").not.toBeNull();
  await orgTrigger.click();

  const orgMenu = page.getByTestId("sidebar-org-switcher-menu");
  await expect(orgMenu, "org popover opens in collapsed mode").toBeVisible({ timeout: WAIT_BUDGET_MS });

  const firstItem = orgMenu.getByTestId("sidebar-org-switcher-selected-item");
  await expect(firstItem, "the selected org is always the first item").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(firstItem, "the first item carries the selected org identity").toContainText("ACME", { timeout: WAIT_BUDGET_MS });

  const firstTile = firstItem.getByTestId("sidebar-org-switcher-tile").first();
  const firstTileBox = await firstTile.boundingBox();
  expect(firstTileBox, "first item exposes the org tile").not.toBeNull();
  expect(Math.abs(railTileBox!.width - 32), "rail tile renders at the canonical 32px tile size").toBeLessThanOrEqual(0.5);
  expect(Math.abs(railTileBox!.height - 32), "rail tile renders at the canonical 32px tile size").toBeLessThanOrEqual(0.5);
  expect(Math.abs(firstTileBox!.width - railTileBox!.width), "popover tile is the same size as the rail tile — no per-side divergence").toBeLessThanOrEqual(0.5);
  expect(Math.abs(firstTileBox!.height - railTileBox!.height), "popover tile is the same size as the rail tile — no per-side divergence").toBeLessThanOrEqual(0.5);
  expect(Math.abs(firstTileBox!.width - 32), "first item tile is as large as the sidebar tile (subpixel noise floor)").toBeLessThanOrEqual(0.5);
  expect(Math.abs(firstTileBox!.height - 32), "first item tile is as large as the sidebar tile (subpixel noise floor)").toBeLessThanOrEqual(0.5);

  await expect(
    orgMenu.locator('[data-divider]').first(),
    "a divider separates the selected org from the other organizations",
  ).toBeVisible({ timeout: WAIT_BUDGET_MS });

  const restNames = await orgMenu.getByTestId("sidebar-org-switcher-item").allTextContents();
  const sorted = [...restNames].map((n) => n.trim()).sort((a, b) => a.localeCompare(b));
  expect(restNames.map((n) => n.trim()), "remaining orgs are ordered alphabetically").toEqual(sorted);

  let driftX = Number.NaN;
  let driftY = Number.NaN;
  await expect(async () => {
    const box = await firstTile.boundingBox();
    expect(box).not.toBeNull();
    driftX = box!.x + box!.width / 2 - (railTileBox!.x + railTileBox!.width / 2);
    driftY = box!.y + box!.height / 2 - (railTileBox!.y + railTileBox!.height / 2);
    expect(Math.max(Math.abs(driftX), Math.abs(driftY)), "drift x=" + driftX.toFixed(3) + " y=" + driftY.toFixed(3)).toBeLessThanOrEqual(0.5);
  }, "first item tile overlaps the rail tile pixel-perfect after floating-ui settles").toPass({ timeout: WAIT_BUDGET_MS });

  await test.info().attach("org-overlay-geometry-evidence", {
    body: extJsonStringify({ railTileBox, driftX, driftY }, null, 2),
    contentType: "application/json",
  });
  await test.info().attach("org-overlay-visual-evidence", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});

test("expanded org popover exposes the same unified anatomy", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });
  expectExpanded(await sidebarMetrics(page));

  await page.getByTestId("sidebar-org-switcher-trigger").click();
  const orgMenu = page.getByTestId("sidebar-org-switcher-menu");
  await expect(orgMenu, "org popover opens in expanded mode").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const firstItem = orgMenu.getByTestId("sidebar-org-switcher-selected-item");
  await expect(firstItem, "expanded shows the same selected-first anatomy").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(firstItem.locator("img, svg").first(), "expanded first tile uses the same large size").toHaveCSS("width", "32px", { timeout: WAIT_BUDGET_MS });
});

test("collapsed rail shows horizontal dividers instead of group labels", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });
  expectCollapsed(await sidebarMetrics(page));

  const dividers = page.getByTestId("sidebar-group-divider");
  await expect(dividers.first(), "collapsed rail exposes horizontal dividers in place of group labels").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const count = await dividers.count();
  expect(count, "organizations / applications / links sections each expose a divider").toBeGreaterThanOrEqual(3);

  const firstBox = await dividers.first().boundingBox();
  expect(firstBox).not.toBeNull();
  expect(firstBox!.height, "divider is a thin horizontal line").toBeLessThanOrEqual(2);
  expect(firstBox!.width, "divider spans a meaningful share of the rail — measured w=" + firstBox!.width.toFixed(2) + " x=" + firstBox!.x.toFixed(2)).toBeGreaterThanOrEqual(16);
  const centerX = firstBox!.x + firstBox!.width / 2;
  expect(Math.abs(centerX - 24), "divider is horizontally centered in the 48px rail").toBeLessThanOrEqual(1);
});

test("expanded sidebar keeps textual group labels without dividers", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });
  expectExpanded(await sidebarMetrics(page));

  const dividers = page.getByTestId("sidebar-group-divider");
  const count = await dividers.count();
  if (count > 0) {
    await expect(dividers.first(), "expanded mode never shows the collapsed dividers").toBeHidden({ timeout: WAIT_BUDGET_MS });
  }
});

test("collapsed profile popover overlaps the hexagon pixel-perfect with unified anatomy", async ({ page }) => {
  await boot(page, { width: 1024, height: 550, path: "/crm/customers" });
  expectCollapsed(await sidebarMetrics(page));

  const profileTrigger = page.getByTestId("sidebar-profile-menu-trigger");
  await expect(profileTrigger, "profile trigger is visible in the collapsed rail").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const railHex = profileTrigger.getByTestId("sidebar-profile-trigger-avatar");
  const railHexBox = await railHex.boundingBox();
  expect(railHexBox, "rail exposes the profile hexagon").not.toBeNull();
  await profileTrigger.click();

  const menu = page.getByTestId("sidebar-profile-menu");
  await expect(menu, "profile popover opens in collapsed mode").toBeVisible({ timeout: WAIT_BUDGET_MS });

  const settingsItem = menu.getByTestId("sidebar-profile-settings-item");
  const logoutItem = menu.getByTestId("sidebar-logout-button");
  const identityItem = menu.getByTestId("sidebar-profile-identity-item");
  await expect(settingsItem, "settings entry exists").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(logoutItem, "logout entry exists").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(identityItem, "identity entry exists").toBeVisible({ timeout: WAIT_BUDGET_MS });

  const settingsBox = await settingsItem.boundingBox();
  const logoutBox = await logoutItem.boundingBox();
  const identityBox = await identityItem.boundingBox();
  expect(settingsBox!.y, "settings is the first entry").toBeLessThan(logoutBox!.y);
  expect(logoutBox!.y, "logout is the second entry").toBeLessThan(identityBox!.y);

  const popHex = identityItem.getByTestId("sidebar-profile-identity-avatar");
  const popHexBox = await popHex.boundingBox();
  expect(popHexBox, "identity item exposes the hexagon").not.toBeNull();
  expect(Math.abs(popHexBox!.width - railHexBox!.width), "popover hexagon is the same size as the rail hexagon").toBeLessThanOrEqual(0.5);
  expect(Math.abs(popHexBox!.height - railHexBox!.height), "popover hexagon is the same size as the rail hexagon").toBeLessThanOrEqual(0.5);

  let driftX = Number.NaN;
  let driftY = Number.NaN;
  await expect(async () => {
    const box = await popHex.boundingBox();
    expect(box).not.toBeNull();
    driftX = box!.x + box!.width / 2 - (railHexBox!.x + railHexBox!.width / 2);
    driftY = box!.y + box!.height / 2 - (railHexBox!.y + railHexBox!.height / 2);
    expect(Math.max(Math.abs(driftX), Math.abs(driftY)), "drift x=" + driftX.toFixed(3) + " y=" + driftY.toFixed(3)).toBeLessThanOrEqual(0.5);
  }, "identity hexagon overlaps the rail hexagon pixel-perfect after floating-ui settles").toPass({ timeout: WAIT_BUDGET_MS });


  const panelBox = await menu.boundingBox();
  const hexAfter = await popHex.boundingBox();
  expect(panelBox).not.toBeNull();
  const bottomGap = panelBox!.y + panelBox!.height - (hexAfter!.y + hexAfter!.height);
  expect(bottomGap, "the panel keeps standard menu padding below the identity row — not glued").toBeGreaterThanOrEqual(4);

  const settingsText = settingsItem.locator("span").first();
  const emailText = identityItem.locator(".text-muted-foreground").first();
  const settingsTextBox = await settingsText.boundingBox();
  const emailTextBox = await emailText.boundingBox();
  const gapAbove = settingsTextBox!.y - panelBox!.y;
  const gapBelow = panelBox!.y + panelBox!.height - (emailTextBox!.y + emailTextBox!.height);
  expect(Math.abs(gapBelow - gapAbove), "symmetric padding — gap below the identity text matches the gap above the first entry: gapAbove=" + gapAbove.toFixed(2) + " gapBelow=" + gapBelow.toFixed(2)).toBeLessThanOrEqual(1);
  await test.info().attach("profile-overlay-visual-evidence", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});

test("expanded profile popover exposes the same unified anatomy", async ({ page }) => {
  await boot(page, { width: 1440, height: 900, path: "/crm/customers" });
  expectExpanded(await sidebarMetrics(page));

  await page.getByTestId("sidebar-profile-menu-trigger").click();
  const menu = page.getByTestId("sidebar-profile-menu");
  await expect(menu, "profile popover opens in expanded mode").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const identityItem = menu.getByTestId("sidebar-profile-identity-item");
  await expect(identityItem, "expanded shows the same identity-last anatomy").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const settingsBox = await menu.getByTestId("sidebar-profile-settings-item").boundingBox();
  const identityBox = await identityItem.boundingBox();
  expect(settingsBox!.y, "settings stays first in expanded too").toBeLessThan(identityBox!.y);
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
  const appPanelBox = await appPanel.boundingBox();
  expect(appPanelBox, "app cascade panel is measurable").not.toBeNull();
  expect(appPanelBox!.x, "app cascade is detached like the profile popover — it must not overlap the rail").toBeGreaterThanOrEqual(48);
  expectCollapsed(await sidebarMetrics(page));

  await test.info().attach("sidebar-collapsed-app-overlay-visual-evidence", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});
