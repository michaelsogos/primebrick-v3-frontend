/**
 * crm-customer-lang-picker — `format:"lang"` renders the canonical language picker.
 *
 * The documented contract (entity-metadata.mdx format table): `lang` →
 * "Language picker" — control AND validation enabled on FE. The wire
 * validation already exists in core (`isLang`/`checkFieldValue`); the
 * vocabulary is the canonical `SUPPORTED_LANGUAGES`; the picker chrome is
 * the SAME one the payload-map `locales` source renders — one lifted
 * vocabulary, both contexts (user-ratified DRY decision).
 *
 * END-USER contract under test (never the mechanism):
 *
 *   CREATE surface
 *   - `preferred_locale` renders a combobox — never a bare text input;
 *   - the popover lists the platform languages by their autonym
 *     (Italiano, English…) with flag rendering — exactly what the
 *     payload-map locale picker shows;
 *   - popover search matches both the autonym AND the raw tag (the union
 *     doctrine — here inherent: the value IS the tag);
 *
 *   ROUND-TRIP
 *   - selecting Italiano and submitting stores exactly `it-IT` (the wire
 *     tag, never the display label);
 *   - the record sheet reopens with the picker prefilled — the autonym
 *     visible, never a bare-tag textbox.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const TS = Date.now();
const DISPLAY_NAME = `E2E LangPicker ${TS}`;

test.describe("crm customer preferred_locale — the canonical language picker", () => {
  test.afterAll(async () => {
    const pool = getPool();
    await pool.query("DELETE FROM crm.customers WHERE display_name = $1", [DISPLAY_NAME]);
  });

  test("create renders the picker, stores the wire tag, detail prefills the autonym", async ({ page }) => {
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();

    // ── CREATE: the field is a combobox — never a bare text input. ──
    const localeField = page.getByTestId("entity-form-field-preferred_locale");
    await expect(localeField, "preferred_locale renders in the customer form").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const trigger = localeField.locator('[role="combobox"]').first();
    await expect(
      trigger,
      "preferred_locale is a combobox — the documented language picker, not a text input",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await trigger.click();

    // ── The vocabulary: the platform languages by autonym, with flags. ──
    const options = page.getByRole("option");
    await expect(options.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      options.filter({ hasText: "Italiano" }).first(),
      "Italiano renders by its autonym — the payload-map locale chrome",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      options.filter({ hasText: "Deutsch" }).first(),
      "Deutsch renders by its autonym",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    // Capitalization contract (user-ratified 2026-11-28): every label starts
    // uppercase — autonyms differ by orthography (Deutsch/English vs
    // italiano/français); the canonical picker capitalizes uniformly.
    const capitalRow = options.filter({ hasText: /Italiano/ }).first();
    await expect(
      capitalRow,
      "the Italian row renders CAPITALIZED — Italiano, never lowercase italiano",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const labelTexts = (await options.allTextContents()).map((x) => x.trim());
    expect(labelTexts.length, "the closed vocabulary renders exactly the 7 canonical languages").toBe(7);
    const lowercaseLabels = labelTexts.filter((x) => /^\p{Ll}/u.test(x));
    expect(
      lowercaseLabels,
      `every language label starts uppercase — got lowercase: ${lowercaseLabels.join(", ")}`,
    ).toHaveLength(0);
    await expect(
      options.first().locator(".fi").first(),
      "options carry flag rendering — the same detailed anatomy as the payload-map picker",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // ── Union search — inherent: the value IS the tag. ──
    const popoverInput = page.locator('[data-slot="command-input"] input, [role="dialog"] input, [data-slot="popover-content"] input').first();
    await popoverInput.fill("ital");
    await expect(
      options.filter({ hasText: "Italiano" }).first(),
      "typing the autonym text keeps Italiano",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      options.filter({ hasText: "Deutsch" }),
      "autonym search narrows away non-matching languages",
    ).toHaveCount(0);
    await popoverInput.fill("it-");
    await expect(
      options.filter({ hasText: "Italiano" }).first(),
      "typing the raw tag text keeps Italiano — the union covers the stored value",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await popoverInput.fill("");

    // ── Select Italiano, complete the minimal form, submit. ──
    await options.filter({ hasText: "Italiano" }).first().click();
    const nameInput = page.getByTestId("entity-form-field-display_name").locator("input").first();
    await nameInput.fill(DISPLAY_NAME);
    await page.getByTestId("entity-form-field-status").locator('[role="combobox"]').click();
    await page.getByRole("option", { name: "Active", exact: true }).first().click();

    const submit = page.getByTestId("entity-form-submit");
    await expect(submit).toBeEnabled({ timeout: WAIT_BUDGET_MS });
    await submit.click();
    await expect.poll(() => page.url(), { timeout: WAIT_BUDGET_MS }).toMatch(/\/crm\/customers$/);

    // ── WIRE truth: the DB carries exactly the BCP-47 tag. ──
    const pool = getPool();
    const rows = await pool.query("SELECT preferred_locale FROM crm.customers WHERE display_name = $1", [DISPLAY_NAME]);
    expect(rows.rows.length, "the customer row exists").toBe(1);
    expect(
      rows.rows[0].preferred_locale,
      "the stored value is the wire tag it-IT — never the display label",
    ).toBe("it-IT");

    // ── DETAIL: the record sheet prefills the picker with the autonym. ──
    const createdRow = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(createdRow, "the freshly created row is served in the list").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await createdRow.dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet, "the record sheet opens as the detail surface").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const detailLocaleField = sheet.getByTestId("entity-form-field-preferred_locale");
    await expect(detailLocaleField, "the locale field renders inside the sheet form").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      detailLocaleField,
      "the detail prefill shows the autonym — what the user picked, rendered the canonical way",
    ).toContainText(/italiano/i, { timeout: WAIT_BUDGET_MS });
  });
});
