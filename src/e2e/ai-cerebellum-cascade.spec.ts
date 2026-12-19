/**
 * ai-cerebellum-cascade — the governed END-USER cascade contract of the
 * cerebellum sheet (model → dtype), as ratified for the arch auto-wired
 * client-vocabulary cascade (ai-module-vertical-stream.md, lane 8):
 *
 *   1. DISABLED-UNTIL-PIVOT — the dtype picker is VISIBLE but disabled before
 *      a model is picked (arch discoverability semantics: the user sees the
 *      field exists and understands it depends on the pivot). The bespoke
 *      sheet historically HID it entirely — this spec is the definitive
 *      contract and is genuinely RED on that implementation.
 *   2. SCOPED OPTIONS — after picking a multi-dtype model the dtype options
 *      are EXACTLY the dtypes of that model's catalog rows — no more, no less.
 *   3. RESET-ON-PIVOT-CHANGE — changing the model resets a previously picked
 *      dtype (a stale dependent value is a silent integrity leak).
 *   4. AUTO-SELECT-SINGLE — picking a single-dtype model auto-selects the only
 *      possible dtype without opening the popover (arch-wide governed
 *      semantic, user-ratified 2026-12-15: the degenerate no-choice case;
 *      multi-option dtypes stay a deliberate user selection).
 *
 * Catalog models are discovered at runtime through the real API (robust to
 * data drift) — never hard-coded. No writes are performed: the write-path
 * contract lives in entity-crud-lifecycle.spec.ts; this spec pins picker
 * behavior only.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";

const AI_BASE = "/svc/nimue/api/v1/entities";

test.describe.configure({ mode: "serial" });

test.describe("ai_cerebellum cascade — governed end-user contract", () => {
  test("model → dtype: disabled-until-pivot, scoped options, reset-on-change, auto-select-single", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;

    // ── runtime catalog discovery: one multi-dtype model, one single-dtype
    //    model, both compatible and non-deleted. ──
    const modelsRes = await api.get(`${AI_BASE}/ai_model/list?page_size=100&deleted_records=INCLUDED`);
    const modelsBody = await modelsRes.text();
    expect(modelsRes.status(), modelsBody).toBe(200);
    const catalogRows = extJsonParse<{
      rows?: Array<{ model_id: string; name: string; dtype: string | null; is_compatible?: boolean; deleted_at?: string | null }>;
    }>(modelsBody).rows ?? [];
    const usable = catalogRows.filter(
      (row) => row.is_compatible && !row.deleted_at && row.dtype && !row.model_id.includes("#"),
    );
    const byModel = new Map<string, Set<string>>();
    for (const row of usable) {
      const set = byModel.get(row.model_id) ?? new Set<string>();
      set.add(row.dtype as string);
      byModel.set(row.model_id, set);
    }
    const multiEntry = [...byModel.entries()].find(([, dtypes]) => dtypes.size >= 2);
    const singleEntry = [...byModel.entries()].find(
      ([modelId, dtypes]) => dtypes.size === 1 && modelId !== multiEntry?.[0],
    );
    if (!multiEntry || !singleEntry) {
      throw new Error(
        `cascade spec requires at least one multi-dtype and one single-dtype compatible catalog model; got ${extJsonStringify([...byModel.entries()].map(([k, v]) => [k, [...v]]))}`,
      );
    }
    const [multiModelId, multiDtypes] = multiEntry;
    const [singleModelId, singleDtypes] = singleEntry;
    const singleDtype = [...singleDtypes][0];

    // ── open the console and the create sheet. ──
    const browserEvidence: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") browserEvidence.push(`${msg.type()}: ${msg.text().slice(0, 300)}`);
    });
    page.on("pageerror", (error) => browserEvidence.push(`pageerror: ${String(error).slice(0, 300)}`));

    // The sheet pickers derive from the catalog the console loads async —
    // opening the create sheet before the catalog response lands renders an
    // empty model picker (same reason the write-path spec polls the data
    // responses). Wait for the real network evidence, never a timer.
    const consoleData = { catalog: false };
    page.on("response", (response) => {
      const url = response.url();
      if (url.includes("/entities/ai_model/list") && response.status() === 200) consoleData.catalog = true;
    });

    await page.goto("/system/nimue/console", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("sidebar-profile-menu-trigger")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.getByTestId("remote-page-content")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.getByTestId("ai-settings-models-section")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect.poll(() => consoleData.catalog, { timeout: WAIT_BUDGET_MS }).toBe(true);

    await page.getByTestId("ai-cerebellum-create-cta").click();
    await expect(page.getByTestId("ai-cerebellum-panel")).toBeVisible({ timeout: WAIT_BUDGET_MS });

    const dtypeTrigger = page.getByTestId("ai-cerebellum-dtype");

    // ── 1. DISABLED-UNTIL-PIVOT: the dtype picker is visible but disabled
    //    before any model is picked. ──
    await expect(dtypeTrigger, "dtype picker must be VISIBLE before the pivot is picked (arch discoverability)").toBeVisible({
      timeout: WAIT_BUDGET_MS,
    });
    await expect(dtypeTrigger, "dtype picker must be DISABLED while the pivot is empty").toHaveAttribute("aria-disabled", "true");

    // ── helper: pick a model in the model combobox. ──
    async function pickModel(modelId: string) {
      await page.getByTestId("ai-cerebellum-model").click();
      const popover = page.locator('[data-slot="popover-content"]:visible').last();
      await popover.locator('[data-slot="command-input"]').fill(modelId);
      await popover.locator('[data-slot="command-item"]').first().click();
      await expect(page.getByTestId("ai-cerebellum-model")).not.toHaveAttribute("aria-disabled", "true", {
        timeout: WAIT_BUDGET_MS,
      });
    }

    // ── 2. picking a multi-dtype model ENABLES the dtype picker. ──
    await pickModel(multiModelId);
    await expect(dtypeTrigger, "dtype picker must enable once the pivot carries a value").not.toHaveAttribute(
      "aria-disabled",
      "true",
      { timeout: WAIT_BUDGET_MS },
    );

    // ── 3. the dtype options are EXACTLY the model's catalog dtypes. ──
    await dtypeTrigger.click();
    const dtypePopover = page.locator('[data-slot="popover-content"]:visible').last();
    await expect(dtypePopover.locator('[data-slot="command-item"]').first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const optionTexts = (await dtypePopover.locator('[data-slot="command-item"]').allTextContents()).map((t) => t.trim());
    const expected = [...multiDtypes].sort();
    expect(
      [...optionTexts].sort(),
      `dtype options for ${multiModelId} must be exactly ${extJsonStringify(expected)}, got ${extJsonStringify(optionTexts)}`,
    ).toEqual(expected);

    // ── pick one dtype deliberately, verify the trigger shows it. ──
    const pickedDtype = expected[0];
    await dtypePopover.locator('[data-slot="command-item"]').filter({ hasText: pickedDtype }).first().click();
    await expect(dtypeTrigger).toContainText(pickedDtype, { timeout: WAIT_BUDGET_MS });

    // ── 4. RESET-ON-PIVOT-CHANGE: switching to another model resets the
    //    previously picked dtype. The reset target MUST be multi-dtype: on a
    //    single-dtype target auto-select-single legitimately refills the
    //    picker right after the reset (governed composition), and the stale
    //    dtype may be a substring of the fresh one ("q4" ⊂ "q4f16") — both
    //    effects would mask a broken reset behind noise. Exact-match polling
    //    on the trigger text discriminates a stuck value cleanly. ──
    const otherMultiEntry = [...byModel.entries()].find(
      ([modelId, dtypes]) => modelId !== multiModelId && dtypes.size >= 2,
    );
    if (otherMultiEntry) {
      await pickModel(otherMultiEntry[0]);
      await expect
        .poll(async () => (await dtypeTrigger.textContent())?.trim() ?? "", { timeout: WAIT_BUDGET_MS })
        .not.toBe(pickedDtype);
    } else {
      // degraded catalog (no second multi-dtype model): the observable is the
      // composed reset+auto-select converging to the single target's dtype.
      await pickModel(singleModelId);
      await expect(dtypeTrigger).toContainText(singleDtype, { timeout: WAIT_BUDGET_MS });
    }

    // ── 5. AUTO-SELECT-SINGLE: picking a single-dtype model auto-selects the
    //    only possible dtype — no popover interaction. ──
    await pickModel(singleModelId);
    await expect(
      dtypeTrigger,
      `single-dtype model ${singleModelId} must auto-select its only dtype ${singleDtype}`,
    ).toContainText(singleDtype, { timeout: WAIT_BUDGET_MS });

    expect(browserEvidence, `browser errors during cascade spec: ${browserEvidence.join(" | ")}`).toEqual([]);
  });
});
