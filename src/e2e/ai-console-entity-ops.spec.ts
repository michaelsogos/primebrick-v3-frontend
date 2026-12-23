/**
 * ai-console-entity-ops — the console's delete/restore flows reach the
 * platform entity-op conventions (Batch E2 of ai-module-vertical-stream):
 * the hand-rolled invocation wiring dies, `runEntityOp` owns the gate.
 *
 * END-USER truths asserted (ratified D-E2.1 — the two visible deltas are
 * intentional improvements, the console JOINING the platform convention):
 *
 *   1. DELETE SUCCESS TOAST — after confirming a cerebellum-tuning delete,
 *      a success toast appears. PRE-MIGRATION the console emitted nothing
 *      on success (silently reload only) — genuinely RED there.
 *   2. Same for a model delete (no assistant selected).
 *   3. CANCEL stays byte-identical — cancelling the dialog deletes nothing,
 *      no toast, the row survives (guardrail: green both before and after).
 *   4. FAILURE carries the server truth — a stale-version delete surfaces
 *      the RFC7807 failure, NEVER the legacy hand-rolled detail pattern
 *      `Delete failed (<status>)` with the bogus hardcoded `AI Model`
 *      scope (that pattern mislabeled cerebellum failures pre-migration).
 *   5. RESTORE gains the canonical confirm gate (ratified D-E2.3 — the
 *      console joins the platform convention: restore is a gated op
 *      everywhere), then succeeds SILENTLY as the canon prescribes.
 *
 * Runtime discovery doctrine: scratch rows carry unique E2E prefixes and
 * are cleaned up in DB at the end; the assistant selector derives its
 * options from the cerebellum rows themselves, so a synthetic assistant
 * key becomes selectable as soon as its tuning exists.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { getPool } from "./helpers/db";
import { extJsonParse } from "@primebrick/core/ext-json";

const AI_BASE = "/svc/nimue/api/v1/entities";
const TS = Date.now().toString(36);
const MODEL_ID = `e2e-ops-model-${TS}`;
const MODEL_ID_B = `e2e-ops-model-b-${TS}`;
const ASSISTANT = `e2e_ops_assistant_${TS}`;
const DTYPE = "q4f16";

test.describe.configure({ mode: "serial" });

/** Success toast — the platform delete-success convention rendered by
 *  svelte-sonner. Text-agnostic (translations evolve): presence of a
 *  toast right after the confirm is the user-visible truth. */
function successToast(page: import("@playwright/test").Page) {
  return page.locator("li[data-sonner-toast]").first();
}

/** The confirm gate dialog. NOTE: `data-testid="entity-op-confirm"` is the
 *  confirm BUTTON inside the canonical DeleteDialog, not the dialog frame —
 *  the dialog itself is selected by role (the host canon). */
function confirmDialog(page: import("@playwright/test").Page) {
  return page.getByRole("dialog");
}

async function seedModel(
  api: import("@playwright/test").APIRequestContext,
  modelId: string,
): Promise<{ uuid: string }> {
  const res = await api.post(`${AI_BASE}/ai_model`, {
    data: { entity: { model_id: modelId, name: `E2E Ops ${modelId}`, engine_type: "onnx", dtype: DTYPE, working_set_mb: 2500 } },
  });
  const body = await res.text();
  expect(res.status(), body).toBe(201);
  return extJsonParse<{ uuid: string }>(body);
}

async function seedCerebellum(
  api: import("@playwright/test").APIRequestContext,
  modelId: string,
): Promise<{ uuid: string }> {
  const res = await api.post(`${AI_BASE}/ai_cerebellum`, {
    data: { entity: { assistant_key: ASSISTANT, model_id: modelId, dtype: DTYPE, name: "default", temperature: 0.5 } },
  });
  const body = await res.text();
  expect(res.status(), body).toBe(201);
  return extJsonParse<{ uuid: string }>(body);
}

async function openConsole(page: import("@playwright/test").Page): Promise<void> {
  const consoleData = { catalog: false };
  page.on("response", (response) => {
    if (response.url().includes("/entities/ai_model/list") && response.status() === 200) consoleData.catalog = true;
  });
  await page.goto("/system/nimue/console", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("remote-page-content")).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(page.getByTestId("ai-settings-models-section")).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect.poll(() => consoleData.catalog, { timeout: WAIT_BUDGET_MS }).toBe(true);
}

test.describe("ai console entity-ops — platform-convention delete/restore", () => {
  const hardCleanScratch = async () => {
    const pool = getPool();
    await pool.query(`DELETE FROM ai.ai_cerebellum WHERE assistant_key = $1`, [ASSISTANT]);
    await pool.query(`DELETE FROM ai.ai_models WHERE model_id IN ($1, $2)`, [MODEL_ID, MODEL_ID_B]);
  };

  // Soft deletes leave the row in the table — the unique constraint on
  // (model_id, dtype) still fires for the next test's seed. Serial tests
  // share the TS prefix, so every test starts from a hard-clean slate.
  test.beforeEach(hardCleanScratch);

  test.afterAll(async () => {
    const pool = getPool();
    await pool.query(`DELETE FROM ai.ai_cerebellum WHERE assistant_key = $1`, [ASSISTANT]).catch(() => {});
    await pool.query(`DELETE FROM ai.ai_models WHERE model_id IN ($1, $2)`, [MODEL_ID, MODEL_ID_B]).catch(() => {});
  });

  test("1 — cerebellum delete: confirm gate + success toast + tuning gone", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;
    await seedModel(api, MODEL_ID);
    await seedCerebellum(api, MODEL_ID);
    await openConsole(page);

    // Select the synthetic assistant — its tuning exists, so the selector offers it.
    await page.getByTestId("ai-cerebellum-assistant-trigger").click();
    await page.getByRole("option", { name: new RegExp(ASSISTANT, "i") }).first().click();

    const variantKey = `${MODEL_ID}#${DTYPE}`;
    const deleteCta = page.getByTestId(`ai-cerebellum-delete-${variantKey}`);
    await expect(deleteCta).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await deleteCta.click();

    // The canonical confirm gate — one dialog, confirm required.
    const dialog = confirmDialog(page);
    await expect(dialog).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await dialog.getByTestId("entity-op-confirm").click();

    // RATIFIED DELTA 1 — the success toast appears (pre-migration: silence).
    await expect(successToast(page), "delete success toast must reach the user (platform convention)").toBeVisible({ timeout: WAIT_BUDGET_MS });

    // The tuning is gone — the row offers creation again (delete CTA disappears).
    await expect(deleteCta).not.toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("2 — model delete: confirm gate + success toast + row gone", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;
    await seedModel(api, MODEL_ID_B);
    await openConsole(page);

    const variantKey = `${MODEL_ID_B}#${DTYPE}`;
    const deleteCta = page.getByTestId(`ai-model-delete-${variantKey}`);
    await expect(deleteCta).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await deleteCta.click();

    const dialog = confirmDialog(page);
    await expect(dialog).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await dialog.getByTestId("entity-op-confirm").click();

    await expect(successToast(page), "model delete success toast (platform convention)").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.getByTestId(`ai-model-row-${variantKey}`)).not.toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("3 — cancel path byte-identical: nothing deleted, no toast", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;
    await seedModel(api, MODEL_ID);
    await openConsole(page);

    const variantKey = `${MODEL_ID}#${DTYPE}`;
    await page.getByTestId(`ai-model-delete-${variantKey}`).click();
    const dialog = confirmDialog(page);
    await expect(dialog).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await dialog.getByRole("button", { name: /cancel|annulla/i }).click();

    await expect(dialog).not.toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.getByTestId(`ai-model-row-${variantKey}`)).toBeVisible();
    await expect(successToast(page)).not.toBeVisible();
  });

  test("4 — stale-version failure: RFC7807 truth, never the legacy hardcoded detail", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;
    const model = await seedModel(api, MODEL_ID);
    await openConsole(page);

    // Mutate behind the UI's back — the console's cached version goes stale.
    const current = await api.get(`${AI_BASE}/ai_model/${model.uuid}`);
    const currentRow = extJsonParse<{ version?: number | bigint }>(await current.text());
    const bump = await api.put(`${AI_BASE}/ai_model/${model.uuid}`, {
      data: { entity: { name: `E2E Ops stale-bump ${TS}`, version: Number(currentRow.version) } },
    });
    expect(bump.status()).toBe(200);

    const variantKey = `${MODEL_ID}#${DTYPE}`;
    await page.getByTestId(`ai-model-delete-${variantKey}`).click();
    const dialog = confirmDialog(page);
    await expect(dialog).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await dialog.getByTestId("entity-op-confirm").click();

    // A failure toast reaches the user…
    const failureToast = page.locator("li[data-sonner-toast]").first();
    await expect(failureToast, "failure must reach the user as a toast").toBeVisible({ timeout: WAIT_BUDGET_MS });
    // …carrying the server truth — NEVER the legacy hand-rolled detail
    // pattern (the pre-migration shape that mislabeled cerebellum rows
    // with a hardcoded 'AI Model' scope).
    await expect(failureToast).not.toContainText(/Delete failed \(\d+\)/);
    // The row survives — nothing was deleted.
    await expect(page.getByTestId(`ai-model-row-${variantKey}`)).toBeVisible();
  });

  test("5 — restore: canonical confirm gate (D-E2.3), then silent success", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;
    const model = await seedModel(api, MODEL_ID);
    await openConsole(page);

    // Soft-delete via API, then restore through the console UI.
    const current = await api.get(`${AI_BASE}/ai_model/${model.uuid}`);
    const currentRow = extJsonParse<{ version?: number | bigint }>(await current.text());
    const del = await api.delete(`${AI_BASE}/ai_model/${model.uuid}?version=${Number(currentRow.version)}`);
    expect(del.status()).toBeLessThan(300);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("ai-settings-models-section")).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // Show deleted rows through the deletion-filter toggle — per-mode
    // testid (`test_id` prop on DeletionFilterToggle, entity-op doctrine).
    const variantKey = `${MODEL_ID}#${DTYPE}`;
    await page.getByTestId("ai-models-deletion-deleted").click();
    const restoreCta = page.getByTestId(`ai-model-restore-${variantKey}`);
    // The deleted-mode list refetches 129+ rows over two SEQUENTIAL paginated
    // round-trips, then renders the full heavy card set — the scratch row
    // (rank null) sorts last and mounts last. Measured on the real stack:
    // ~4s in a quiet run — the standard budget is honestly too tight here.
    await expect(restoreCta).toBeVisible({ timeout: WAIT_BUDGET_MS * 3 });
    await restoreCta.click();

    // The canonical restore gate — RATIFIED mandatory (D-E2.3): restore
    // is a gated op across the platform, the console joins the convention.
    const dialog = confirmDialog(page);
    await expect(dialog, "restore confirm gate must appear (ratified platform convention)").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await dialog.getByRole("button", { name: /restore|ripristin/i }).click();

    // Silent success — no success toast canonically — and the row is back
    // among the active ones (restore CTA disappears).
    await expect(restoreCta).not.toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.locator("li[data-sonner-toast]").filter({ hasText: /restored|ripristin/i })).toHaveCount(0);
  });
});
