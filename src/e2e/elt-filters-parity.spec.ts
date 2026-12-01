import { test, expect, type Page } from "@playwright/test";
import { extJsonParse } from "@primebrick/core/ext-json";
import { loginAsTestAdmin } from "./helpers/admin-login";

/**
 * elt-filters-widget-parity — the filters sheet mounts the SAME controls
 * the entity form resolves from the column contract (one dispatcher,
 * `surface:"filter"`). These specs pin the wire shapes the plan commits
 * to, not the implementation:
 *
 *   - `options_source:"census.emits"` renders the governed subject combo
 *     (a [role="combobox"] trigger — the pre-parity TextInput is gone) and
 *     applies as `op="="` (never ILIKE on a governed subject).
 *   - `type:"badge"` renders the multi ComboSelect and serializes a
 *     multi-value criterion as `op="IN"` + repeated `filters[i][value][]`.
 *   - `type:"boolean"` renders the tri-state (Any/Yes/No) and serializes
 *     `op="="`, `value=true|false`.
 *   - `type:"ref"` renders the paged entity combobox — opening it fetches
 *     the target entity's `/list` (server-side search/paging).
 *   - Labels carry `MetaColumn.icon`, and the help icon exists only where
 *     `show_list_tooltip` declares it (ghost-icon regression).
 *
 * Surfaces: /system/job/job_triggers (census subject + badge + json→text),
 * /system/settings/users (booleans + tooltip/no-tooltip label pair),
 * /system/job/job_runs (entity-ref combo).
 */

const TRIGGERS = "/system/job/job_triggers";
const USERS = "/system/settings/users";
const RUNS = "/system/job/job_runs";

/** Live `/list` request URLs for one entity, captured from page traffic. */
function watchList(page: Page, entity: string): string[] {
  const urls: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes(`/entities/${entity}/list`)) urls.push(req.url());
  });
  return urls;
}

async function openFiltersSheet(page: Page) {
  // Some pages carry a second "Filters" affordance (e.g. filter-bar chips)
  // — the toolbar toggle is the first.
  await page.getByRole("button", { name: "Filters", exact: true }).first().click();
  await expect(page.getByTestId("filters-apply")).toBeVisible({ timeout: 5_000 });
}

/** The PrimeField control wired to a label's `for` — the structural id pair. */
async function labeledControl(page: Page, labelText: RegExp) {
  // The sheet content renders once entity meta resolves — under a loaded
  // suite the label can lag the footer apply button by a beat.
  const label = page.locator("label", { hasText: labelText }).first();
  await expect(label).toBeVisible({ timeout: 5_000 });
  const id = await label.getAttribute("for");
  expect(id).toBeTruthy();
  return { label, control: page.locator(`[id="${id}"]`) };
}

test.describe("elt filters widget parity", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsTestAdmin(page);
  });

  test("standard tab — census subject column renders the governed combo", async ({ page }) => {
    await page.goto(TRIGGERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    // event_subject ("Listening Event") — options_source:"census.emits".
    const { label, control } = await labeledControl(page, /listening.?event/i);
    // Governed options_source → the detailed ComboSelect, not a text input.
    await expect(control).toHaveAttribute("role", "combobox");
    // MetaColumn.icon renders before the label text (PrimeField icon prop).
    await expect(label.locator("svg").first()).toBeVisible();

    await control.click();
    // Census emits carry the detailed anatomy — the raw subject is the
    // option's secondary line (dotted NATS shape).
    const popover = page.locator("[data-popover-content], [cmdk-list]").last();
    await expect(popover).toBeVisible({ timeout: 5_000 });
    await expect(popover.getByText(/\w+\.\w+/).first()).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("standard tab — badge multi applies as op=IN with repeated value[]", async ({ page }) => {
    const urls = watchList(page, "job_trigger");
    await page.goto(TRIGGERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    // run_as ("Run As") — badge multi ComboSelect.
    const { control } = await labeledControl(page, /run.?as/i);
    await expect(control).toHaveAttribute("role", "combobox");
    await control.click();
    const popover = page.locator("[data-popover-content], [cmdk-list]").last();
    await expect(popover).toBeVisible({ timeout: 5_000 });
    // run_as badge vocab: system / originator / author — labels resolve to
    // System / User Event / Trigger Owner; pick two.
    await popover.getByText(/^System$/i).first().click();
    await popover.getByText(/^Trigger Owner$/i).first().click();
    await page.keyboard.press("Escape");
    urls.length = 0;
    await page.getByTestId("filters-apply").click();
    await expect
      .poll(() =>
        urls.some((u) => u.includes("filters%5B0%5D%5Bop%5D=IN") || u.includes("filters[0][op]=IN")),
      )
      .toBe(true);
    const inUrl = urls.find(
      (u) => u.includes("filters%5B0%5D%5Bop%5D=IN") || u.includes("filters[0][op]=IN"),
    )!;
    // Array serialization: the IN values ride as repeated value[] params.
    expect(inUrl).toMatch(/filters(%5B|\[)0(%5D|\])(%5B|\[)value(%5D|\])(%5B|\[)(%5D|\])=system/i);
  });

  test("standard tab — boolean column renders tri-state and applies =true", async ({ page }) => {
    const urls = watchList(page, "user_profile");
    await page.goto(USERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    // suspended — the boolean tri-state group.
    const { control } = await labeledControl(page, /\bsuspended\b/i);
    // Tri-state group — the combobox/text input would both be wrong here.
    await expect(control.getByRole("button", { name: "Any" })).toBeVisible();
    await control.getByRole("button", { name: "Yes" }).click();
    urls.length = 0;
    await page.getByTestId("filters-apply").click();
    await expect
      .poll(() =>
        urls.some((u) => /filters(%5B|\[)\d+(%5D|\])(%5B|\[)value(%5D|\])=true/.test(u)),
      )
      .toBe(true);
  });

  test("standard tab — audit actor column renders the governed multi combo", async ({ page }) => {
    const actorUrls: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/entities/user_profile/audit-actors")) actorUrls.push(req.url());
    });
    await page.goto(USERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    // created_by — options_source:"audit.actors": the table's own writers,
    // NOT a user_profile entity-ref (fictitious actors have no profile).
    const { control } = await labeledControl(page, /created.?by/i);
    await expect(control).toHaveAttribute("role", "combobox");
    // Mounting the control fetches the governed vocabulary endpoint.
    await expect.poll(() => actorUrls.length, { timeout: 5_000 }).toBeGreaterThan(0);
  });

  test("datetime columns are advanced-only — ranges live in criteria, not quick-filters", async ({ page }) => {
    await page.goto(TRIGGERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    // last_run/next_run (datetime) — a same-instant equality quick-filter
    // is noise; they must NOT render on the standard tab.
    await expect(page.locator("label", { hasText: /last.?run|next.?run/i })).toHaveCount(0);

    // …but the advanced field combo still offers them.
    await page.getByTestId("filters-mode-advanced").click();
    const fieldLabel = page.locator("label", { hasText: /\bfield\b/i }).first();
    const fieldId = await fieldLabel.getAttribute("for");
    await page.locator(`[id="${fieldId}"]`).click();
    const popover = page.locator("[data-popover-content], [cmdk-list]").last();
    await expect(popover.getByText(/last.?run/i).first()).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Escape");
  });

  test("numeric columns are advanced-only — `>`/`BETWEEN` live in criteria, not quick-filters", async ({ page }) => {
    await page.goto(TRIGGERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    // runs (ref_count) — a bare `=` quick-filter is rarely the question;
    // range ops live in advanced. NO spinbutton on the standard tab.
    await expect(page.locator("label", { hasText: /^runs$/i })).toHaveCount(0);
    await expect(page.locator('[role="spinbutton"]')).toHaveCount(0);

    // …but the advanced field combo still offers it, and the value slot
    // mounts the SAME NumericInput (role="spinbutton") the form does.
    await page.getByTestId("filters-mode-advanced").click();
    const fieldLabel = page.locator("label", { hasText: /\bfield\b/i }).first();
    const fieldId = await fieldLabel.getAttribute("for");
    await page.locator(`[id="${fieldId}"]`).click();
    const popover = page.locator("[data-popover-content], [cmdk-list]").last();
    await expect(popover.getByText(/^runs$/i).first()).toBeVisible({ timeout: 5_000 });
    await popover.getByText(/^runs$/i).first().click();
    await expect(page.locator('[role="spinbutton"]').first()).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Escape");
  });

  test("audit actor combo renders display_name labels — never raw uuids on screen", async ({ page }) => {
    // Capture the governed vocabulary: value = actor (uuid OR fictitious
    // writer), label = user_profiles.display_name when the uuid resolves,
    // else the raw actor. The combo MUST render `label`.
    const respPromise = page.waitForResponse(
      (r) => r.url().includes("/entities/job_trigger/audit-actors") && r.status() === 200,
      { timeout: 5_000 },
    );
    await page.goto(TRIGGERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);
    const items = (await (await respPromise).text().then((t) => extJsonParse<Record<string, unknown>>(t))).items as { value: string; label: string }[];
    expect(items.length).toBeGreaterThan(0);

    const { control } = await labeledControl(page, /created.?by/i);
    await control.click();
    const popover = page.locator("[data-popover-content], [cmdk-list]").last();
    await expect(popover).toBeVisible({ timeout: 5_000 });

    for (const item of items.slice(0, 5)) {
      await expect(popover.getByText(item.label, { exact: true }).first()).toBeVisible();
    }
    // A uuid actor with a resolved profile shows display_name — the raw
    // uuid string must NOT appear as an option.
    const resolved = items.find(
      (i) => /^[0-9a-f-]{36}$/i.test(i.value) && i.label !== i.value,
    );
    if (resolved) {
      await expect(popover.getByText(resolved.label, { exact: true }).first()).toBeVisible();
      await expect(popover.getByText(resolved.value, { exact: true })).toHaveCount(0);
    }
    await page.keyboard.press("Escape");
  });

  test("standard tab — help icon exists only where the meta declares it", async ({ page }) => {
    await page.goto(USERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    // suspended: no tooltip metadata → NO help control
    // (ghost-icon regression).
    const bare = await labeledControl(page, /\bsuspended\b/i);
    await expect(bare.label.getByLabel("Help")).toHaveCount(0);
    // idp_is_admin ("Admin"): tooltip + show_list_tooltip → help renders.
    const hinted = await labeledControl(page, /\badmin\b/i);
    await expect(hinted.label.getByLabel("Help")).toHaveCount(1);
  });

  test("standard tab — entity ref column opens a paged combo fed by /list", async ({ page }) => {
    const urls = watchList(page, "job_schedule");
    await page.goto(RUNS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    // job_run.schedule (ref → job_schedule) — labeled "Scheduler"; the
    // sibling `schedule_uuid` is a derived uuid (filterable:false), so the
    // label is unique on this surface.
    const { control } = await labeledControl(page, /scheduler/i);
    await expect(control).toHaveAttribute("role", "combobox");
    // The delegate fetches the referenced entity's first page when the
    // control mounts — a static/closed option list would never hit the wire.
    await expect
      .poll(() => urls.some((u) => u.includes("job_schedule") && u.includes("page_size=")))
      .toBe(true);
    await control.click();
    const popover = page.locator("[data-popover-content], [cmdk-list]").last();
    await expect(popover).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Escape");
  });

  test("advanced tab — options_source criterion applies as op= (not ILIKE)", async ({ page }) => {
    const urls = watchList(page, "job_trigger");
    await page.goto(TRIGGERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    await page.getByTestId("filters-mode-advanced").click();

    // Field picker → event_subject ("Listening Event").
    const fieldLabel = page.locator("label", { hasText: /\bfield\b/i }).first();
    const fieldId = await fieldLabel.getAttribute("for");
    await page.locator(`[id="${fieldId}"]`).click();
    const popover = page.locator("[data-popover-content], [cmdk-list]").last();
    await popover.getByText(/listening.?event/i).first().click();

    // Governed-vocabulary field — the operator set collapses to equality:
    // a combobox value picker can never fill contains/startsWith/endsWith
    // (user-reported: "starts with" on a timezone picker is nonsense).
    // Count 4 = =/!= plus the null-tests IS NULL/IS NOT NULL offered on
    // every nullable column since the null-test vertical (2026-12-01).
    const opLabel = page.locator("label", { hasText: /\boperator\b/i }).first();
    const opId = await opLabel.getAttribute("for");
    await page.locator(`[id="${opId}"]`).click();
    const opPopover = page.locator("[data-popover-content], [cmdk-list]").last();
    await expect(opPopover).toBeVisible({ timeout: 5_000 });
    const opRows = opPopover.locator("[cmdk-item], [role='option']");
    await expect(opRows).toHaveCount(4, { timeout: 5_000 });
    await page.keyboard.press("Escape");

    // Value → first census emit offered (multi combo on the filter surface).
    const valueLabel = page.locator("label", { hasText: /\bvalue\b/i }).first();
    const valueId = await valueLabel.getAttribute("for");
    await page.locator(`[id="${valueId}"]`).click();
    const valuePopover = page.locator("[data-popover-content], [cmdk-list]").last();
    await valuePopover.getByText(/\w+\.\w+/).first().click();
    await page.keyboard.press("Escape");
    await page.getByTestId("filters-add-criterion").click();

    urls.length = 0;
    await page.getByTestId("filters-apply").click();
    // options_source equality — ILIKE on governed subjects silently
    // over-matched (`a.b` hit `a.b.v2`); the serializer must emit "="
    // for a single value / IN for several, never ILIKE.
    await expect
      .poll(() =>
        urls.some(
          (u) =>
            /filters(%5B|\[)\d+(%5D|\])(%5B|\[)op(%5D|\])=(=|IN)/.test(u) &&
            !u.includes("ILIKE"),
        ),
      )
      .toBe(true);
  });

  test("advanced tab — field picker options carry the type icon (metaColumnIcon wiring)", async ({ page }) => {
    await page.goto(TRIGGERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);
    await page.getByTestId("filters-mode-advanced").click();

    const fieldLabel = page.locator("label", { hasText: /field/i }).first();
    const fieldId = await fieldLabel.getAttribute("for");
    await page.locator(`[id="${fieldId}"]`).click();
    const popover = page.locator("[data-popover-content], [cmdk-list]").last();
    await expect(popover).toBeVisible({ timeout: 5_000 });

    // EVERY option row carries a leading svg glyph — the declared metadata
    // icon or the type-derived fallback; a bare text row is the regression
    // this wiring closes (user-reported: no icons in the field dropdown).
    const rows = popover.locator("[cmdk-item], [role='option']");
    await expect(rows.first()).toBeVisible({ timeout: 5_000 });
    const count = await rows.count();
    expect(count).toBeGreaterThan(3);
    for (let i = 0; i < count; i++) {
      await expect(rows.nth(i).locator("svg").first(), `option #${i} carries an icon`).toBeVisible();
    }
    await page.keyboard.press("Escape");
  });

  test("advanced tab — i18n_key value combobox opens instantly (render-window regression lock)", async ({ page }) => {
    // The EXACT user-reported scenario (2026-11-26): sequences → advanced →
    // Description translation → Value. Pre-cap the popover shell took 1.8s
    // to appear (thousands of `.entities.` rows mounted synchronously —
    // zero network involved); the render window makes open instant.
    await page.goto("/crm/settings/sequences", { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);
    await page.getByTestId("filters-mode-advanced").click();

    const fieldLabel = page.locator("label", { hasText: /\bfield\b/i }).first();
    const fieldId = await fieldLabel.getAttribute("for");
    await page.locator(`[id="${fieldId}"]`).click();
    const fieldPopover = page.locator("[data-popover-content], [cmdk-list]").last();
    await fieldPopover.getByText(/description.?translation/i).first().click();

    const valueLabel = page.locator("label", { hasText: /\bvalue\b/i }).first();
    const valueId = await valueLabel.getAttribute("for");
    await page.locator(`[id="${valueId}"]`).click();
    // 1s is generous for CI noise yet decisive: the pre-cap mount cost was
    // cpu-bound and consistent (1.8s even on a fast machine).
    const popover = page.locator("[data-popover-content]").last();
    await expect(popover, "popover shell must appear immediately — the render window caps the mount cost").toBeVisible({ timeout: 1_000 });
    await page.keyboard.press("Escape");
  });

  test("standard tab — large vocabularies render through the capped window with truncation hint", async ({ page }) => {
    // The IANA timezone vocabulary (~400 entries) is the deterministic
    // large-vocabulary surface: the cap must hold, the hint must tell the
    // user the list did not end, and scrolling must disclose more rows.
    await page.goto("/crm/settings/sequences", { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
    await openFiltersSheet(page);

    const { control } = await labeledControl(page, /time.?zone|fuso/i);
    await expect(control).toHaveAttribute("role", "combobox");
    await control.click();
    const popover = page.locator("[data-popover-content], [cmdk-list]").last();
    await expect(popover).toBeVisible({ timeout: 5_000 });

    const rows = popover.locator("[cmdk-item], [role='option']");
    await expect(rows.first()).toBeVisible({ timeout: 5_000 });
    const initialCount = await rows.count();
    // The cap (50) bounds the initial mount — hundreds of rows here would
    // be the synchronous-mount regression back.
    expect(initialCount, "initial render window is capped").toBeLessThanOrEqual(51);
    expect(initialCount).toBeGreaterThan(10);

    // The truncation hint carries the hidden count — the list did NOT end.
    const hint = popover.locator(".cb-truncation-hint");
    await expect(hint).toBeVisible();
    await expect(hint).toContainText(/\d+/);

    // Scrolling to the bottom discloses the next chunk progressively.
    const list = popover.locator('[data-slot="command-list"]').first();
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(async () => rows.count(), { timeout: 3_000 }).toBeGreaterThan(initialCount);
    await page.keyboard.press("Escape");
  });
});
