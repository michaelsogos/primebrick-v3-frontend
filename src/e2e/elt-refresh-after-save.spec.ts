import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * ELT refresh after save — the end-user contract (arch-ianaof task 11):
 * when a sheet save commits, the sheet CLOSES and the underlying list
 * reflects the new values WITHOUT any manual reload — the already-designed
 * BroadcastChannel refresh (useSyncChannel sender in EntityFormSurface →
 * receiver in useEntityList), preserving sorting/page/filters.
 *
 * RED proven 2026-11-30: save succeeded (toast + version bump) yet the list
 * still rendered the pre-save value — root cause: the customers host page
 * never wired syncChannel, so no receiver existed.
 */

const TS = Date.now();
const NAME = `E2E Refresh ${TS}`;

test.describe("elt refresh after save — save closes the sheet and the list reflects the write", () => {
  test.afterAll(async () => {
    const pool = getPool();
    await pool.query("DELETE FROM crm.customers WHERE display_name LIKE $1", [`E2E Refresh ${TS}%`]);
  });

  test("a sheet edit-save closes the sheet and updates the row underneath — no manual reload", async ({ page }) => {
    test.setTimeout(90_000);
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });

    // Seed directly — the row under test, no form noise.
    const pool = getPool();
    await pool.query(
      "INSERT INTO crm.customers (code, status, display_name) VALUES ($1, $2, $3)",
      [`R${TS}`.slice(0, 20), "ACTIVE", NAME],
    );

    await page.getByTestId("entity-search").locator("input").first().fill(NAME);
    const row = page.locator("tr", { hasText: NAME });
    await expect(row.first(), "the seeded row renders in the list").toBeVisible({ timeout: WAIT_BUDGET_MS });

    // Open the record sheet, flip to edit, change the name.
    await row.first().dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet, "the record sheet opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const editToggle = page.getByTestId("entity-record-sheet-edit-toggle");
    await expect(editToggle, "the pencil toggle is present before clicking").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await editToggle.click();
    const nameInput = sheet.getByTestId("entity-form-field-display_name").locator("input").first();
    await expect(nameInput, "the name input is editable before filling").toBeEditable({ timeout: WAIT_BUDGET_MS });
    const renamed = `${NAME} RENAMED`;
    await nameInput.fill(renamed);

    // Save — asserted visible AND enabled before the click, never blind.
    const submit = page.getByTestId("entity-form-submit");
    await expect(submit, "the save CTA is visible").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(submit, "the save CTA is enabled — the form is dirty").toBeEnabled({ timeout: WAIT_BUDGET_MS });
    await submit.click();

    // The save CLOSES the sheet — the user lands back on the list.
    await expect(sheet, "the save closes the sheet").toBeHidden({ timeout: WAIT_BUDGET_MS });

    // The end-user contract: the row in the list already shows the new value —
    // the designed refresh, never a manual reload.
    await expect(
      page.locator("tr", { hasText: renamed }).first(),
      "the list reflects the saved write immediately",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });
});
