import { test, expect } from "@playwright/test";
import { loginAsCollabAdmin, loginAsTestAdmin } from "./helpers/admin-login";

import { extJsonParse } from '@primebrick/core/ext-json';
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
/**
 * ref-cell-sheet — the DECIDED `type:"ref"` "link" anatomy (POC: audit
 * `*_by` actor columns → `user_profile`, inherited by every entity via
 * `@Ref` on the Auditable/Deletable mixins).
 *
 * Contract under test (product, not implementation):
 *   - the cell is medium-weight TEXT (underline on hover only) — NOT a badge
 *   - TEXT click opens the `entity.record` sheet — the record rendered
 *     through the SHARED form builder (EntityFormField + dispatcher):
 *     every control is the canonical form widget, readonly/disabled —
 *     `type:"color"` proves it via the ColorSelector, not a text input
 *   - a trailing ExternalLink CTA is revealed on row/card hover — computed
 *     opacity asserted, not just DOM presence — and opens the target's
 *     census-resolved `/list` pre-filtered in a NEW TAB
 *   - unresolved actors display the raw stored value (uuid / "system") and
 *     the sheet shows the honest not-found state
 *   - null refs have NO affordances
 *   - table and card views share the renderer
 *   - sheet chrome: uid is a BADGE on top, `column.audited` fields sit in
 *     a bottom audit section (divider + TableCell value formatting — no
 *     form widgets by construction), `version` is a footer badge that
 *     opens `entity.versionHistory` STACKED (record slides left, history
 *     right; closing history slides the record back)
 *   - every test fails on any pageerror or 5xx entity API response
 *
 * Surface: /crm/customers — real entity list. Row/actor resolution is
 * chosen empirically from the intercepted list response (DOM text alone
 * can't tell resolved names from raw fallbacks).
 */
const CUSTOMERS = "/crm/customers";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ListRow = {
  created_by: string | null;
  created_by_name: string | null;
  deleted_by: string | null;
  [k: string]: unknown;
};

let listRows: ListRow[] = [];
let guardErrors: string[] = [];

test.describe("ref cell — link anatomy + entity.record sheet", () => {
  test.beforeEach(async ({ page }) => {
    listRows = [];
    guardErrors = [];
    // Guard rails: render crashes and server errors must fail the test —
    // collected here, asserted in afterEach (throwing inside event
    // handlers does not reliably fail a Playwright test).
    page.on("pageerror", (e) => {
      guardErrors.push(`pageerror: ${e.message}`);
    });
    page.on("response", (res) => {
      const url = res.url();
      if (/\/entities\/customer\/list/.test(url)) {
        void res
          .text()

          .then((t) => extJsonParse<{ rows?: ListRow[] }>(t))
          .then((j) => {
            if (Array.isArray(j?.rows)) listRows = j.rows as ListRow[];
          })
          .catch(() => {});
      }
      if (/\/api\/v1\/entities\//.test(url) && res.status() >= 500) {
        guardErrors.push(`entity API ${res.status()} on ${url.slice(-80)}`);
      }
    });

    await loginAsTestAdmin(page);
    await page.goto(CUSTOMERS, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect.poll(() => listRows.length, { timeout: WAIT_BUDGET_MS }).toBeGreaterThan(0);

    // Enable all three audit actor columns via the column picker.
    await page.getByRole("button", { name: "Columns" }).first().click();
    for (const key of ["created_by", "updated_by", "deleted_by"]) {
      const toggle = page.getByTestId(`columns-toggle-${key}`);
      await expect(toggle).toBeVisible({ timeout: WAIT_BUDGET_MS });
      await toggle.click();
    }
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("ref-cell-created_by-text").first()).toBeVisible({
      timeout: WAIT_BUDGET_MS,
    });
  });

  test.afterEach(() => {
    expect(guardErrors, "pageerror / entity-API 5xx during the test").toEqual([]);
  });

  /** Index of the first row whose actor resolved to a display name
   *  (`*_name` ≠ raw value → the join matched a live user_profile). */
  const resolvedIndex = () =>
    listRows.findIndex(
      (r) =>
        r.created_by != null &&
        r.created_by_name != null &&
        r.created_by_name !== r.created_by,
    );

  /** Index of the first row whose actor is unresolved (raw value served
   *  back — destroyed uuid or non-uuid actors like "system"). */
  const unresolvedIndex = () =>
    listRows.findIndex(
      (r) =>
        r.created_by != null &&
        (r.created_by_name === r.created_by || r.created_by_name == null),
    );

  test("ref cell is text anatomy — font-medium, not a badge", async ({ page }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    // Row-scoped: unresolved actors carry no ref-cell testid, so a bare
    // .first()/.nth() would drift off the intended row.
    const cell = page
      .locator("table tbody tr")
      .nth(i)
      .getByTestId("ref-cell-created_by-text");
    await expect(cell).toHaveClass(/font-medium/);
    await expect(cell.locator("..")).not.toHaveClass(/badge/);
  });

  test("external-link affordance is hidden at rest, revealed on row hover", async ({
    page,
  }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    const row = page.locator("table tbody tr").nth(i);
    const ext = row.getByTestId("ref-cell-created_by-ext");
    // Hidden at rest — computed style, not DOM presence.
    await expect(ext).toHaveCSS("opacity", "0");
    await row.hover();
    await expect(ext).toHaveCSS("opacity", "1", { timeout: 3000 });
  });

  test("text click opens the entity.record sheet with the live record — display-only widgets", async ({
    page,
  }) => {
    // Order-independent: the first ref-cell testid IS a resolved actor by
    // construction (unresolved rows render plain text), and its text IS
    // the join-resolved display name — no listRows/DOM index alignment.
    const cell = page.getByTestId("ref-cell-created_by-text").first();
    await expect(cell).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const name = (await cell.textContent())!.trim();
    await cell.click();

    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    // display_name renders as a readonly input — its value lives on the
    // `value` attribute, never in innerText.
    await expect(sheet.locator("input#record-sheet-field-display_name")).toHaveValue(name, {
      timeout: WAIT_BUDGET_MS,
    });
    await expect(sheet.getByTestId("entity-record-sheet-missing-hero")).toHaveCount(0);
    // FORM-READONLY contract: the record renders as the entity's form
    // widgets — every control present but readonly/disabled (the pencil
    // toggle will later flip them to edit).
    const editable = sheet.locator(
      "input:not([readonly]):not([disabled]), textarea:not([readonly]):not([disabled]), select:not([disabled])",
    );
    await expect(editable).toHaveCount(0);
    await expect(sheet.locator("input, textarea").first()).toBeVisible();
  });

  test("sheet chrome — uid badge top, audit section bottom, labels resolved (no raw keys)", async ({
    page,
  }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    await page.locator("table tbody tr").nth(i).getByTestId("ref-cell-created_by-text").click();

    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(sheet).not.toContainText("Record not found", { timeout: WAIT_BUDGET_MS });

    // uid → badge at the very top of the record surface (mono text, the
    // uuid itself), never a form field. Anatomy: secondary pill +
    // file-key icon + the mono uuid + an inner copy CTA.
    const badge = page.getByTestId("entity-record-sheet-uid-badge");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute("title", UUID_RE);
    await expect(badge.locator("svg").first()).toBeVisible();
    await expect(page.getByTestId("entity-record-sheet-uid-copy")).toBeVisible();
    await expect(sheet.locator("input#record-sheet-field-uuid")).toHaveCount(0);

    // No raw i18n keys anywhere — every label resolved through the dict.
    await expect(sheet).not.toContainText(/system\.entities\./);
    await expect(sheet).not.toContainText(/\.fields\./);
    // `onboarding_completed` renders with a translated label;
    // `auth_method_enforcer_dismissed` is `hidden:true` — suppressed from
    // the served meta entirely, so the sheet must NOT render it.
    await expect(sheet).toContainText("Onboarding Completed");
    await expect(sheet).not.toContainText("Auth Method Enforcer Dismissed");

    // Audit section: last block, labels translated, values rendered as
    // TableCell formatting — ZERO form controls by construction
    // (EntityFormField throws on audited columns). It lives inside a
    // single-item Accordion collapsed by default — expand first.
    await sheet.getByRole("button", { name: "Audit" }).click();
    const audit = sheet.getByTestId("entity-record-sheet-audit-section");
    await expect(audit).toBeVisible();
    await expect(audit).toContainText("Created");
    await expect(
      audit.locator("input, textarea, select, [role='switch'], [role='combobox']"),
    ).toHaveCount(0);
    // It is the LAST section — nothing meaningful follows it.
    await expect(audit.locator("xpath=following-sibling::*[not(self::script)]")).toHaveCount(0);
  });

  test("version badge opens entity.versionHistory stacked — record slides left, close restores it", async ({
    page,
  }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    await page.locator("table tbody tr").nth(i).getByTestId("ref-cell-created_by-text").click();

    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(sheet).not.toContainText("Record not found", { timeout: WAIT_BUDGET_MS });

    const badge = page.getByTestId("entity-record-sheet-version-badge");
    await expect(badge).toBeVisible();
    await badge.click();

    // Two panes: the record sheet slides left, version history takes the
    // right slot.
    const secondary = page.getByTestId("sheet-secondary-pane");
    const primary = page.getByTestId("sheet-primary-pane");
    await expect(secondary).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(primary).toBeVisible();
    await expect(secondary.getByTestId("entity-record-sheet")).toBeVisible();
    await expect(primary.getByTestId("entity-record-sheet")).toHaveCount(0);

    // Closing the right pane restores the record sheet to a single pane —
    // the stack pops, nothing is lost. Escape is the canonical close path
    // (Sheet.Close → dialog onOpenChange(false) → pop).
    await page.keyboard.press("Escape");
    await expect(secondary).toHaveCount(0, { timeout: WAIT_BUDGET_MS });
    await expect(page.getByTestId("entity-record-sheet")).toBeVisible();
  });

  test("version history title is prose — translated action + actor drill opens the user record", async ({
    page,
  }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");

    // Intercept the audit feed — assertions target real wire entries
    // (action + changed_by), never assumed fixture data.
    const auditRows: {
      uuid: string;
      action: string;
      changed_by: string | null;
      changed_by_name: string | null;
    }[] = [];
    page.on("response", (res) => {
      if (/\/entities\/user_profile\/[^/]+\/audit/.test(res.url())) {
        void res
          .text()

          .then((t) => extJsonParse<{ data?: Array<{ uuid: string; action: string; changed_by: string | null; changed_by_name: string | null }> }>(t))
          .then((j) => {
            if (Array.isArray(j?.data)) auditRows.push(...j.data);
          })
          .catch(() => {});
      }
    });

    await page.locator("table tbody tr").nth(i).getByTestId("ref-cell-created_by-text").click();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.getByTestId("entity-record-sheet-version-badge").click();

    const primary = page.getByTestId("sheet-primary-pane");
    const firstTitle = primary.locator("h3").first();
    await expect(firstTitle).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect.poll(() => auditRows.length, { timeout: WAIT_BUDGET_MS }).toBeGreaterThan(0);

    // The title is prose "{action} by {actor}" — EVERY timeline title
    // must match the translated-participle shape; a raw enum action
    // (INSERT/UPDATE/…) or "(uuid)" tail means the lookup regressed.
    const titles = (await primary.locator("h3").allTextContents()).map((t) =>
      t.trim().replace(/\s+/g, " "),
    );
    expect(titles.length).toBeGreaterThan(0);
    for (const t of titles) {
      expect(t).toMatch(/^(Created|Updated|Deleted|Permanently deleted|Restored|Cloned)( by .+)?$/);
    }
    // Only the action carries the semaphoric color — the connector and
    // the actor drill stay neutral (font-normal text-foreground).
    const actorBtn = firstTitle.locator("button[data-testid^='version-history-actor-']");
    await expect(actorBtn).toHaveClass(/font-normal/);

    // Actor drill — a uuid actor opens the canonical entity.record sheet
    // on user_profile (stacked right pane). The uid badge always carries
    // the target uuid — on a live record AND on the notFound hero for
    // ghost actors (join miss → raw uuid, the honest error state).
    const uuidRow = auditRows.find((r) => r.changed_by && UUID_RE.test(r.changed_by));
    test.skip(!uuidRow, "no audit row with a uuid actor on this page");
    const drill = primary.getByTestId(`version-history-actor-${uuidRow!.uuid}`);
    await drill.click();
    // Stack contract: the original record stays pinned on the left pane;
    // the actor's record sheet takes the right slot.
    const recordSheet = primary.getByTestId("entity-record-sheet");
    await expect(recordSheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(recordSheet.getByTestId("entity-record-sheet-uid-badge")).toHaveAttribute(
      "title",
      uuidRow!.changed_by!,
    );
  });

  test("sheet uses the shared form builder — avatar_color renders the ColorSelector, not a text input", async ({
    page,
  }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    await page.locator("table tbody tr").nth(i).getByTestId("ref-cell-created_by-text").click();

    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(sheet).not.toContainText("Record not found", { timeout: WAIT_BUDGET_MS });

    // user_profile.avatar_color is type:"color" — the canonical widget
    // is ColorSelector (popover trigger with a color swatch), and the
    // field id comes from our controlProps wiring. A plain text input
    // here would mean the sheet fell back to generic rendering.
    const trigger = sheet.locator("button#record-sheet-field-avatar_color");
    await expect(trigger).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(trigger).toBeDisabled();
    await expect(trigger.locator("div.rounded-full")).toBeVisible();
    // The trigger's swatch paints the record's hex (or the fallback) —
    // inline background-color is the marker of the real color widget.
    await expect(trigger.locator("div.rounded-full")).toHaveAttribute(
      "style",
      /background-color/,
    );
    // And crucially: no text input stole the avatar_color field.
    await expect(sheet.locator("input#record-sheet-field-avatar_color")).toHaveCount(0);
  });

  test("unresolved actor — raw value text, NO drill affordance", async ({ page }) => {
    const i = unresolvedIndex();
    test.skip(i < 0, "no row with an unresolved actor on this page");
    // Match-driven lazy ref: the join found no user_profile/service row,
    // so ref_entity comes back NULL — the cell renders the raw actor as
    // plain text with NO ref-cell affordance and nothing to click.
    const row = page.locator("table tbody tr").nth(i);
    await expect(row.getByTestId("ref-cell-created_by-text")).toHaveCount(0);
    await expect(row.getByTestId("ref-cell-created_by-ext")).toHaveCount(0);
    await expect(row).toContainText(String(listRows[i].created_by));
    // The cell is inert — no record sheet can open for a non-target.
    await expect(page.getByTestId("entity-record-sheet")).toHaveCount(0);
  });

  test("external-link CTA opens the filtered target list in a new tab — sheet stays closed", async ({
    page,
  }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    const row = page.locator("table tbody tr").nth(i);
    await row.hover();
    const ext = row.getByTestId("ref-cell-created_by-ext");
    await expect(ext).toHaveCSS("opacity", "1", { timeout: 3000 });

    const [newTab] = await Promise.all([page.context().waitForEvent("page"), ext.click()]);
    await newTab.waitForLoadState("domcontentloaded");
    // Census-resolved list route carrying the canonical uuid filter term.
    const url = newTab.url();
    expect(url).toContain("filters%5B0%5D%5Bfield%5D=uuid");
    expect(url).toContain("filters%5B0%5D%5Bvalue%5D=");
    expect(url).not.toContain("/crm/customers");
    await expect(page.getByTestId("entity-record-sheet")).toHaveCount(0);
    await newTab.close();
  });

  test("sheet header CTA opens the filtered target list in a new tab", async ({ page }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    await page.locator("table tbody tr").nth(i).getByTestId("ref-cell-created_by-text").click();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const cta = page.getByTestId("entity-record-sheet-list-cta");
    await expect(cta).toBeVisible();

    const [newTab] = await Promise.all([page.context().waitForEvent("page"), cta.click()]);
    await newTab.waitForLoadState("domcontentloaded");
    expect(newTab.url()).toContain("filters%5B0%5D%5Bfield%5D=uuid");
    await newTab.close();
  });

  test("pencil CTA is meta.actions-gated — toggles the same widgets into edit mode", async ({
    page,
  }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    await page.locator("table tbody tr").nth(i).getByTestId("ref-cell-created_by-text").click();

    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(sheet).not.toContainText("Record not found", { timeout: WAIT_BUDGET_MS });

    // The pencil exists iff meta.actions allows update.single — the e2e
    // admin holds all permissions, so it MUST be here.
    const pencil = page.getByTestId("entity-record-sheet-edit-toggle");
    await expect(pencil).toBeVisible();
    await expect(pencil).toHaveAttribute("aria-pressed", "false");

    // Readonly baseline: text controls carry the readonly attribute.
    const avatarField = sheet.locator("#record-sheet-field-display_name");
    await expect(avatarField).toBeVisible();
    await expect(avatarField).not.toBeEditable();

    await pencil.click();
    await expect(pencil).toHaveAttribute("aria-pressed", "true");
    // SAME widgets, now editable — nothing swapped, nothing duplicated.
    await expect(avatarField).toBeEditable();
    const save = page.getByTestId("entity-record-sheet-save");
    const cancel = page.getByTestId("entity-record-sheet-cancel");
    await expect(save).toBeVisible();
    await expect(cancel).toBeVisible();

    // Cancel discards the draft and returns to readonly.
    const original = await avatarField.inputValue();
    await avatarField.fill("E2E-DIRTY");
    await cancel.click();
    await expect(avatarField).not.toBeEditable();
    await expect(avatarField).toHaveValue(original);
    await expect(save).toHaveCount(0);
  });

  test("pencil save dispatches PUT to the declared endpoint with entity+version envelope", async ({
    page,
  }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    await page.locator("table tbody tr").nth(i).getByTestId("ref-cell-created_by-text").click();

    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(sheet).not.toContainText("Record not found", { timeout: WAIT_BUDGET_MS });

    const putBodies: { url: string; body: { entity?: Record<string, unknown> } }[] = [];
    const putStatuses: number[] = [];
    page.on("request", (req) => {
      if (req.method() === "PUT") {
        try {
          putBodies.push({ url: req.url(), body: req.postDataJSON() });
        } catch {
          putBodies.push({ url: req.url(), body: {} });
        }
      }
    });
    page.on("response", (res) => {
      if (res.request().method() === "PUT") putStatuses.push(res.status());
    });

    const pencil = page.getByTestId("entity-record-sheet-edit-toggle");
    await expect(pencil).toBeVisible();
    await pencil.click();

    const field = sheet.locator("#record-sheet-field-display_name");
    const original = await field.inputValue();
    // Unique marker — a previous interrupted run can leave the record at
    // the literal marker, making the next fill a silent zero-dirty no-op
    // (the PUT then carries only {version}).
    const marker = `E2E-${Date.now().toString(36)}`;
    try {
      await field.fill(marker);
      await page.getByTestId("entity-record-sheet-save").click();

      // Canonical write contract: PUT to the update.single endpoint carrying
      // { entity: { ...surface fields, version } } — uid/audit never cross.
      await expect.poll(() => putBodies.length, { timeout: WAIT_BUDGET_MS }).toBe(1);
      const sent = putBodies[0];
      expect(sent.url).toContain("/api/v1/");
      expect(sent.body.entity).toBeTruthy();
      expect(sent.body.entity!.display_name).toBe(marker);
      expect(sent.body.entity!.version).not.toBeUndefined();
      expect(sent.body.entity!.uuid).toBeUndefined();
      expect(sent.body.entity!.created_by).toBeUndefined();

      // After save the sheet re-GETs and returns to readonly.
      await expect(field).not.toBeEditable({ timeout: WAIT_BUDGET_MS });
      await expect(page.getByTestId("entity-record-sheet-save")).toHaveCount(0);
    } finally {
      // Restore the original value — leave dev data as found. Only when
      // the marker PUT actually persisted (2xx): a failed save leaves
      // the row untouched, and toggling edit while already editing would
      // EXIT edit mode instead of entering it.
      if (putStatuses[0] !== undefined && putStatuses[0] < 300) {
        await pencil.click().catch(() => {});
        if (await field.isEditable().catch(() => false)) {
          await field.fill(original).catch(() => {});
          await page.getByTestId("entity-record-sheet-save").click().catch(() => {});
          await expect
            .poll(() => putBodies.length, { timeout: WAIT_BUDGET_MS })
            .toBe(2)
            .catch(() => {});
          await expect(field).not.toBeEditable({ timeout: WAIT_BUDGET_MS }).catch(() => {});
        }
      }
    }
  });

  test("sheet header icon is the authored entity icon (users), not a placeholder", async ({
    page,
  }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    await page.locator("table tbody tr").nth(i).getByTestId("ref-cell-created_by-text").click();

    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(sheet).not.toContainText("Record not found", { timeout: WAIT_BUDGET_MS });

    // user_profile's list route leaf declares icon "users" — the record
    // sheet shows ONE row, so the canonical singular variant "user" must
    // render (never the generic fallback, never the plural list glyph).
    const host = page.getByRole("dialog");
    await expect(host.locator("[data-icon-name='user']")).toBeVisible();
    await expect(host.locator("[data-icon-name='id-card']")).toHaveCount(0);
  });

  test("null ref (deleted_by) renders no affordances", async ({ page }) => {
    // deleted_records=EXCLUDED default → every deleted_by is null → the
    // ref-cell affordance must not exist for that column at all.
    await expect(page.getByTestId("ref-cell-deleted_by-text")).toHaveCount(0);
    await expect(page.getByTestId("ref-cell-deleted_by-ext")).toHaveCount(0);
  });

  test("card view shares the same ref anatomy + hover reveal", async ({ page }) => {
    const i = resolvedIndex();
    test.skip(i < 0, "no row with a resolved actor on this page");
    await page.getByRole("button", { name: "Cards (grid)" }).click();
    // Cards mirror row order — pick the resolved row's card so the
    // ref-cell testid exists (unresolved actors render plain text).
    const card = page.locator(".group.rounded-md.border").nth(i);
    await expect(card).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const cell = card.getByTestId("ref-cell-created_by-text").first();
    await expect(cell).toBeVisible();
    await expect(cell).toHaveClass(/font-medium/);
    const ext = card.getByTestId("ref-cell-created_by-ext").first();
    await card.hover();
    await expect(ext).toHaveCSS("opacity", "1", { timeout: 3000 });
  });

  test("lifecycle status badge — a suspended actor's record sheet carries the suspended status chip", async ({
    page,
    browser,
  }) => {
    // e2e_collab_admin — the second admin actor global-setup mints —
    // creates a customer in its own session: that row's `created_by` is
    // the ref target pointing AT the user we suspend (audited refs on
    // user_profile rows all point to the actor, never at the row's own
    // user — a list row can never open its own record).
    const marker = `e2e-susp-${Date.now()}`;
    const userCtx = await browser.newContext();
    const userPage = await userCtx.newPage();
    let suspendedUuid: string | undefined;
    let customerUuid: string | undefined;
    try {
      await loginAsCollabAdmin(userPage);
      const res = await userPage.request.post("/svc/crm/api/v1/entities/customer", {
        data: {
          entity: {
            code: `S${Date.now().toString(36).toUpperCase()}`,
            status: "ACTIVE",
            display_name: marker,
          },
        },
      });
      expect(res.ok()).toBeTruthy();
      const body = await res.text().then((t) => extJsonParse<{ created_by?: unknown; uuid?: string; row?: { created_by?: unknown; uuid?: string }; entity?: { created_by?: unknown; uuid?: string } }>(t));
      suspendedUuid = (body?.created_by ?? body?.row?.created_by ?? body?.entity?.created_by) as
        | string
        | undefined;
      customerUuid = (body?.uuid ?? body?.row?.uuid ?? body?.entity?.uuid) as string | undefined;
    } finally {
      await userCtx.close();
    }
    expect(suspendedUuid).toMatch(UUID_RE);

    // Suspend the actor via the admin session — suspend/reactivate are
    // guarded by ?version= like every lifecycle transition.
    const profileOf = async () => {
      const res = await page.request.get(
        `/api/v1/entities/user_profile/list?filters[0][field]=uuid&filters[0][op]=%3D&filters[0][value]=${suspendedUuid}`,
      );
      const j = await res.text().then((t) => extJsonParse<{ rows?: Array<{ uuid: string; version: number }> }>(t));
      return j?.rows?.[0] as { uuid: string; version: number } | undefined;
    };
    const before = await profileOf();
    expect(before?.version).toBeTruthy();
    const suspendRes = await page.request.post(
      `/api/v1/auth/users/${suspendedUuid}/suspend?version=${before?.version}`,
    );
    if (!suspendRes.ok()) {
      throw new Error(`suspend failed ${suspendRes.status()}: ${await suspendRes.text()}`);
    }

    try {
      // Suspended actors still resolve the join (suspended ≠ deleted) —
      // the marker row's ref opens the record sheet carrying the badge.
      await page.getByTestId("entity-search").locator("input").fill(marker);
      await expect
        .poll(() => listRows.some((r) => r.display_name === marker), { timeout: WAIT_BUDGET_MS })
        .toBe(true);
      await page.getByTestId("ref-cell-created_by-text").first().click();
      const badge = page.getByTestId("entity-record-sheet-status-badge");
      await expect(badge).toBeVisible({ timeout: WAIT_BUDGET_MS });
      await expect(badge).toContainText(/suspend/i);
    } finally {
      // Cleanup: reactivate the actor and soft-delete the marker customer.
      const after = await profileOf();
      if (after) {
        await page.request.post(
          `/api/v1/auth/users/${suspendedUuid}/reactivate?version=${after.version}`,
        );
      }
      if (customerUuid) {
        const custRes = await page.request.get(
          `/svc/crm/api/v1/entities/customer/list?filters[0][field]=uuid&filters[0][op]=%3D&filters[0][value]=${customerUuid}`,
        );
        const cust = (await custRes.text().then((t) => extJsonParse<{ rows?: Array<{ version: number }> }>(t)))?.rows?.[0] as { version: number } | undefined;
        if (cust) {
          await page.request.delete(
            `/svc/crm/api/v1/entities/customer/${customerUuid}?version=${cust.version}`,
          );
        }
      }
    }
  });
});
