import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * depends_on cascade hint — the end-user contract (task 3):
 * when a field is cascade-disabled by its `depends_on` edge, an inline
 * hint renders UNDER the control explaining WHY — interpolated with the
 * pivot field's translated label — and disappears when the gate opens.
 *
 * End-user surface: the customer create form, where
 * `company_dimension_uuid` gates on the picked customer_type ROW's
 * `code` — a private person has no company dimension.
 */

test.describe("crm depends_on hint — cascade-disabled fields explain themselves inline", () => {
  test("company_dimension: hint appears with the pivot's translated label when disabled, vanishes when enabled", async ({ page }) => {
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();

    const dimField = page.getByTestId("entity-form-field-company_dimension_uuid");
    await expect(dimField).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const hint = dimField.getByTestId("dep-hint");

    // The pivot field's label AS RENDERED — the hint must interpolate the
    // translated label, never the raw key (capture-first: language-proof).
    const typeField = page.getByTestId("entity-form-field-customer_type_uuid");
    const pivotLabelText = (await typeField.locator("label").first().innerText()).trim();
    expect(pivotLabelText.length, "the pivot field renders a non-empty translated label").toBeGreaterThan(0);
    expect(
      pivotLabelText.includes("crm.entities."),
      "the pivot label itself is translated — raw keys never reach the hint",
    ).toBe(false);

    // ── Phase 1 — pick the private type: cascade closes, the hint
    //    explains WHY inline, interpolated with the pivot's label. ──
    await typeField.locator('[role="combobox"]').first().click();
    // The inline wheel picker renders role=option items in the same form —
    // dropdown interactions target the ComboSelect command-item anatomy only.
    const typeOptions = page.locator('[data-slot="command-item"]:visible');
    await expect(typeOptions.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await typeOptions.filter({ hasText: /privat/i }).first().click();

    await expect(
      dimField.locator('[role="combobox"]').first(),
      "a private person has no company dimension — the cascade disables the control",
    ).toBeDisabled({ timeout: WAIT_BUDGET_MS });
    await expect(
      hint,
      "the inline hint renders under the disabled control — the user never wonders WHY",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const hintText = (await hint.innerText()).trim();
    expect(
      hintText.includes(pivotLabelText),
      `the hint interpolates the pivot's TRANSLATED label — got: ${hintText} — expected to contain: ${pivotLabelText}`,
    ).toBe(true);
    expect(
      hintText.includes("crm.entities.") || hintText.includes("{field}"),
      "the hint never leaks raw keys or uninterpolated placeholders",
    ).toBe(false);

    // ── Phase 2 — switch to a company type: the gate opens, the hint
    //    disappears with it. ──
    await typeField.locator('[role="combobox"]').first().click();
    await expect(typeOptions.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await typeOptions.filter({ hasText: /pubblica|public|company/i }).first().click();

    await expect(
      dimField.locator('[role="combobox"]').first(),
      "a company type reopens the dimension control",
    ).toBeEnabled({ timeout: WAIT_BUDGET_MS });
    await expect(hint, "the hint disappears with the gate — no stale explanation chrome").toHaveCount(0);
  });
});
