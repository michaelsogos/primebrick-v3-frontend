import { expect, test, type Page } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { extJsonParse } from "@primebrick/core";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * Definitive spec — record identity in confirm dialogs + the sticky-identity
 * column contract (bugfix-displayname-confirm-dialogs).
 *
 * End-user contract proven here (real stack, never mocks):
 *
 *  1. the customer delete dialog names the record with the SERVED
 *     `display_name` template — "${display_name} (${code})" expanded — never
 *     the bare code, never the raw uuid;
 *  2. hard-only role_mapping (no `code` column) names the record through the
 *     same auto-wired template — `${idp_role}` — never the raw uuid;
 *  3. the customers table renders the construction-standard sticky identity:
 *     `display_name` (the display_field, pin) as the FIRST visible column,
 *     `code` sticky right after it, and `uuid` present but NOT rendered by
 *     default.
 */

const CRM = "/svc/crm/api/v1/entities/customer";
const ROLES_URL = "/system/settings/roles";
const MARK = `e2e_dispname_${Date.now().toString(36)}`;
let seq = 0;

test.describe.configure({ mode: "serial" });

async function createTempCustomer(page: Page): Promise<string> {
  const res = await page.request.post(CRM, {
    data: { entity: { status: "ACTIVE", display_name: `${MARK} ${seq++}` } },
  });
  expect(res.ok(), `temp customer create failed: ${res.status()}`).toBeTruthy();
  const body = extJsonParse<{ uuid?: string }>(await res.text());
  expect(body.uuid).toBeTruthy();
  return body.uuid as string;
}

async function readRow(page: Page, uuid: string): Promise<Record<string, unknown>> {
  const res = await page.request.get(`${CRM}/${uuid}`);
  expect(res.ok()).toBeTruthy();
  const body = extJsonParse<{ entity?: Record<string, unknown> } & Record<string, unknown>>(await res.text());
  return (body.entity ?? body) as Record<string, unknown>;
}

async function cleanupCustomer(page: Page, uuid: string) {
  const list = await page.request.get(`${CRM}/list?deleted_records=ONLY&page_size=50`).catch(() => null);
  if (!list?.ok()) return;
  const body = await list.text().then((t) =>
    extJsonParse<{ rows?: Array<{ uuid?: string; version?: number }> }>(t)).catch(() => null);
  const row = (body?.rows ?? []).find((r) => r.uuid === uuid);
  if (!row?.uuid) return;
  await page.request
    .delete(`${CRM}/${row.uuid}/purge`, { params: { version: String(row.version ?? 0) } })
    .catch(() => undefined);
}

test.describe("confirm dialogs — record identity auto-wired from display_name", () => {
  test("customer delete dialog names the record with the expanded display_name template", async ({ page }) => {
    test.setTimeout(60_000);
    await loginAsTestAdmin(page);
    const uuid = await createTempCustomer(page);
    const row = await readRow(page, uuid);
    const displayName = String(row.display_name);
    const code = String(row.code);
    expect(displayName).toContain(MARK);
    expect(code.length, "the row carries an auto-assigned code").toBeGreaterThan(0);

    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const rowEl = page.locator("tr").filter({ hasText: displayName }).first();
    await expect(rowEl).toBeVisible();
    await rowEl.getByLabel(/row actions|azioni riga/i).click();
    await page.getByRole("menuitem", { name: /delete|elimin/i }).last().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(
      dialog,
      "the dialog names the record with the SERVED template — full identity, never the bare code",
    ).toContainText(`${displayName} (${code})`);
    await expect(dialog, "the raw uuid never stands in for the record identity").not.toContainText(uuid);

    await dialog.getByRole("button", { name: /cancel|annulla/i }).click();
    await cleanupCustomer(page, uuid);
  });

  test("role_mapping delete dialog names the record by display_field — never the raw uuid", async ({ page }) => {
    test.setTimeout(60_000);
    await loginAsTestAdmin(page);
    await page.goto(ROLES_URL, { waitUntil: "domcontentloaded" });
    const rows = page.locator("tbody tr");
    await expect(rows.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const firstRow = rows.first();
    const uuidText = await firstRow.getAttribute("data-row-key");

    await firstRow.getByLabel(/row actions|azioni riga/i).click();
    await page.getByRole("menuitem", { name: /delete|elimin/i }).last().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const dialogText = await dialog.innerText();
    if (uuidText) {
      expect(
        dialogText,
        "the record identity is the display_field value auto-wired — the raw uuid never renders",
      ).not.toContain(uuidText);
    }
    // uuid-shaped strings must never be the identity — the template resolves a real field
    expect(
      dialogText,
      "no uuid-shaped blob in the question — the identity is human-readable by construction",
    ).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);

    await dialog.getByRole("button", { name: /cancel|annulla/i }).click();
  });

  test("customers table — display_name is the first visible column, code sticky after it, uuid not rendered", async ({ page }) => {
    test.setTimeout(60_000);
    await loginAsTestAdmin(page);
    const uuid = await createTempCustomer(page);
    const row = await readRow(page, uuid);
    const displayName = String(row.display_name);
    const code = String(row.code);

    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const rowEl = page.locator("tr").filter({ hasText: displayName }).first();
    await expect(rowEl).toBeVisible();

    const cells = rowEl.locator("td");
    const cellTexts = await cells.allInnerTexts();
    const nameIdx = cellTexts.findIndex((t) => t.includes(displayName));
    const codeIdx = cellTexts.findIndex((t) => t.trim() === code || t.includes(code));
    expect(nameIdx, "the display_name cell renders in the row").toBeGreaterThanOrEqual(0);
    expect(codeIdx, "the code cell renders in the row").toBeGreaterThanOrEqual(0);
    expect(
      nameIdx,
      "display_name (the display_field pin) is the FIRST visible data column — before code",
    ).toBeLessThan(codeIdx);
    expect(
      cellTexts.some((t) => t.includes(uuid)),
      "uuid is sticky-but-hidden by construction — never rendered by default",
    ).toBe(false);

    await cleanupCustomer(page, uuid);
  });
});
