import { extJsonStringify } from "@primebrick/core/ext-json";
import { test, expect, type Page, type Locator } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.configure({ mode: "serial" });

/* Enum interaction inside the launcher popover must never surface runtime
 * unhandled errors. User evidence: starting on Sequenze, opening the launcher,
 * expanding Enumeratori and entering the enum leaf column surfaced
 * "ResizeObserver loop completed with undelivered notifications". */
/* Capture contract — the "ResizeObserver loop completed with undelivered
 * notifications" error is NOT a JS exception: it is a browser-generated
 * ErrorEvent dispatched at window via the HTML "report the exception"
 * algorithm. Playwright `pageerror` hooks CDP `Runtime.exceptionThrown`
 * (JS exceptions only) and can NEVER see it. The honest capture channel is
 * an `error` event listener installed BEFORE any app code — the same event
 * AppShell.svelte:79 turns into the user-visible "Errore non gestito" toast. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await page.addInitScript(() => {
    const sink = ((window as unknown as { __roeErrorEvents: string[] }).__roeErrorEvents = [] as string[]);
    window.addEventListener(
      "error",
      (event) => {
        const message = event instanceof ErrorEvent ? event.message || (event.error instanceof Error ? event.error.message : "") : "";
        sink.push(message);
      },
      true,
    );
  });
  await loginAsTestAdmin(page);
});

async function readErrorEvents(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __roeErrorEvents?: string[] }).__roeErrorEvents ?? []);
}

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

  expect(await readErrorEvents(page), "no browser-reported error event reaches the user error surface").toEqual([]);
  expect(pageErrors, "no unhandled browser error reaches the user").toEqual([]);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "ResizeObserver" }), "no ResizeObserver toast reaches the user").toHaveCount(0);
  await expect(page.locator("vite-error-overlay"), "vite unhandled-error overlay never opens").toHaveCount(0);
});

/* FIRST-LOAD reproduction contract — user-ratified verbatim 2026-12-08:
 * fresh reload on any non-CRM path, open the launcher with NO intermediate
 * navigation, click through CRM → Impostazioni → click Enumeratori — the
 * ResizeObserver error fires the moment Enumeratori is clicked. The enum
 * leaves DO render. Any navigation before opening the launcher defuses the
 * reproduction (warmed layout/translation state) — that is why the warm-state
 * test above starting ON a CRM path never reproduced it. */
test("first-load enum cascade navigation never surfaces ResizeObserver unhandled errors", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // Diagnostic timeline — persistent evidence: WHEN translation/network churn
  // lands relative to each click, plus the final cascade geometry. The loop
  // hypothesis is async width churn feeding the column ResizeObserver while
  // the fourth column mounts; the timeline proves or kills it empirically.
  const t0 = Date.now();
  const timeline: { at_ms: number; event: string }[] = [];
  page.on("response", (response) => {
    const url = response.url();
    if (url.includes("translation") || url.includes("i18n")) timeline.push({ at_ms: Date.now() - t0, event: `response ${response.status()} ${url.replace(/^.*\/api\/v1\//, "/api/v1/")}` });
  });
  const mark = (event: string) => timeline.push({ at_ms: Date.now() - t0, event });

  // Wide realistic desktop viewport — at 1024 the enum column hits the
  // max-w-[25vw] clamp exactly (256px), which absorbs scrollbar-width feedback
  // and masks the loop; the user's real desktop leaves columns unclamped.
  await page.setViewportSize({ width: 1920, height: 950 });
  // The goto IS the first-load state — nothing may interact with the page
  // between hydration and the launcher opening, or the reproduction defuses.
  await page.goto("/system/chancellor/settings/sequences", { waitUntil: "domcontentloaded" });
  // Generic visible-link gate: the active leaf may sit inside a collapsed
  // sub-nav (hidden in DOM), so the documented `a[href^="/system/"]` gate
  // must be visibility-filtered — any rendered sidebar link proves hydration.
  await expect(page.locator('[data-sidebar="sidebar"] a[href^="/system/"]:visible').first(), "sidebar hydration gate").toBeVisible({ timeout: WAIT_BUDGET_MS });

  await page.getByTestId("app-launcher-trigger").click();
  await expect(page.getByTestId("app-launcher-panel"), "launcher opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
  mark("launcher open");

  await launcherRows(page, 0).filter({ hasText: "CRM" }).first().click();
  mark("click CRM");
  await expect(launcherRows(page, 1).filter({ hasText: "Impostazioni" }), "Impostazioni renders under the CRM root").toHaveCount(1, { timeout: WAIT_BUDGET_MS });
  mark("Impostazioni visible");

  await launcherRows(page, 1).filter({ hasText: "Impostazioni" }).first().click();
  mark("click Impostazioni");
  await expect(launcherRows(page, 2).filter({ hasText: "Enumeratori" }), "Enumeratori renders in the recursive cascade").toHaveCount(1, { timeout: WAIT_BUDGET_MS });
  mark("Enumeratori visible");

  await launcherRows(page, 2).filter({ hasText: "Enumeratori" }).first().click();
  mark("click Enumeratori");
  const enumLeaf = launcherRows(page, 3).filter({ hasText: "Dimensioni aziendali" }).first();
  await expect(enumLeaf, "enum leaves DO render — an error may never block the cascade").toBeVisible({ timeout: WAIT_BUDGET_MS });
  mark("enum leaves visible");

  // The loop error surfaces within the frame pumps right after the click —
  // five double-rAF rounds cover several layout passes without any fixed sleep.
  for (let pump = 0; pump < 5; pump++) {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  mark("frame pumps done");

  const geometry = await page.getByTestId("app-launcher-panel").evaluate((panelEl) => {
    const panel = panelEl as HTMLElement;
    const cols = [...panel.querySelectorAll<HTMLElement>("[data-launcher-col]")].map((col) => ({
      col: col.getAttribute("data-launcher-col"),
      offset_width: col.offsetWidth,
      vertical_overflow: col.scrollHeight > col.clientHeight,
      scroll_height: col.scrollHeight,
      client_height: col.clientHeight,
    }));
    return {
      panel_scroll_width: panel.scrollWidth,
      panel_client_width: panel.clientWidth,
      panel_offset_height: panel.offsetHeight,
      horizontal_overflow: panel.scrollWidth > panel.clientWidth,
      scroll_left: panel.scrollLeft,
      column_count: cols.length,
      columns: cols,
    };
  });

  const diagnostics = { timeline, geometry, error_events: await readErrorEvents(page) };
  await test.info().attach("first-load-cascade-diagnostics", {
    body: extJsonStringify(diagnostics),
    contentType: "application/json",
  });
  await test.info().attach("first-load-enum-cascade-visual-evidence", {
    body: await page.getByTestId("app-launcher-panel").screenshot(),
    contentType: "image/png",
  });

  expect(await readErrorEvents(page), "no browser-reported error event reaches the user error surface").toEqual([]);
  expect(pageErrors, "no unhandled browser error reaches the user").toEqual([]);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "ResizeObserver" }), "no ResizeObserver toast reaches the user").toHaveCount(0);
  await expect(page.locator("vite-error-overlay"), "vite unhandled-error overlay never opens").toHaveCount(0);
});
