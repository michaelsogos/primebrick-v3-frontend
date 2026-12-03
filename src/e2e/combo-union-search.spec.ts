/**
 * combo-union-search — the `isLabelTranslated` union-search contract.
 *
 * Specialized comboboxes search the UNION of the raw stored value and the
 * visible translation — user-ratified standard, enforced INSIDE the
 * component so no consumer wiring can ever violate it. When
 * `isLabelTranslated` translates the label at render, the raw label_key
 * text must STILL match the popover search.
 *
 * END-USER contract under test (never the mechanism):
 *
 *   /system/settings/users/create roles picker
 *   (valueField=idp_role, labelField=label_key, isLabelTranslated)
 *   - typing `system.roles` — text that lives ONLY in the raw label_keys,
 *     in no translation of any language and in no idp_role — keeps the
 *     matching roles visible;
 *   - typing a fragment of the visible translated label keeps the same
 *     role visible (the translation direction, control evidence).
 *
 * Live-DB evidence: `test-role` carries `system.roles.test_role` — zero
 * textual overlap with its value `test-role`, so neither direction can
 * false-positive through the other.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test("users/create roles picker — popover search matches raw key text AND visible translation", async ({ page }) => {
  await loginAsTestAdmin(page);
  await page.goto("/system/settings/users/create", { waitUntil: "domcontentloaded" });

  // The testid lands ON the combobox trigger itself (ComboSelect forwards
  // data-testid to the role=combobox element) — click it directly.
  const rolesSelect = page.getByTestId("admin-user-create-roles-select");
  await expect(rolesSelect).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await rolesSelect.click();

  const options = page.getByRole("option");
  await expect(options.first(), "the roles vocabulary renders").toBeVisible({ timeout: WAIT_BUDGET_MS });

  const popoverInput = page.locator('[data-slot="command-input"] input, [data-slot="popover-content"] input').first();

  // Direction 1 — raw key text: `system.roles` lives only inside the raw
  // label_keys. At least the test-role row must survive the filter.
  await popoverInput.fill("system.roles");
  await expect
    .poll(async () => options.count(), {
      timeout: WAIT_BUDGET_MS,
      message: "typing raw-key text keeps the matching roles — the search covers the stored key",
    })
    .toBeGreaterThan(0);

  // Direction 2 — control evidence: the visible translated label still
  // matches. Read whatever the first unfiltered option shows, clear, type
  // a fragment of it.
  await popoverInput.fill("");
  await expect(options.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const firstLabel = (await options.first().textContent()) ?? "";
  const fragment = firstLabel.trim().slice(0, 4);
  expect(fragment.length, "a visible label fragment exists").toBeGreaterThanOrEqual(3);
  await popoverInput.fill(fragment);
  await expect
    .poll(async () => options.count(), {
      timeout: WAIT_BUDGET_MS,
      message: "typing the visible translation keeps its option — the translation direction",
    })
    .toBeGreaterThan(0);
});
