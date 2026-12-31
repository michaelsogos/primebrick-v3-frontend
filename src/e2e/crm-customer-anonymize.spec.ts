/**
 * E2E — M7.1 customer anonymize chrome: the GDPR oblivion as the operator
 * lives it in the browser.
 *
 * End-user contract under test (ratified in ai-plans/feature-field-security-fle.md,
 * design decisions 2026-12-17 — user-approved):
 *
 *   TRISTATE RENDERING (permission-free, uniform across table/form surfaces):
 *     - prop present                                   → the value renders
 *     - prop absent && secured && row anonymized_at    → ERASED icon
 *       (`data-testid="secured-field-shield-erased"`) — physics, for EVERYONE,
 *       even a viewer holding the fieldsecurity grant
 *     - prop absent && secured && no anonymized_at     → LOCKED icon
 *       (`data-testid="secured-field-shield"`, pre-existing contract)
 *
 *   ANONYMIZE CTA (entity_op machinery):
 *     - visible in the row actions menu ONLY while the row is not anonymized
 *       (`visible_on` null-semantics — `anonymized_at` IS NULL)
 *     - CRITICAL severity ⇒ the mandatory confirm gate (`confirm_key`) runs
 *       before dispatch, then the step-up MFA dialog: the operator completes
 *       the REAL TOTP ceremony — never a forged token
 *     - after the oblivion the CTA is gone from the row
 *
 *   VERSION HISTORY:
 *     - the ANONYMIZE entry renders as the CRITICAL card: full tinted critical
 *       background (user-ratified option B), shield-x action icon, translated
 *       action label "Personal data erasure"
 *       (`system.entities.version_history.actions.anonymize`)
 *     - pre-oblivion entries (INSERT/UPDATE): secured values are physically
 *       shredded ⇒ ERASED icons (`data-testid="vh-field-shield-erased"`),
 *       never plaintext, never the locked shield — the oblivion is physics,
 *       not permission, for every viewer
 *
 * Harness doctrine (e2e-test-users.md): the actor is ephemeral, the TOTP
 * factor is enrolled through the REAL enrollment ceremony (the secret comes
 * out of the platform response — never seeded/forged), the step-up is
 * completed in the browser dialog with a genuine RFC-6238 code.
 *
 * Scope note (ledgered in the plan): the customer entity carries NO sub-array
 * columns (verified empirically against the live meta 2026-12-17) — sub-array
 * surfaces share the same cell/field renderers, so their tri-state coverage
 * is structural; the browser proof exercises the table and form surfaces the
 * operator actually uses for this entity.
 *
 * Locators use data-testid exclusively (brittle-on-purpose convention).
 */
import { test, expect, type Page } from "@playwright/test";
import {
  createE2eFleActor,
  destroyE2eFleActor,
  updateE2eRolePermissions,
  loginE2eActorCookie,
} from "./helpers/test-users";
import { generateTotp } from "./helpers/totp";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";

const TS = Date.now();
const DISPLAY_NAME = `E2E Oblivion ${TS}`;
const EMAIL = `e2e-oblivion-${TS}@example.com`;
const TAX_CODE = `OBL${TS}TAX`;
const FLE_ROLE = "e2e_fle";

/** The operator holds the CRM admin surface + the anonymize permission + the
 *  fieldsecurity read grants — the erased-state proof is meaningful BECAUSE
 *  the grant stays in place: post-oblivion the values vanish for the granted
 *  viewer too, which only physics can do. */
const OPERATOR_PERMISSIONS = [
  "access.crm.*",
  "customer.read.all",
  "customer.read.single",
  "customer.create.single",
  "customer.update.single",
  "customer.delete.single",
  "customer.anonymize.single",
  "customer.read.audit",
  "fieldsecurity.customer.email.read",
  "fieldsecurity.customer.tax_code.read",
];

const SHIELD_LOCKED = "secured-field-shield";
const SHIELD_ERASED = "secured-field-shield-erased";

let customerUuid = "";
let totpSecret = "";

/** Enable a column in the picker — same deterministic pattern as the
 *  fieldsecurity suite: click only when not already checked. */
async function ensureColumnEnabled(page: Page, key: string): Promise<void> {
  const toggle = page.getByTestId(`columns-toggle-${key}`);
  await expect(toggle, `the ${key} column is listed in the column picker`).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const checked = await toggle.locator('[data-slot="checkbox"][data-state="checked"]').count();
  if (checked === 0) await toggle.click();
}

/** Browser login for the MFA-enrolled operator — the REAL end-user shape:
 *  password first, then the genuine TOTP challenge. Never a backdoor session,
 *  never a forged factor — the same screens any operator with MFA drives. */
async function loginAsOperator(page: Page): Promise<void> {
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  await page.getByTestId("login-username-input").fill(process.env.E2E_FLE_USERNAME ?? "");
  await page.getByTestId("login-password-input").fill(process.env.E2E_FLE_PASSWORD ?? "");
  await page.getByTestId("login-submit-button").click();
  const mfaCodeInput = page.getByTestId("mfa-code-input");
  await mfaCodeInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  await mfaCodeInput.fill(generateTotp(totpSecret));
  try {
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  } catch {
    await page.getByTestId("mfa-verify-button").click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  }
}

/** Enroll a TOTP factor for the suite actor through the REAL enrollment
 *  ceremony (enroll/begin → enroll/finish) — the secret is extracted from
 *  the platform response, never forged. Runs once per suite; the secret is
 *  what the browser step-up dialog is fed with. */
async function enrollTotpFixture(): Promise<void> {
  // `createE2eFleActor` publishes the credentials into process.env (the
  // actor is minted per-worker — load-time constants would freeze empty).
  const cookie = await loginE2eActorCookie(process.env.E2E_FLE_USERNAME ?? "", process.env.E2E_FLE_PASSWORD ?? "");
  const beBase = process.env.PLAYWRIGHT_BE_URL ?? "http://localhost:3001";
  const headers = { "content-type": "application/json", cookie };
  const begin = await fetch(`${beBase}/api/v1/auth/mfa/enroll/begin`, { method: "POST", headers, body: extJsonStringify({ current_password: process.env.E2E_FLE_PASSWORD ?? "" }) });
  const beginBody = await begin.text().then((t) => extJsonParse<{ secret?: string; enrollment_token?: string; recovery_codes?: string[] }>(t));
  expect(begin.ok, `enroll/begin succeeds through the real ceremony (got ${begin.status})`).toBe(true);
  expect(beginBody.secret, "the enrollment response carries the platform-minted secret").toBeTruthy();
  totpSecret = beginBody.secret as string;
  const finish = await fetch(`${beBase}/api/v1/auth/mfa/enroll/finish`, {
    method: "POST",
    headers,
    body: extJsonStringify({ enrollment_token: beginBody.enrollment_token, passcode: generateTotp(totpSecret), recovery_echo: (beginBody.recovery_codes ?? [])[0], label: "e2e-oblivion" }),
  });
  expect(finish.ok, `enroll/finish completes the real ceremony (got ${finish.status})`).toBe(true);
}

test.describe.configure({ mode: "serial" });
test.describe("crm customer anonymize — the oblivion chrome (M7.1)", () => {
  test.beforeAll(async () => {
    await createE2eFleActor();
    await updateE2eRolePermissions(FLE_ROLE, OPERATOR_PERMISSIONS);
    await enrollTotpFixture();
  });
  test.afterAll(async () => {
    const pool = getPool();
    if (customerUuid) {
      await pool.query(`DELETE FROM crm.customers_pii WHERE entity_uuid = $1`, [customerUuid]);
      await pool.query(`DELETE FROM crm.customers WHERE uuid = $1`, [customerUuid]);
    }
    await updateE2eRolePermissions(FLE_ROLE, []);
    await destroyE2eFleActor();
  });

  test("seed — the operator creates the customer through the real form; plaintext visible BECAUSE the grant is held", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.getByTestId("entity-form-field-display_name").locator("input").first().fill(DISPLAY_NAME);
    await page.getByTestId("entity-form-field-status").locator('[role="combobox"]').click();
    await page.getByRole("option", { name: "Active", exact: true }).first().click();
    await page.getByTestId("entity-form-field-email").locator("input").first().fill(EMAIL);
    await page.getByTestId("entity-form-field-tax_code").locator("input").first().fill(TAX_CODE);
    const submit = page.getByTestId("entity-form-submit");
    await expect(submit).toBeEnabled({ timeout: WAIT_BUDGET_MS });
    await submit.click();
    await expect.poll(() => page.url(), { timeout: WAIT_BUDGET_MS }).toMatch(/\/crm\/customers$/);
    const row = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(row, "the freshly created row is served in the list").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.getByTestId("elt-toolbar-column-selector").first().click();
    await ensureColumnEnabled(page, "email");
    await ensureColumnEnabled(page, "tax_code");
    await page.keyboard.press("Escape");
    await expect(row, "the granted operator sees the plaintext email pre-oblivion — the grant works").toContainText(EMAIL, { timeout: WAIT_BUDGET_MS });
    await expect(row, "the granted operator sees the plaintext tax code pre-oblivion").toContainText(TAX_CODE);
    const listRes = await page.request.get(
      `/svc/crm/api/v1/entities/customer/list?filters[0][field]=display_name&filters[0][op]==&filters[0][value]=${encodeURIComponent(DISPLAY_NAME)}`,
    );
    const listBody = await listRes.text().then((t) => extJsonParse<{ rows?: Array<{ uuid: string }>; data?: Array<{ uuid: string }> }>(t));
    const rows = listBody.rows ?? listBody.data ?? [];
    expect(rows.length, "exactly one row carries the unique display name").toBe(1);
    customerUuid = rows[0].uuid;
  });

  test("the anonymize CTA is visible on the non-anonymized row (visible_on null-semantics)", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(row).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.getByTestId("row-actions-trigger").click();
    await expect(
      page.getByTestId("row-action-anonymize"),
      "the anonymize CTA is offered while anonymized_at is null",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.keyboard.press("Escape");
  });

  test("the ceremony — CTA → mandatory confirm → step-up dialog with a REAL TOTP code → the oblivion happens", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(row).toBeVisible({ timeout: WAIT_BUDGET_MS });
    // Column visibility is per-session chrome state — never inherited blind:
    // the immediate-visibility assertion needs the secured columns rendered.
    await page.getByTestId("elt-toolbar-column-selector").first().click();
    await ensureColumnEnabled(page, "email");
    await ensureColumnEnabled(page, "tax_code");
    await page.keyboard.press("Escape");
    await row.getByTestId("row-actions-trigger").click();
    await page.getByTestId("row-action-anonymize").click();
    // CRITICAL severity ⇒ the confirm gate runs before dispatch — a one-click
    // irreversible oblivion is not acceptable chrome.
    const confirmButton = page.getByTestId("entity-op-confirm");
    await expect(confirmButton, "the mandatory confirm gate opens for the oblivion").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await confirmButton.click();
    // The step-up MFA dialog — the operator completes the real ceremony.
    const otpInput = page.getByTestId("mfa-stepup-code-input");
    await expect(otpInput, "the step-up dialog demands the second factor").toBeVisible({ timeout: WAIT_BUDGET_MS });
    // The OTP pin-input is a single input behind per-digit cells — fill it
    // directly (click is intercepted by the cell overlay, an interaction
    // quirk of the pin-input anatomy, not of the flow under test).
    await otpInput.fill(generateTotp(totpSecret));
    // The oblivion completes — the dialog closes and the row reflects the
    // anonymized state (the shield-x replaces the plaintext).
    await expect(otpInput, "the step-up dialog closes after a valid code").toHaveCount(0, { timeout: WAIT_BUDGET_MS });
    await expect(
      row.locator(`[data-testid="${SHIELD_ERASED}"][data-field-key="email"]`),
      "the erased shield appears where the plaintext email was — the oblivion is visible immediately",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("erased, not locked — the same granted operator sees the physics in the list, never the values again", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(row).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.getByTestId("elt-toolbar-column-selector").first().click();
    await ensureColumnEnabled(page, "email");
    await ensureColumnEnabled(page, "tax_code");
    await page.keyboard.press("Escape");
    await expect(
      row.locator(`[data-testid="${SHIELD_ERASED}"][data-field-key="email"]`),
      "email renders the ERASED shield for the granted operator — physics, not permission",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      row.locator(`[data-testid="${SHIELD_ERASED}"][data-field-key="tax_code"]`),
      "tax_code renders the ERASED shield",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      row.locator(`[data-testid="${SHIELD_LOCKED}"][data-field-key="email"]`),
      "the LOCKED shield is never the erased state — the two facts stay distinct",
    ).toHaveCount(0);
    await expect(row, "the plaintext email never comes back").not.toContainText(EMAIL);
    await expect(row, "the plaintext tax code never comes back").not.toContainText(TAX_CODE);
    await expect(row, "the business shell is still alive — the row exists with its display name").toContainText(DISPLAY_NAME);
    // The CTA is gone — a second oblivion is not even offered.
    await row.getByTestId("row-actions-trigger").click();
    await expect(
      page.getByTestId("row-action-anonymize"),
      "the anonymize CTA is absent once anonymized_at is stamped",
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("erased in the record form — the detail surface tells the same physical truth", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(row).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(sheet).not.toContainText("Record not found", { timeout: WAIT_BUDGET_MS });
    await expect(
      sheet.getByTestId("entity-form-field-email").locator(`[data-testid="${SHIELD_ERASED}"]`),
      "detail: the email widget renders the erased shield — physics, not a permission gap",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      sheet.getByTestId("entity-form-field-tax_code").locator(`[data-testid="${SHIELD_ERASED}"]`),
      "detail: the tax code widget renders the erased shield",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(sheet, "no plaintext survives in the record surface").not.toContainText(EMAIL);
    await expect(sheet, "the tax code is nowhere either").not.toContainText(TAX_CODE);
    await page.keyboard.press("Escape");
  });

  test("version history — the CRITICAL card tells the fact; pre-oblivion entries are physically erased, never locked", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(row).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.getByTestId("entity-record-sheet-version-badge").click();
    // The version history opens STACKED over the record sheet: the new panel
    // is the PRIMARY pane (right) — the record form shifts to secondary-left.
    // (Empirically verified 2026-12-17: the critical card's DOM ancestry lives
    // under sheet-primary-pane — the secondary assumption was a harness bug.)
    const vhPane = page.getByTestId("sheet-primary-pane");
    await expect(vhPane.getByText("Personal data erasure")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    // The CRITICAL card — user-ratified design 2026-12-17: full tinted critical
    // background, shield-x icon, translated label "Personal data erasure".
    const criticalCard = vhPane.getByTestId("version-history-critical-card");
    await expect(
      criticalCard,
      "the ANONYMIZE entry renders as the CRITICAL card — visually dominant over ordinary entries",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      criticalCard,
      "the card carries the ratified copy — the operator reads what actually happened",
    ).toContainText("Personal data erasure");
    await expect(
      criticalCard.getByTestId("version-history-critical-icon"),
      "the shield-x icon marks the oblivion — same visual family as the erased fields",
    ).toBeVisible();
    // Pre-oblivion entries: secured values are shredded — ERASED icons for
    // everyone, never plaintext, never the locked shield. The delta details
    // are collapsed by default chrome — expand the INSERT entry first.
    await vhPane.getByTestId("version-history-expand-insert").click();
    await expect(
      vhPane.locator('[data-testid="vh-field-shield-erased"][data-field-key="email"]').first(),
      "the historical email value renders as physically erased — the shred reaches the past",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(vhPane, "the plaintext email never leaks from pre-oblivion audit entries").not.toContainText(EMAIL);
    await expect(vhPane, "the plaintext tax code never leaks from pre-oblivion audit entries").not.toContainText(TAX_CODE);
    await expect(
      vhPane.locator('[data-testid="vh-field-shield-erased"][data-field-key="tax_code"]').first(),
      "the tax code shares the same physics — erased, never locked",
    ).toBeVisible();
    await page.keyboard.press("Escape");
  });
});
