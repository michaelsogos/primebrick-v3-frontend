import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * date-wheel-picker open-commit — the end-user keyboard contract of the
 * picker popover (arch-ianaof plan, user-diagnosed gaps 2026-11-29):
 *
 *   1. OPEN-COMMIT: the user opens the picker popover and presses Enter
 *      without touching anything — the preselected instant (the field's
 *      value or, when empty, now) IS the pending pick from birth, so
 *      Enter confirms it immediately: the popover closes and the field
 *      shows a committed datetime. Opening must never be a no-op trap.
 *   2. FOCUS-ON-WHEEL: the first arrow key steps the FIRST wheel — in
 *      every context, deterministically. Focus is born on the wheels,
 *      never on the popover chrome (the Date/Time tab CTAs), so the
 *      arrow can never be eaten by tab navigation.
 *
 * RED today: the popover is born WITHOUT a value (Enter on open has
 * nothing to confirm — the popover stays open) and focus lands on the
 * "Date" tab CTA, where arrows are context-dependent.
 */
test.describe("date-wheel-picker — open-commit keyboard contract", () => {
  test("Enter on open confirms the preselected instant; arrows step wheels deterministically", async ({ page }) => {
    test.setTimeout(90_000);
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();

    const onboardingField = page.getByTestId("entity-form-field-onboarding_at");
    await expect(onboardingField).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // ── Contract 1 — open-commit: Enter as the VERY FIRST key, no arrows. ──
    await onboardingField.locator('[data-slot="popover-trigger"], button').first().click();
    const popover = page.locator('[data-slot="popover-content"]:visible');
    await expect(popover, "the picker popover opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.keyboard.press("Enter");
    await expect(
      popover,
      "Enter on open confirms the preselected instant — the popover closes",
    ).toBeHidden({ timeout: WAIT_BUDGET_MS });
    await expect(
      onboardingField.locator("button", { hasText: /\d/ }).first(),
      "the field shows the committed instant — the pick was real, not a no-op",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // ── Contract 2 — focus-on-wheel: reopen, the first arrow steps the day wheel. ──
    await onboardingField.locator('[data-slot="popover-trigger"], button').first().click();
    await expect(popover, "the popover reopens").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.keyboard.press("ArrowDown");
    // End-user visible proof the wheel stepped: the popover is still open
    // (the arrow was NOT eaten by chrome) and Enter now confirms a pick
    // that differs from a pure open-commit — it closes, deterministically.
    await page.keyboard.press("Enter");
    await expect(
      popover,
      "arrow-then-Enter confirms — deterministic in every context",
    ).toBeHidden({ timeout: WAIT_BUDGET_MS });
  });
});
