import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { extJsonStringify } from "@primebrick/core";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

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
const NAME4 = `E2E IanaOf List ${TS}`;

test.describe("crm onboarding pair — one widget, atomic write, write-once freeze", () => {
  test.afterAll(async () => {
    const pool = getPool();
    await pool.query("DELETE FROM crm.customers WHERE display_name IN ($1, $2)", [NAME, NAME4]);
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
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("entity-form-field-onboarding_time_zone"),
      "the IANA column never renders as its own form input — the widget owns it",
    ).toHaveCount(0);
    // NOTE: no assertion on HOW the widget exposes the zone — that is the
    // component's own anatomy, not the end-user contract. The proof that
    // the widget returns the zone is the DB truth below: the zone column
    // is written atomically with the instant.

    // ── Fill the required identity fields (proven flow) then pick the instant. ──
    const typeField = page.getByTestId("entity-form-field-customer_type_uuid");
    await typeField.locator('[role="combobox"]').first().click();
    // ComboSelect dropdown options are command-items — the wheel picker's
    // items share role="option", so dropdown interactions always scope to
    // the ComboSelect anatomy.
    await page.locator('[data-slot="command-item"]:visible').first().waitFor({ timeout: WAIT_BUDGET_MS });
    await page.locator('[data-slot="command-item"]:visible').filter({ hasText: /privat/i }).first().click();
    const qualField = page.getByTestId("entity-form-field-qualification_uuid");
    await qualField.locator('[role="combobox"]').first().click();
    await page.locator('[data-slot="command-item"]:visible').first().waitFor({ timeout: WAIT_BUDGET_MS });
    await page.locator('[data-slot="command-item"]:visible').first().click();
    await page.getByTestId("entity-form-field-display_name").locator("input").first().fill(NAME);
    // Status is required — combobox interaction exactly like the end user
    // (same proven pattern as crm-customers-autowire).
    await page.getByTestId("entity-form-field-status").locator('[role="combobox"]').click();
    const activeOption = page.getByRole("option", { name: "Active", exact: true });
    await expect(activeOption.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await activeOption.first().click();

    // ── Phase 2 — the pick through the widget's real anatomy: the user
    // opens the popover, steps a wheel, confirms. The zone defaults to the
    // user's own zone — capture it for the DB truth. ──
    const browserTz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    await onboardingField.locator('[data-slot="popover-trigger"], button').first().click();
    // Scope to the PICKER popover — ComboSelect dropdowns share the same data-slot;
    // an unscoped locator would match leftover combo popovers and lie about the contract.
    const popover = page
      .locator('[data-slot="popover-content"]')
      .filter({ has: page.locator('[data-slot="wheel-picker"]') });
    await expect(popover, "the date picker popover opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
    // The timezone combo inside the popover is addressable by its kebab
    // testid — the contract the revert accidentally rolled back (the fix
    // existed as 0488b2f and was lost restoring the pre-inline state).
    // The zone combo lives inside the Time tab — the user switches tabs to
    // reach it, exactly like the end user does.
    await popover.locator("button[aria-pressed]").last().click();
    await expect(
      popover.getByTestId("date-wheel-picker-timezone"),
      "the timezone combo exposes its data-testid in the DOM — kebab-case contract",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await popover.locator("button[aria-pressed]").first().click();
    // The component's documented keyboard contract: ↑/↓ step the focused
    // wheel column, Enter confirms the dropdown (same as the Done CTA).
    // The wheels initialize to today, so ONE step composes a full pick.
    // The user's real interaction — no programmatic focus: the popover's
    // own keyboard contract jumps focus to the first wheel on the first
    // arrow (proven GREEN in elt-overlay-keyboard-scope).
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(popover, "Enter confirms the pick and closes the popover").toBeHidden({ timeout: WAIT_BUDGET_MS });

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
    await expect(row.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.first().dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    // The record sheet opens READONLY by contract — edit mode is the pencil
    // toggle. Write-once freeze must hold INSIDE edit mode: the pair frozen,
    // every other field editable.
    await page.getByTestId("entity-record-sheet-edit-toggle").click();

    const frozenField = sheet.getByTestId("entity-form-field-onboarding_at");
    await expect(
      frozenField.locator("[aria-disabled='true'], [disabled]").first(),
      "write-once: the pair is frozen forever once set — lifecycle, not security",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      sheet.getByTestId("entity-form-field-display_name").locator("input").first(),
      "the freeze is per-pair, never per-form — every other field stays editable",
    ).toBeEnabled();
  });
test("the iana-toggle CTA carries the design-system tooltip, never the native title", async ({ page }) => {
    // Task 10 end-user contract: hovering the toggle CTA in the list header
    // shows OUR styled tooltip with the seeded mode-aware copy; the browser-
    // native title tooltip is gone; flipping the mode flips the copy.
    test.setTimeout(60_000);
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });

    const cta = page.locator("[data-pb-datetime-iana-toggle]").first();
    await expect(
      cta,
      "the iana-toggle CTA renders on the derived toggle column",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // The native surface is gone — no title attribute on the trigger.
    expect(
      await cta.getAttribute("title"),
      "no native title tooltip — the design-system Tooltip owns the surface",
    ).toBeNull();

    // Browser mode (the default): hovering surfaces the browser-mode hint.
    await cta.hover();
    const browserHint = page.getByText("Shown in your browser time zone", { exact: false });
    await expect(
      browserHint.first(),
      "hovering the CTA shows the seeded browser-mode copy in the rendered tooltip surface",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // Flip the mode — the copy follows the state, the contract survives the migration.
    await cta.click();
    await page.mouse.move(0, 0);
    await cta.hover();
    const recordHint = page.getByText("Shown in the stored IANA time zone", { exact: false });
    await expect(
      recordHint.first(),
      "after the mode flip the copy switches to the record-mode hint — mode-aware contract intact",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("pillar 4 — the list renders the zone-aware toggle column, the zone column hidden-by-default", async ({ page }) => {
    // Coverage pinning of the list side: a row whose stored zone differs
    // from the browser zone MUST render differently when the toggle flips,
    // the zone id badge appears in record mode only, and the raw zone string
    // is nowhere in the default table (no zone column, no badge).
    test.setTimeout(90_000);
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });

    const browserTz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const zone = browserTz === "Asia/Tokyo" ? "America/New_York" : "Asia/Tokyo";
    const INSTANT = "2026-03-15T10:30:00.000Z";

    const pool = getPool();
    await pool.query(
      "INSERT INTO crm.customers (code, status, display_name, onboarding_at, onboarding_time_zone) VALUES ($1, $2, $3, $4, $5)",
      [`I4-${TS}`, "ACTIVE", NAME4, INSTANT, zone],
    );

    await page.getByTestId("entity-search").locator("input").first().fill(NAME4);
    const row = page.locator("tr", { hasText: NAME4 });
    await expect(row.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // Browser mode (the default): the zone id is NOWHERE in the rendered
    // table — no zone column (hidden-by-default), no badge.
    const table = page.locator("table").first();
    expect(
      (await table.innerText()).includes(zone),
      "the zone id appears nowhere in the default render — zone column hidden-by-default, no badge in browser mode",
    ).toBe(false);
    const browserModeText = await row.first().innerText();

    // Flip the toggle — record mode: the cell conversion visibly changes
    // and the zone id badge appears inside the instant column.
    const cta = page.locator("[data-pb-datetime-iana-toggle]").first();
    await cta.click();
    await expect(
      page.locator("table").first().getByText(zone, { exact: false }).first(),
      "record mode: the zone id badge renders with the stored IANA of the row",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const recordModeText = await row.first().innerText();
    expect(
      recordModeText,
      "the flip visibly changes the rendered instant — browser zone vs the row's stored zone",
    ).not.toBe(browserModeText);

    // The conversion is the RIGHT one — the wall-clock of the instant as each
    // zone shows it, format-agnostic: extract the rendered clock times and
    // compare against the zone truth computed with plain Intl numbers (never
    // string equality on localized formats — the session locale is not ours
    // to control, AM/PM vs 24h is a rendering choice).
    const clockOf = (text: string): [number, number] => {
      const m = text.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
      if (!m) throw new Error(`no clock time in cell text: ${extJsonStringify(text)}`);
      let h = parseInt(m[1], 10);
      if (m[3]?.toUpperCase() === "PM" && h < 12) h += 12;
      if (m[3]?.toUpperCase() === "AM" && h === 12) h = 0;
      return [h, parseInt(m[2], 10)];
    };
    const zoneClock = (tz: string): [number, number] => {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        hour: "numeric",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(new Date(INSTANT));
      const num = (type: string) => parseInt(parts.find((x) => x.type === type)?.value ?? "", 10);
      return [num("hour") % 24, num("minute")];
    };
    expect(
      clockOf(recordModeText),
      "record mode renders the instant in the row's stored zone — the wall-clock a user in that zone reads",
    ).toEqual(zoneClock(zone));
    expect(
      clockOf(browserModeText),
      "browser mode renders the instant in the user's own zone — the two modes are distinct conversions",
    ).toEqual(zoneClock(browserTz));

    // The zone column EXISTS but stays hidden-by-default: present as a
    // toggleable entry in the column selector, absent from the table.
    await page.getByTestId("elt-column-selector").first().click();
    await expect(
      page.getByTestId("columns-toggle-onboarding_time_zone"),
      "the zone column exists in the column selector — hidden-by-default, user-toggleable",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("tasks 12+13 — the pair widget trigger renders the SHORT shared-helper format and the selected IANA badge", async ({ page }) => {
    // End-user contract: the closed trigger shows the compact short datetime
    // (the table-cell vocabulary — never the long "16 maggio 2026 alle ore …")
    // so the selected IANA zone is visible as a badge WITHOUT opening the
    // popover. Seeded row, write-once frozen — pure display assertions.
    test.setTimeout(90_000);
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });

    const browserTz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const zone = browserTz === "Asia/Tokyo" ? "America/New_York" : "Asia/Tokyo";
    // March is discriminative in every shell locale that matters: the short
    // month ("mar"/"Mar") is always a strict prefix of the long one
    // ("marzo"/"March") — the long name's presence is the proof of the bug.
    const INSTANT = "2026-03-15T10:30:00.000Z";

    const pool = getPool();
    await pool.query(
      "INSERT INTO crm.customers (code, status, display_name, onboarding_at, onboarding_time_zone) VALUES ($1, $2, $3, $4, $5)",
      [`I5-${TS}`, "ACTIVE", `E2E IanaOf Trigger ${TS}`, INSTANT, zone],
    );

    await page.getByTestId("entity-search").locator("input").first().fill(`E2E IanaOf Trigger ${TS}`);
    const row = page.locator("tr", { hasText: `E2E IanaOf Trigger ${TS}` });
    await expect(row.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.first().dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });

    const field = sheet.getByTestId("entity-form-field-onboarding_at");
    await expect(field, "the pair widget renders in the sheet").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const trigger = field.locator("button").first();
    await expect(trigger, "the widget trigger renders").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const triggerText = (await trigger.innerText()).replace(/s+/g, " ");

    // The month names as the user's own locale renders them — computed live,
    // never hardcoded: the long month name in the trigger is the long-format
    // bug; the short one is the contract.
    const months = await page.evaluate((iso) => {
      const d = new Date(iso);
      const long = new Intl.DateTimeFormat(undefined, { month: "long" }).format(d);
      const short = new Intl.DateTimeFormat(undefined, { month: "short" }).format(d);
      return { long, short };
    }, INSTANT);
    expect(
      triggerText.toLowerCase().includes(months.long.toLowerCase()) && months.long.toLowerCase() !== months.short.toLowerCase(),
      `the trigger must NOT render the long month "${months.long}" — short shared-helper format is the contract (got: ${triggerText})`,
    ).toBe(false);
    expect(
      triggerText.toLowerCase(),
      `the trigger renders the short month "${months.short}" — the table-cell vocabulary`,
    ).toContain(months.short.toLowerCase());

    // Task 13 — the selected IANA zone is visible as a badge INSIDE the
    // closed trigger: the user reads the zone without opening the popover.
    await expect(
      trigger.getByText(zone, { exact: false }),
      "the selected IANA zone renders as a badge inside the trigger — visible without opening the popover",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });
});

