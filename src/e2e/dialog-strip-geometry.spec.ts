/**
 * dialog-strip-geometry — end-user chrome contract of the severity
 * strip on confirm dialogs: the strip must NEVER extend beyond the
 * dialog box, whatever the content. Regression: on customer_types the
 * delete dialog's red strip overhung the white box on the right by
 * ~11px — grid blowout from the long unbreakable recordName
 * (`custom.entities.customer_type.rows.<code>` — no break opportunities)
 * inflating the implicit auto column of Dialog.Content's grid.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const DICT_URL = "/crm/settings/customer_types";
const CODE = `e2e_lc_${Date.now().toString(36)}`;
const BASE_KEY = `custom.entities.customer_type.rows.${CODE}`;

test("delete-dialog strip never extends beyond the dialog box", async ({ page }) => {
  test.setTimeout(120_000);
  await loginAsTestAdmin(page);
  await page.goto(DICT_URL, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("entity-dict-page")).toBeVisible({ timeout: WAIT_BUDGET_MS });

  // Create the ad-hoc row through the real composer flow (UI-only).
  await page.getByTestId("dict-toolbar-add").click();
  const draft = page.getByTestId("dict-draft-row");
  await draft.locator('[data-dict-cell="code"] input').fill(CODE);
  await draft.locator('[data-dict-cell="label_key"]').click();
  const keySearch = page.getByPlaceholder(/entities\.customer_type\.rows\./);
  await keySearch.fill(BASE_KEY);
  await keySearch.press("Enter");
  await draft.getByTestId("dict-draft-confirm").click();
  await page.getByTestId("dict-bulk-save").click();
  const row = page
    .locator('[data-testid^="selectable-row-"]')
    .filter({ has: page.locator(`[title="${CODE}"]`) });
  await expect(row).toBeVisible();

  // Open the row delete dialog — the recordName is the long unbreakable key.
  await row.getByTestId("dict-row-delete").click();
  const dialog = page.locator('[role="dialog"]');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(BASE_KEY)).toBeVisible();

  // END-USER CONTRACT: every descendant of the dialog — the severity strip
  // included — stays inside the dialog box horizontally (1px tolerance for
  // anti-aliasing). The strip is the first child div (h-2 accent).
  const geom = await dialog.evaluate((dlg) => {
    const dr = dlg.getBoundingClientRect();
    const strip = dlg.querySelector(":scope > div")!.getBoundingClientRect();
    return { box: { left: dr.left, right: dr.right }, strip: { left: strip.left, right: strip.right } };
  });
  expect(
    geom.strip.right,
    `strip right edge ${geom.strip.right} overhangs dialog right edge ${geom.box.right}`,
  ).toBeLessThanOrEqual(geom.box.right + 1);
  expect(geom.strip.left).toBeGreaterThanOrEqual(geom.box.left - 1);

  // Cleanup: dismiss and delete the row physically (no purge CTA exists).
  await dialog.getByRole("button", { name: /cancel/i }).click();
  await getPool().query(`DELETE FROM crm.customer_types WHERE code = $1`, [CODE]);
});
