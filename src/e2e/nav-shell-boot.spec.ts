import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.configure({ mode: "serial" });

/* Nav shell boot — the era-invariant end-user contract (nav virtual groups
 * wave-4, turn w4a). Whatever anatomy version `/api/v1/modules` serves, the
 * authenticated shell MUST boot and navigate:
 *
 *   1. zero uncaught page errors while the shell boots and navigates — the
 *      2026-12-05 regression class: the BE payload evolution to recursive
 *      virtual groups crashed the FE flat walkers (`undefined.split` inside
 *      `rootOfPath`) on EVERY page, because route logic consumed nav nodes
 *      without discriminating hrefless groups;
 *   2. the host page chrome renders on an entity page;
 *   3. the sidebar renders terminal leaf links — terminal leaves are anchors
 *      in every anatomy (parent plan A8);
 *   4. the launcher opens and its root column renders rows;
 *   5. clicking a sidebar terminal leaf navigates to its href.
 *
 * Anatomy-shaped assertions (virtual groups, recursive cascade columns,
 * breadcrumb depth) live in `nav-virtual-groups-cascade.spec.ts` — this spec
 * pins only what no anatomy evolution may ever break. */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
});

test("authenticated shell boots and navigates on the live modules payload", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));

  await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });

  await expect(
    page.getByTestId("page-header"),
    "host chrome renders — the shell booted on the live payload",
  ).toBeVisible({ timeout: WAIT_BUDGET_MS });

  const sidebar = page.locator('[data-sidebar="sidebar"]');
  const leafLinks = sidebar.locator('a[href^="/"]');
  await expect(leafLinks.first(), "sidebar renders terminal leaf links").toBeVisible({ timeout: WAIT_BUDGET_MS });

  await page.getByTestId("app-launcher-trigger").click();
  const panel = page.getByTestId("app-launcher-panel");
  await expect(panel, "launcher panel opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(
    panel.locator("[data-launcher-col='0'] [data-launcher-row]").first(),
    "launcher root column renders rows",
  ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await page.keyboard.press("Escape");
  await expect(panel, "launcher closes before the navigation step").toBeHidden({ timeout: WAIT_BUDGET_MS });

  const firstLeaf = leafLinks.first();
  const href = await firstLeaf.getAttribute("href");
  expect(href, "terminal leaf carries an href").toBeTruthy();
  await firstLeaf.click();
  await expect(page, "clicking a terminal leaf navigates to its href").toHaveURL(
    new RegExp(`${href!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    { timeout: WAIT_BUDGET_MS },
  );

  expect(errors, "zero uncaught page errors — the shell never crashes on the live payload").toEqual([]);
});

test("nothing renders before Inter Variable is available — the font gate is the boot contract", async ({ page, context }) => {
  // Deterministic cause-effect proof, no timing assumptions: caching is
  // disabled so the webfont always hits the network, and every woff2 is held
  // at the network layer until this test releases it. The boot must proceed
  // underneath the visibility clamp (DOM builds, APIs resolve) while nothing
  // paints; releasing the font is what makes content appear.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });

  let releaseFonts!: () => void;
  const fontsHeld = new Promise<void>((resolve) => {
    releaseFonts = resolve;
  });
  await page.route("**/*.woff2", async (route) => {
    await fontsHeld;
    await route.continue();
  });

  await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });

  const trigger = page.getByTestId("app-launcher-trigger");
  await expect(trigger, "shell boot completes underneath the clamp — DOM evidence, never visibility").toBeAttached({ timeout: WAIT_BUDGET_MS });
  await expect(trigger, "nothing renders while Inter is unavailable").toBeHidden();

  releaseFonts();
  await expect(trigger, "content appears once Inter is available").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const interReady = await page.evaluate(() => document.fonts.check('16px "Inter Variable"'));
  expect(interReady, "Inter Variable is loaded when content is visible").toBe(true);
});
