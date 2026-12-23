import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * Lane C — auto-select-single governed arch-wide: the end-user contract
 * on the PRODUCTION cascade (customer_account country → legal_form_uuid,
 * server-paged type:"ref" — the family the semantic had never covered).
 *
 * Catalog facts pinned by the spec itself (dev DB, runtime-discovered —
 * never a hardcoded assumption): `AG` (Antigua) carries exactly ONE
 * legal form; `TO` (Tonga) carries TWO. The contract:
 *
 *   1. picking a single-form country AUTO-SELECTS the only possible
 *      legal form — zero popover interaction (the degenerate no-choice
 *      case; before this lane the field sat empty waiting for a pick
 *      that had exactly one possible answer);
 *   2. switching to a multi-form country RESETS the pick and never
 *      auto-selects — a multi-option scope is a deliberate user choice;
 *   3. manual pick on a multi-option scope still works exactly as
 *      before — the semantic only fills the no-choice case, it never
 *      takes the choice away.
 *
 * RED pre-lane: no auto-select exists in the dispatcher — phase 1 fails
 * with the trigger empty after the AG pick.
 */

test.describe("lane C — auto-select-single on the production ref cascade", () => {
  test("legal_form converges for a single-form country, resets and stays deliberate for a multi-form one", async ({ page }) => {
    await loginAsTestAdmin(page);
    await page.goto("/crm/customer_accounts/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible({ timeout: WAIT_BUDGET_MS });

    const legalField = page.getByTestId("entity-form-field-legal_form_uuid");
    await expect(legalField).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const legalTrigger = legalField.locator('[role="combobox"]').first();

    // ── gate regression: disabled until the pivot carries a value. ──
    await expect(
      legalTrigger,
      "legal_form stays disabled until a country is picked — the cascade gate is untouched",
    ).toBeDisabled({ timeout: WAIT_BUDGET_MS });

    // country is a plain text column on the account — the user types the
    // ISO code; the cascade reacts to the value, not to a picker.
    const countryInput = page.getByTestId("entity-form-field-country").locator("input").first();

    // ── 1. AG — exactly ONE legal form exists: the value converges with
    //    zero popover interaction. ──
    await countryInput.fill("AG");
    await expect(
      legalTrigger,
      "a single-form country must auto-select the only possible legal form — no popover interaction",
    ).toContainText("International Business Corporation", { timeout: WAIT_BUDGET_MS });

    // ── 2. switch to TO — TWO legal forms: the AG pick resets away and
    //    NOTHING converges — a multi-option scope is deliberate. ──
    await countryInput.fill("TO");
    await expect(
      legalTrigger,
      "the stale AG pick must reset on the country switch",
    ).not.toContainText("International Business Corporation", { timeout: WAIT_BUDGET_MS });
    // give a wrongly-converging implementation the chance to betray
    // itself: the scoped fetch resolves quickly; the trigger must stay
    // empty of BOTH Tongan forms.
    await expect(
      legalTrigger,
      "a multi-form scope must never auto-select — the pick is a deliberate user choice",
    ).not.toContainText("Local Company");
    await expect(legalTrigger).not.toContainText("Overseas Company");

    // ── 3. manual pick on the multi-option scope works exactly as
    //    before — the semantic fills the no-choice case, it never takes
    //    the choice away. ──
    await legalTrigger.click();
    const items = page.locator('[data-slot="popover-content"]:visible').last().locator('[data-slot="command-item"]');
    await expect(items.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await items.filter({ hasText: "Local Company" }).first().click();
    await expect(
      legalTrigger,
      "the deliberate pick lands exactly as before the lane",
    ).toContainText("Local Company", { timeout: WAIT_BUDGET_MS });
  });
});
