import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * status_reason DROP — the end-user contract (parent-plan task 7):
 * the column is dead (zero logic consumes it, zero rows carry a value) and
 * the `@reason` generalized architecture will own the concept properly.
 * Until then, NO surface may render the field: not the create form, not
 * the record sheet, not the list column selector.
 */

test.describe("crm customers — status_reason is gone from every surface", () => {
  test("the dead column never renders: create form, record sheet, column selector", async ({ page }) => {
    test.setTimeout(60_000);
    await loginAsTestAdmin(page);

    // ── Create form: no status_reason control. ──
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();
    await expect(
      page.getByTestId("entity-form-field-status_reason"),
      "the create form never renders the dropped column",
    ).toHaveCount(0);

    // ── Record sheet: open any customer row — no status_reason field. ──
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr[data-row-uuid], tbody tr").first();
    await expect(row).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      sheet.getByTestId("entity-form-field-status_reason"),
      "the record sheet never renders the dropped column",
    ).toHaveCount(0);

    // ── List column selector: the column is not even a hidden option. ──
    await page.keyboard.press("Escape");
    await page.getByTestId("elt-column-selector").first().click();
    await expect(
      page.getByTestId("columns-toggle-status_reason"),
      "the column selector never offers the dropped column — not even hidden",
    ).toHaveCount(0);
  });
});
