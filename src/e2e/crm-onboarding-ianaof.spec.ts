import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";

/**
 * `@IanaOf` — the coordinated datetime-iana pair, the end-user contract
 * (arch-ianaof-write-once-datetime-widget plan):
 *
 *   1. the form renders ONE widget for the onboarding pair — never a
 *      separate timezone input;
 *   2. picking a wall-clock time writes BOTH columns atomically: the UTC
 *      instant into `onboarding_at`, the zone id into `onboarding_time_zone`;
 *   3. write-once: once set, the pair is frozen forever — other fields
 *      stay editable;
 *   4. the list renders the zone-aware toggle column.
 *
 * RED today: the form scatters the pair across a bare datetime input plus
 * a raw text input for the zone — the violation this architecture closes.
 */

const TS = Date.now();
const NAME = `E2E IanaOf ${TS}`;

test.describe("crm onboarding pair — one widget, atomic write, write-once freeze", () => {
  test.afterAll(async () => {
    const pool = getPool();
    await pool.query("DELETE FROM crm.customers WHERE display_name = $1", [NAME]);
  });

  test("one coordinated widget writes both columns, then the pair freezes", async ({ page }) => {
    // The flow is genuinely long: login + create + atomic-write DB polling
    // + reopen + freeze verification — same pattern as other long specs.
    test.setTimeout(90_000);
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();

    // ── Phase 1 — structure: ONE widget for the pair, NO separate zone input. ──
    const onboardingField = page.getByTestId("entity-form-field-onboarding_at");
    await expect(
      onboardingField,
      "the onboarding pair renders as ONE coordinated field in the form",
    ).toBeVisible({ timeout: 5000 });
    await expect(
      page.getByTestId("entity-form-field-onboarding_time_zone"),
      "the IANA column never renders as its own form input — the widget owns it",
    ).toHaveCount(0);
    await expect(
      onboardingField.getByTestId("datetime-iana-zone"),
      "the widget exposes the zone of the picked time — a wall-clock pick is meaningless without it",
    ).toBeVisible();

    // ── Fill the required identity fields (proven flow) then pick the instant. ──
    const typeField = page.getByTestId("entity-form-field-customer_type_uuid");
    await typeField.locator('[role="combobox"]').first().click();
    // The inline wheel picker's items share role="option" — dropdown
    // interactions target command-items only (the ComboSelect anatomy).
    await page.locator('[data-slot="command-item"]:visible').first().waitFor({ timeout: 5000 });
    await page.locator('[data-slot="command-item"]:visible').filter({ hasText: /privat/i }).first().click();
    const qualField = page.getByTestId("entity-form-field-qualification_uuid");
    await qualField.locator('[role="combobox"]').first().click();
    await page.locator('[data-slot="command-item"]:visible').first().waitFor({ timeout: 5000 });
    await page.locator('[data-slot="command-item"]:visible').first().click();
    await page.getByTestId("entity-form-field-display_name").locator("input").first().fill(NAME);
    // Status is required — combobox interaction exactly like the end user
    // (same proven pattern as crm-customers-autowire).
    await page.getByTestId("entity-form-field-status").locator('[role="combobox"]').click();
    const activeOption = page.getByRole("option", { name: "Active", exact: true });
    await expect(activeOption.first()).toBeVisible({ timeout: 5000 });
    await activeOption.first().click();

    // ── Phase 2 — the pick: set a wall-clock time through the widget. ──
    // The zone defaults to the user's own zone — capture it for the DB truth.
    const browserTz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const dayWheel = onboardingField.getByTestId("datetime-wheel-day");
    await expect(dayWheel, "the wheel picker exposes the day wheel").toBeVisible();
    // The wheel's real anatomy is a 3d drum: off-center items are rotated
    // away and never clickable — the keyboard contract is the deterministic
    // interaction (↑/↓ step the column, ←/→ move across columns). A pick
    // commits only once day+month+year are all set, so each wheel steps.
    await dayWheel.focus();
    // The wheels initialize to today, so ONE step already composes a full pick.
    await page.keyboard.press("ArrowDown");

    // Playwright actionability waits for the submit to enable — the evidence
    // that the composed pick committed into the record.
    await page.getByTestId("entity-form-submit").click();

    // ── The atomic write — BOTH columns land in one transaction. ──
    const pool = getPool();
    let rows = { rows: [] as Record<string, unknown>[] };
    for (let i = 0; i < 20 && rows.rows.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 500));
      rows = await pool.query(
        "SELECT onboarding_at, onboarding_time_zone FROM crm.customers WHERE display_name = $1",
        [NAME],
      );
    }
    expect(rows.rows.length, "the customer row exists — the submit completed").toBe(1);
    expect(
      rows.rows[0].onboarding_at,
      "the UTC instant is written — the picked wall-clock time zoned",
    ).not.toBeNull();
    expect(
      rows.rows[0].onboarding_time_zone,
      "the zone id is written atomically WITH the instant — never one without the other",
    ).toBe(browserTz);

    // ── Phase 3 — write-once: reopen the record, the pair is frozen. ──
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    await page.getByTestId("entity-search").locator("input").first().fill(NAME);
    const row = page.locator("tr", { hasText: NAME });
    await expect(row.first()).toBeVisible({ timeout: 5000 });
    await row.first().dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: 5000 });

    const frozenField = sheet.getByTestId("entity-form-field-onboarding_at");
    await expect(
      frozenField.locator("[aria-disabled='true'], [disabled]").first(),
      "write-once: the pair is frozen forever once set — lifecycle, not security",
    ).toBeVisible({ timeout: 5000 });
    await expect(
      sheet.getByTestId("entity-form-field-display_name").locator("input").first(),
      "the freeze is per-pair, never per-form — every other field stays editable",
    ).toBeEnabled();
  });
});
