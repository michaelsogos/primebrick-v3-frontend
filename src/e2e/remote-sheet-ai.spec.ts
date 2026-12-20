/**
 * Remote sheet end-to-end — the four ai-domain sheets (`ai.modelCache`,
 * `ai.modelTestReport`, `ai.cerebellum`, `ai.modelImport`) declared in the
 * ai service's nav.sheets[] must resolve through /modules discovery, load
 * the `ai-sheets.js` chunk, dispatch by ctx.sheet.key inside `mountSheet`,
 * and mount their content inside the host sheet surface.
 *
 * NOTE on module access: `page.evaluate` cannot reach the app's module
 * instance by specifier — vite dev forks `.svelte.ts` modules per URL
 * spelling and stamps internal imports with `?t=` after HMR. We import
 * the exact URL the app already fetched (performance resource entries),
 * which the browser module cache resolves to the live app instance.
 */
import { test, expect } from '@playwright/test';
import { loginAsTestAdmin } from './helpers/admin-login';

import { extJsonParse } from '@primebrick/core/ext-json';
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
// Serial — each test cold-loads the vendored chunks (~1.7MB) through the
// dev server; parallel workers multiply that fetch cost into timeouts.
test.describe.configure({ mode: 'serial' });

/** Import the sheet-manager instance the app itself is using. */
async function sheetManager(page: import('@playwright/test').Page) {
  let url: string | null = null;
  // Resource-timing entries are buffered as fetches complete (and the
  // buffer can fill) — poll instead of a fixed wait.
  await expect
    .poll(
      async () => {
        url = await page.evaluate(() => {
          const entries = performance
            .getEntriesByType('resource')
            .filter((e) => e.name.includes('sheet-manager.svelte'))
            .sort((a, b) => b.startTime - a.startTime);
          return entries[0]?.name ?? null;
        });
        return url;
      },
      { timeout: 15_000 },
    )
    .toBeTruthy();
  return url!;
}

async function openRemoteSheet(
  page: import('@playwright/test').Page,
  key: string,
  props: Record<string, unknown>,
  /** Prop names to stub as `() => {}` browser-side — functions cannot serialize through evaluate. */
  callbacks: string[] = [],
) {
  const url = await sheetManager(page);
  await expect
    .poll(
      async () =>
        page.evaluate(
          async ([u, k, p, cbNames]) => {
            const mod = await import(/* @vite-ignore */ u as string);
            const merged = { ...(p as Record<string, unknown>) };
            for (const name of cbNames as string[]) merged[name] = () => {};
            mod.openSheet(k, merged);
            return mod.sheetState.panelId;
          },
          [url, key, props, callbacks],
        ),
      { timeout: 15_000 },
    )
    .toBe(key);
}

async function closeSheet(page: import('@playwright/test').Page) {
  const url = await sheetManager(page);
  await page.evaluate(async (u) => {
    const mod = await import(/* @vite-ignore */ u as string);
    mod.closeSheet();
  }, url);
  await expect(page.getByTestId('remote-sheet-mount')).toBeHidden({ timeout: WAIT_BUDGET_MS });
}

async function aiEntityRows(page: import('@playwright/test').Page, entity: string) {
  const res = await page.request.get(`/svc/nimue/api/v1/entities/${entity}/list?page_size=5`);
  expect(res.status(), `${entity} list reachable`).toBe(200);
  const body = (await res.text().then((t) => extJsonParse<unknown>(t))) as { rows: Record<string, unknown>[] };
  return body.rows;
}

test.beforeEach(async ({ page }) => {
  // The remote-page warm prefetch floods the performance resource buffer
  // (default 250 entries, oldest evicted first) — the sheet-manager module
  // URL fetched at layout mount would be evicted before the helper polls.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(8192));
  await loginAsTestAdmin(page);
  await page.goto('/system/nimue', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('sidebar-profile-menu-trigger').waitFor({ state: 'visible', timeout: 15_000 });
  // Let the app settle so every shell module URL is in the resource buffer.
  await page.waitForTimeout(2000);
});

test('remote page mounts ai-pages.js content on /system/nimue', async ({ page }) => {
  // The remote page chunk loads through the same module-assets route as the
  // sheets — a degraded service 502/503s it. Assert the content root mounts.
  await expect(page.getByTestId('remote-page-content')).toBeVisible({ timeout: 30_000 });
});

test('ai console renders the catalog and opens the cerebellum sheet from the user CTA', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));

  await expect(page.getByTestId('remote-page-content')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-testid^="ai-model-row-"]').first()).toBeVisible({ timeout: WAIT_BUDGET_MS });

  await page.getByTestId('ai-cerebellum-create-cta').click();
  await expect(page.getByTestId('ai-cerebellum-panel')).toBeVisible({ timeout: 30_000 });
  expect(pageErrors, 'the real console flow must not emit unhandled page errors').toEqual([]);

  await closeSheet(page);
});

test('cerebellum sheet: the user selects assistant and model through combobox popovers inside the sheet', async ({ page }) => {
  // End-user overlay contract inside a remote sheet: the combobox popover
  // must be visible AND clickable above the sheet surface — selection lands
  // on the trigger and unlocks the dependent dtype field. Fixture props are
  // plain serializable data; the sheet chrome is the real host engine.
  const models = [
    { model_id: 'e2e/overlay-model', name: 'E2E Overlay Model', dtype: 'q4f16', rank: 1 },
  ];
  const assistants = [{ key: 'e2e_overlay', name: 'app.smart.guide.ai.cerebellum_name' }];

  await openRemoteSheet(page, 'ai.cerebellum', { models, assistants, rows: [] });
  await expect(page.getByTestId('ai-cerebellum-panel')).toBeVisible({ timeout: 30_000 });

  await page.getByTestId('ai-cerebellum-assistant').click();
  const assistantPopover = page.locator('[data-slot="popover-content"]:visible').last();
  await assistantPopover.locator('[data-slot="command-item"]').first().click();

  await page.getByTestId('ai-cerebellum-model').click();
  const modelPopover = page.locator('[data-slot="popover-content"]:visible').last();
  await modelPopover.locator('[data-slot="command-item"]').first().click();
  await expect(page.getByTestId('ai-cerebellum-model')).toContainText('E2E Overlay Model', { timeout: WAIT_BUDGET_MS });
  await expect(page.getByTestId('ai-cerebellum-dtype')).toBeVisible({ timeout: WAIT_BUDGET_MS });

  await closeSheet(page);
});

test('ai.modelCache remote sheet mounts ModelCacheSection', async ({ page }) => {
  await openRemoteSheet(page, 'ai.modelCache', { active_model_id: null, model_ranks: {} });
  const mount = page.getByTestId('remote-sheet-mount');
  await expect(mount).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('remote-sheet-content')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('ai-model-cache-sheet')).toBeVisible({ timeout: 30_000 });
  await closeSheet(page);
});

test('ai.modelTestReport remote sheet renders a real model report', async ({ page }) => {
  const rows = await aiEntityRows(page, 'ai_model');
  const model = rows.find((r) => r['test_scores'] != null) ?? rows[0];
  expect(model, 'at least one ai_model row').toBeTruthy();

  await openRemoteSheet(page, 'ai.modelTestReport', { model });
  const mount = page.getByTestId('remote-sheet-mount');
  await expect(mount).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('remote-sheet-content')).toBeVisible({ timeout: 30_000 });
  // The report renders the model's own identity (name + model_id).
  await expect(mount).toContainText(String(model['model_id']), { timeout: 15_000 });
  await closeSheet(page);
});

test('ai.cerebellum remote sheet mounts the create form', async ({ page }) => {
  const models = await aiEntityRows(page, 'ai_model');
  const rows = await aiEntityRows(page, 'ai_cerebellum');

  await openRemoteSheet(page, 'ai.cerebellum', {
    models: models.filter((m) => m['is_alive'] !== false && m['is_compatible'] !== false),
    assistants: [],
    rows,
  }, ['onCreated']);
  const mount = page.getByTestId('remote-sheet-mount');
  await expect(mount).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('ai-cerebellum-panel')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('ai-cerebellum-save')).toBeVisible({ timeout: 20_000 });
  await closeSheet(page);
});

test('ai.modelImport remote sheet mounts the HF search surface', async ({ page }) => {
  await openRemoteSheet(page, 'ai.modelImport', { existing_model_ids: [] }, ['on_added']);
  const mount = page.getByTestId('remote-sheet-mount');
  await expect(mount).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('ai-model-import-search')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('ai-model-import-add')).toBeVisible({ timeout: 20_000 });
  await closeSheet(page);
});
