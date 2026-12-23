/**
 * crm-customer-fieldsecurity — shield-lock rendering for `@FieldSecured` columns.
 *
 * The ratified contract (feature-field-security-fle.md, user synthesis
 * 2026-12-13/14, binding): the wire carries THREE perfectly distinct states
 * for a secured column —
 *   1. value present  → the user holds `fieldsecurity.customer.<col>.read`;
 *   2. `null`         → a legitimately empty value (null is NEVER masking);
 *   3. prop ABSENT    → masked: the user lacks the read grant.
 *
 * The FE render rule is deterministic and permission-free — it never
 * evaluates grants, it reads the static meta fact (`column.secured`) plus
 * the wire fact (prop present/absent):
 *
 *   prop present                       → render the value / null contract;
 *   prop absent && column.secured      → shield-lock icon in warning color,
 *                                        never "-", never blank, never
 *                                        "*****", never any text.
 *
 * END-USER contract under test (never the mechanism):
 *
 *   NO GRANT (the suite actor's base state)
 *   - the customers list renders a shield in the masked cells of secured
 *     columns (once enabled in the column picker) — distinguishable at a
 *     glance from a legitimately empty cell, which renders `-`;
 *   - the record detail sheet renders the same shield in place of the
 *     field widget — never an empty input pretending the field is blank;
 *   - the plaintext value appears NOWHERE on the surface.
 *
 *   GRANT ORTHOGONALITY (after `fieldsecurity.customer.email.read` is added)
 *   - `email` renders its plaintext value everywhere;
 *   - `tax_code` — still ungranted — keeps rendering the shield, proving
 *     grants are per-column orthogonal, never per-entity monolithic.
 *
 * Data custody: the customer is created through the REAL write path (the
 * create form), so the at-rest ciphertext is genuine — a SQL insert of
 * plaintext into an encrypted column would be fake custody (forbidden).
 *
 * Actor: dedicated `e2e_fle_user` / role `e2e_fle` minted in beforeAll —
 * the suite mutates its role permissions mid-run (grant addition resolves
 * server-side per request: no re-login needed, the JWT freezes role LINKS,
 * never the permission expansion).
 */
import { test, expect } from "@playwright/test";
import { loginAsFleUser } from "./helpers/admin-login";
import {
  createE2eFleActor,
  destroyE2eFleActor,
  updateE2eRolePermissions,
} from "./helpers/test-users";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const TS = Date.now();
const DISPLAY_NAME = `E2E FleSec ${TS}`;
const EMAIL = `e2e-fle-${TS}@example.com`;
const TAX_CODE = `FLE${TS}TAX`;

const FLE_ROLE = "e2e_fle";
const BASE_PERMISSIONS = [
  "access.crm.*",
  "customer.read.all",
  "customer.read.single",
  "customer.create.single",
];

const SHIELD = "secured-field-shield";

/**
 * Enable a column in the `entity.columns` picker — deterministic regardless
 * of the inherited visibility state: the picker is already open when this
 * runs, the toggle is clicked ONLY when its checkbox is not already checked
 * (an unconditional click would HIDE the column when the pref survived).
 */
async function ensureColumnEnabled(page: import("@playwright/test").Page, key: string): Promise<void> {
  const toggle = page.getByTestId(`columns-toggle-${key}`);
  await expect(toggle, `the ${key} column is listed in the column picker`).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const checked = await toggle.locator('[data-slot="checkbox"][data-state="checked"]').count();
  if (checked === 0) await toggle.click();
}

test.describe.configure({ mode: "serial" });

test.describe("crm customer fieldsecurity — shield-lock rendering", () => {
  test.beforeAll(async () => {
    await createE2eFleActor();
  });

  test.afterAll(async () => {
    const pool = getPool();
    // Logical-only refs (no physical FK cascade by platform doctrine): the
    // sidecar PII custody row must be cleaned explicitly, keyed by the
    // customer uuid — never a dangling ciphertext orphan.
    await pool.query(
      `DELETE FROM crm.customers_pii WHERE entity_uuid IN
         (SELECT uuid FROM crm.customers WHERE display_name = $1)`,
      [DISPLAY_NAME],
    );
    await pool.query("DELETE FROM crm.customers WHERE display_name = $1", [DISPLAY_NAME]);
    await destroyE2eFleActor();
  });

  test("no grant — masked secured columns render the shield-lock in list and detail, never a blank", async ({ page }) => {
    await loginAsFleUser(page);

    // ── SEED through the real write path: the create form encrypts at rest. ──
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible({ timeout: WAIT_BUDGET_MS });

    await page.getByTestId("entity-form-field-display_name").locator("input").first().fill(DISPLAY_NAME);
    await page.getByTestId("entity-form-field-status").locator('[role="combobox"]').click();
    await page.getByRole("option", { name: "Active", exact: true }).first().click();

    // Create mode is never masked — nothing is stripped from a payload the
    // user is authoring, so both secured fields render ordinary inputs.
    const emailInput = page.getByTestId("entity-form-field-email").locator("input").first();
    const taxInput = page.getByTestId("entity-form-field-tax_code").locator("input").first();
    await expect(emailInput, "email renders as an ordinary input on the create surface").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(taxInput, "tax_code renders as an ordinary input on the create surface").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await emailInput.fill(EMAIL);
    await taxInput.fill(TAX_CODE);

    const submit = page.getByTestId("entity-form-submit");
    await expect(submit).toBeEnabled({ timeout: WAIT_BUDGET_MS });
    await submit.click();
    await expect.poll(() => page.url(), { timeout: WAIT_BUDGET_MS }).toMatch(/\/crm\/customers$/);

    // ── Custody proof: at rest the sidecar PII custody carries the
    //    `enc:v1:` envelope, never the plaintext (FLE custody architecture:
    //    ciphertext lives in `crm.customers_pii`, never on the entity row). ──
    const pool = getPool();
    const stored = await pool.query(
      `SELECT p.email, p.tax_code FROM crm.customers_pii p
         JOIN crm.customers c ON c.uuid = p.entity_uuid
        WHERE c.display_name = $1`,
      [DISPLAY_NAME],
    );
    expect(stored.rows.length, "the customer PII custody row exists").toBe(1);
    expect(stored.rows[0].email, "email is sealed at rest — the enc:v1 envelope, never plaintext").toMatch(/^enc:v1:/);
    expect(stored.rows[0].tax_code, "tax_code is sealed at rest").toMatch(/^enc:v1:/);
    expect(stored.rows[0].email, "the plaintext email is nowhere in the custody value").not.toContain(EMAIL);
    expect(stored.rows[0].tax_code, "the plaintext tax code is nowhere in the custody value").not.toContain(TAX_CODE);

    // ── LIST: enable the secured columns in the picker — they are
    //    default-hidden, the user chooses to look at them. ──
    const row = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(row, "the freshly created row is served in the list").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.getByTestId("elt-toolbar-column-selector").first().click();
    await ensureColumnEnabled(page, "email");
    await ensureColumnEnabled(page, "tax_code");
    await page.keyboard.press("Escape");

    // ── LIST masked state: shield-lock in both cells, plaintext nowhere. ──
    const emailShield = row.locator(`[data-testid="${SHIELD}"][data-field-key="email"]`);
    const taxShield = row.locator(`[data-testid="${SHIELD}"][data-field-key="tax_code"]`);
    await expect(
      emailShield,
      "masked email renders the shield-lock — never '-' like a legitimately empty cell",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      taxShield,
      "masked tax_code renders the shield-lock",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(row, "the plaintext email never leaks into the masked row").not.toContainText(EMAIL);
    await expect(row, "the plaintext tax code never leaks into the masked row").not.toContainText(TAX_CODE);

    // ── DETAIL masked state: the record sheet renders the shield in place
    //    of the widget — never an empty input impersonating a blank field. ──
    await row.dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet, "the record sheet opens as the detail surface").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const detailEmail = sheet.getByTestId("entity-form-field-email");
    const detailTax = sheet.getByTestId("entity-form-field-tax_code");
    await expect(detailEmail, "the email field renders inside the sheet").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      detailEmail.locator(`[data-testid="${SHIELD}"]`),
      "detail: masked email renders the shield-lock in place of the widget",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      detailTax.locator(`[data-testid="${SHIELD}"]`),
      "detail: masked tax_code renders the shield-lock in place of the widget",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      detailEmail.locator("input"),
      "detail: no input carries the masked email — absence means absence",
    ).toHaveCount(0);
    await expect(sheet, "the plaintext never leaks into the detail surface").not.toContainText(EMAIL);
  });

  test("grant orthogonality — granted column decrypts to plaintext, ungranted keeps the shield", async ({ page }) => {
    // Mid-run grant mutation on the suite-owned role: permissions resolve
    // server-side per request, so the EXISTING session picks the grant up
    // on reload — no re-login (the JWT freezes role links, not expansion).
    await updateE2eRolePermissions(FLE_ROLE, [...BASE_PERMISSIONS, "fieldsecurity.customer.email.read"]);

    await loginAsFleUser(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(row, "the seeded row is still served").toBeVisible({ timeout: WAIT_BUDGET_MS });

    // Column visibility is a user pref — state-aware enabling keeps the
    // test honest whether the pref survived the reload or not.
    await page.getByTestId("elt-toolbar-column-selector").first().click();
    await ensureColumnEnabled(page, "email");
    await ensureColumnEnabled(page, "tax_code");
    await page.keyboard.press("Escape");

    // ── LIST: email is plaintext now, tax_code keeps the shield. ──
    await expect(
      row.locator(`[data-testid="${SHIELD}"][data-field-key="email"]`),
      "granted email no longer renders the shield",
    ).toHaveCount(0);
    await expect(row, "granted email renders its plaintext value in the list").toContainText(EMAIL, { timeout: WAIT_BUDGET_MS });
    await expect(
      row.locator(`[data-testid="${SHIELD}"][data-field-key="tax_code"]`),
      "ungranted tax_code STILL renders the shield — grants are per-column orthogonal",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(row, "the ungranted tax code never leaks").not.toContainText(TAX_CODE);

    // ── DETAIL: same orthogonality on the record sheet. ──
    await row.dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const detailEmail = sheet.getByTestId("entity-form-field-email");
    const detailTax = sheet.getByTestId("entity-form-field-tax_code");
    await expect(
      detailEmail.locator(`[data-testid="${SHIELD}"]`),
      "detail: granted email drops the shield",
    ).toHaveCount(0);
    await expect(
      detailEmail.locator("input").first(),
      "detail: granted email renders its plaintext in the widget",
    ).toHaveValue(EMAIL, { timeout: WAIT_BUDGET_MS });
    await expect(
      detailTax.locator(`[data-testid="${SHIELD}"]`),
      "detail: ungranted tax_code keeps the shield — the orthogonality is visible end-user",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });
});
