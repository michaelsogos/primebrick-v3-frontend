/**
 * elt-overlay-keyboard-scope — when an overlay is open inside the record
 * sheet, the list behind owns NO keys (arch-ianaof plan, Part E/E2 —
 * user-reproduced journey 2026-11-29).
 *
 * END-USER contract under test (never the mechanism):
 *
 *   The user opens a customer record sheet over the list, opens the date
 *   picker popover inside the sheet and works it with the keyboard —
 *   arrows step the wheels, Enter confirms the pick:
 *
 *   1. the popover IS visible above the sheet — in-sheet overlays keep
 *      working (the regression direction of the layering work);
 *   2. arrow keys and Enter never reach the list behind — no row focus
 *      movement, and the row action menu NEVER appears over the sheet;
 *   3. Enter confirms the pick — the popover closes, exactly as it does
 *      when the user works the picker by hand.
 *
 * RED today: the ELT keybind listens on `svelte:window` without any overlay
 * guard — arrows move the row focus and Enter opens the row action menu
 * behind the sheet (the user's own reproduction).
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const TS = Date.now();
const NAME = `E2E KbdScope ${TS}`;

test.describe("elt overlay keyboard scope — the sheet owns its keys", () => {
  test.afterAll(async () => {
    const pool = getPool();
    await pool.query("DELETE FROM crm.customers WHERE display_name = $1", [NAME]);
  });

  test("keys inside the sheet picker never reach the list behind", async ({ page }) => {
    test.setTimeout(120_000);
    await loginAsTestAdmin(page);

    // ── Create a minimal customer WITHOUT the onboarding pick — the
    //    write-once pair stays editable in the record sheet. ──
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();
    const typeField = page.getByTestId("entity-form-field-customer_type_uuid");
    await typeField.locator('[role="combobox"]').first().click();
    await page.locator('[data-slot="command-item"]:visible').first().waitFor({ timeout: WAIT_BUDGET_MS });
    await page.locator('[data-slot="command-item"]:visible').filter({ hasText: /privat/i }).first().click();
    const qualField = page.getByTestId("entity-form-field-qualification_uuid");
    await qualField.locator('[role="combobox"]').first().click();
    await page.locator('[data-slot="command-item"]:visible').first().waitFor({ timeout: WAIT_BUDGET_MS });
    await page.locator('[data-slot="command-item"]:visible').first().click();
    await page.getByTestId("entity-form-field-display_name").locator("input").first().fill(NAME);
    await page.getByTestId("entity-form-field-status").locator('[role="combobox"]').click();
    const activeOption = page.getByRole("option", { name: "Active", exact: true });
    await expect(activeOption.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await activeOption.first().click();
    await page.getByTestId("entity-form-submit").click();

    const pool = getPool();
    let rows = { rows: [] as Record<string, unknown>[] };
    for (let i = 0; i < 20 && rows.rows.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 500));
      rows = await pool.query("SELECT uuid FROM crm.customers WHERE display_name = $1", [NAME]);
    }
    expect(rows.rows.length, "the customer row exists — the submit completed").toBe(1);

    // ── The user's journey: open the record sheet over the list. ──
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    await page.getByTestId("entity-search").locator("input").first().fill(NAME);
    const row = page.locator("tr", { hasText: NAME });
    await expect(row.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.first().dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // The record sheet opens READONLY by contract — the user toggles edit
    // mode with the pencil before working the fields (the manual journey).
    await page.getByTestId("entity-record-sheet-edit-toggle").click();

    // ── Open the date picker popover inside the sheet. ──
    const onboardingField = sheet.getByTestId("entity-form-field-onboarding_at");
    await expect(onboardingField, "the onboarding picker is editable — the pair was never set").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await onboardingField.locator('[data-slot="popover-trigger"], button').first().click();
    const popover = page.locator('[data-slot="popover-content"]:visible');
    await expect(
      popover,
      "the picker popover renders above the sheet — in-sheet overlays keep working",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // ── The leak contract: arrows then Enter inside the popover. Before
    //    the fix the first arrow focuses a list row and Enter opens the
    //    row action menu over the sheet — the exact symptom the user hit. ──
    // The user's real interaction — no programmatic focus: the popover's own
    // documented keyboard contract jumps focus to the first wheel on the
    // first arrow. This is also the authentic leak path: keys pressed while
    // focus sits in the popover chrome are exactly what the user hit.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");

    await expect(
      popover,
      "Enter confirms the pick — the popover closes, as when the user works it by hand",
    ).toBeHidden({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.locator('[data-slot="dropdown-menu-content"]:visible'),
      "the row action menu NEVER appears over the sheet — the list owns no keys here",
    ).toHaveCount(0);
  });
});
