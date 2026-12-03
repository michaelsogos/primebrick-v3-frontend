/**
 * crm-ref-combo-translation — dict-backed ref combos render TRANSLATED labels.
 *
 * The authored contract (customer_type.meta.ts): "ref-combos resolve row
 * labels through i18n: the cell value is the key, the renderer translates
 * it". Dict rows store `label_key` as their display field — the combo must
 * resolve it through the dictionaries exactly like the dict list cells do.
 * Non-key display values render verbatim.
 *
 * END-USER contract under test (never the mechanism):
 *
 *   CREATE surface
 *   - opening the customer-type combo shows TRANSLATED row labels —
 *     never raw `crm.entities.*` key text;
 *   - same for the qualification combo.
 *
 *   DETAIL surface
 *   - a customer created with a type reopens with the type combo
 *     prefilled with the TRANSLATED label — never the raw key.
 *
 * Language-independence: the decisive negative is the absence of raw
 * key text (`crm.entities.`); the positive matches the shared stem
 * /privat/i covering every seeded translation (Private/Privato/
 * Privatperson/Privé/Privado).
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const TS = Date.now();
const DISPLAY_NAME = `E2E RefCombo ${TS}`;

test.describe("crm ref combos — dict labels render translated, never raw keys", () => {
  test.afterAll(async () => {
    const pool = getPool();
    await pool.query("DELETE FROM crm.customers WHERE display_name = $1", [DISPLAY_NAME]);
  });

  test("create surface — type and qualification combos show translated labels; detail prefills translated", async ({ page }) => {
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();

    // ── CREATE: the customer-type combo never shows raw key text. ──
    const typeField = page.getByTestId("entity-form-field-customer_type_uuid");
    await expect(typeField).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await typeField.locator('[role="combobox"]').first().click();
    const typeOptions = page.getByRole("option");
    await expect(typeOptions.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      typeOptions.filter({ hasText: "crm.entities." }),
      "no combo option renders raw i18n key text — the renderer translates",
    ).toHaveCount(0);
    const privateOption = typeOptions.filter({ hasText: /privat/i }).first();
    await expect(
      privateOption,
      "the private type row renders its TRANSLATED label (Private/Privato/…)",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // ── Popover search — union semantics over BOTH the raw stored key AND
    //    the visible translation (user-ratified regression contract). ──
    const popoverInput = page.locator('[data-slot="command-input"] input, [role="dialog"] input, [data-slot="popover-content"] input').first();
    // Direction 1 — key text: `crm.entities` is in every type KEY and in NO
    // translation of any language. Every type option must survive.
    await popoverInput.fill("crm.entities");
    await expect(
      typeOptions.filter({ hasText: /privat/i }).first(),
      "typing raw-key text keeps the matching options — the search covers the stored label",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      typeOptions.filter({ hasText: /pubblica|public/i }).first(),
      "key-text search never narrows away sibling rows sharing the key namespace",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    // Direction 2 — translation-only text: `pub` is in both PA translations
    // (Pubblica/Public) and in NO key — the server cannot match it, the
    // complete client-side vocabulary must filter exactly instead.
    await popoverInput.fill("pub");
    await expect(
      typeOptions.filter({ hasText: /pubblica|public/i }).first(),
      "typing translation text keeps the PA option — the search covers what the user SEES",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await popoverInput.fill("");

    await privateOption.click();

    // ── CREATE: same contract on the qualification combo. ──
    const qualField = page.getByTestId("entity-form-field-qualification_uuid");
    await qualField.locator('[role="combobox"]').first().click();
    const qualOptions = page.getByRole("option");
    await expect(qualOptions.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      qualOptions.filter({ hasText: "crm.entities." }),
      "the qualification combo never renders raw i18n key text either",
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    // ── Complete the minimal form exactly like the end user. ──
    const nameInput = page.getByTestId("entity-form-field-display_name").locator("input").first();
    await nameInput.fill(DISPLAY_NAME);
    await page.getByTestId("entity-form-field-status").locator('[role="combobox"]').click();
    await page.getByRole("option", { name: "Active", exact: true }).first().click();

    const submit = page.getByTestId("entity-form-submit");
    await expect(submit).toBeEnabled({ timeout: WAIT_BUDGET_MS });
    await submit.click();
    await expect.poll(() => page.url(), { timeout: WAIT_BUDGET_MS }).toMatch(/\/crm\/customers$/);

    // ── DETAIL: the prefilled type combo shows the TRANSLATED label. ──
    // CRM customers have NO `kind:"detail"` route — the end-user record
    // surface is the `entity.record` sheet via row double-click (the
    // governed fallback in EntityTablePage).
    const createdRow = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(createdRow, "the freshly created row is served in the list").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await createdRow.dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet, "the record sheet opens as the detail surface").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const detailTypeField = sheet.getByTestId("entity-form-field-customer_type_uuid");
    await expect(detailTypeField, "the type field renders inside the sheet form").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      detailTypeField.filter({ hasText: "crm.entities." }),
      "the detail prefill never shows the raw key",
    ).toHaveCount(0);
    await expect(
      detailTypeField,
      "the detail prefill shows the TRANSLATED type label",
    ).toContainText(/privat/i, { timeout: WAIT_BUDGET_MS });
  });
});
