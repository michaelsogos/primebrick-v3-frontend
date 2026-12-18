/**
 * Boot budget — the doctrine codified as an end-user contract: on a warm
 * dev stack the shell reaches interactive state INSIDE the 5s expectation
 * budget. This spec is the empirical referee for the `timeout: 30000`
 * boot-gate literals spread across the corpus: if these measurements pass
 * with margin, the literals are fear, not need.
 *
 * Contracts (campaign: timeout-debt census 2026-12-10):
 *   BB-1 — job_triggers list: navigation → `table` visible < WAIT_BUDGET_MS
 *   BB-2 — create archetype popup: open → `entity-form-surface` visible
 *     < WAIT_BUDGET_MS
 *
 * Measured deltas are logged as evidence (exploratory diagnostics inside
 * the final spec, per workflow). Conventions: e2e-browser-session.md —
 * no waitForTimeout, hydration gate via sidebar nav link.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.use({ actionTimeout: 5000 });

test.describe("boot budget — doctrine measurement", () => {
  test("BB-1 — list boots to table inside the expectation budget", async ({ page }) => {
    await loginAsTestAdmin(page);
    const t0 = Date.now();
    await page.goto("/system/chancellor/job_triggers", { waitUntil: "domcontentloaded" });
    await expect(page.locator("table")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const delta = Date.now() - t0;
    console.log(`[boot-budget] BB-1 list→table: ${delta}ms (budget ${WAIT_BUDGET_MS}ms)`);
    expect(delta).toBeLessThan(WAIT_BUDGET_MS);
  });

  test("BB-2 — create archetype popup boots the form surface inside the budget", async ({ page, context }) => {
    await loginAsTestAdmin(page);
    await page.goto("/system/chancellor/job_triggers", { waitUntil: "domcontentloaded" });
    await expect(page.locator("table")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const t0 = Date.now();
    const [popup] = await Promise.all([
      context.waitForEvent("page", { timeout: WAIT_BUDGET_MS }),
      page.getByTestId("entity-create-cta").click(),
    ]);
    await popup.waitForLoadState("domcontentloaded");
    await expect(popup.getByTestId("entity-form-surface")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const delta = Date.now() - t0;
    console.log(`[boot-budget] BB-2 popup→form-surface: ${delta}ms (budget ${WAIT_BUDGET_MS}ms)`);
    expect(delta).toBeLessThan(WAIT_BUDGET_MS);
    await popup.close();
  });
});
