import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * Bulk duplicate — single-selection activation, the end-user contract
 * (task 4): EVERY selection-driven bulk CTA activates at 1+ selected rows.
 * Duplicate was the lone outlier, hardcoded `< 2` — the user selects ONE
 * customer, the CTA must be enabled, and the clone lands in the DB.
 */

const TS = Date.now();
const CODE = `E2EDUP${TS}`;
const NAME = `E2E Dup ${TS}`;

test.describe("bulk duplicate — one selected row is enough", () => {
  test.beforeAll(async () => {
    const pool = getPool();
    await pool.query("INSERT INTO crm.customers (code, display_name, status) VALUES ($1, $2, 'ACTIVE')", [CODE, NAME]);
  });

  test.afterAll(async () => {
    const pool = getPool();
    await pool.query("DELETE FROM crm.customers WHERE display_name = $1", [NAME]);
  });

  test("select one row → duplicate CTA enabled → confirm → the clone exists", async ({ page }) => {
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    await expect(page.locator("table")).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // Find the seeded row through the quick search.
    await page.getByTestId("entity-search").locator("input").first().fill(CODE);
    const row = page.locator("tr", { hasText: CODE });
    await expect(row.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // ── THE CONTRACT — one row selected, the duplicate CTA is enabled. ──
    await page.getByTestId("bulk-actions-toggle").click();
    await row.first().getByRole("checkbox", { name: "select row" }).click();

    const toolbar = page.getByTestId("bulk-actions-toolbar");
    const duplicateCta = toolbar.getByRole("button", { name: /duplica|duplicate/i });
    await expect(duplicateCta, "the duplicate CTA renders for the customers entity").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      duplicateCta,
      "ONE selected row activates the duplicate CTA — every selection-driven bulk CTA starts at 1+",
    ).toBeEnabled({ timeout: WAIT_BUDGET_MS });

    // ── The action end-to-end: confirm dialog → clone in the DB. ──
    await duplicateCta.click();
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await dialog.locator("button").last().click();

    await expect(dialog, "the dialog closes — the duplication completed").toBeHidden({ timeout: WAIT_BUDGET_MS });

    const pool = getPool();
    const count = await pool.query("SELECT COUNT(*)::int AS n FROM crm.customers WHERE display_name = $1", [NAME]);
    expect(
      count.rows[0].n,
      "the clone row exists in the DB — one source row duplicated into exactly two",
    ).toBe(2);
  });
});
