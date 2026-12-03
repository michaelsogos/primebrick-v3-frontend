/**
 * Delete undo-warning contract — the irreversibility banner exists ONLY
 * where the operation is truly irreversible (bugfix-delete-undo-warning.md).
 *
 * End-user contract:
 *   1. soft delete (customer_link_types dict): the confirm dialog carries NO
 *      "cannot be undone" copy — soft delete is reversible via restore, the
 *      warning would be false copy;
 *   2. soft bulk delete: the question itself carries no undo-warning tail;
 *   3. irreversible ops (role_mapping — hard-only, auto-purge): the
 *      destructive banner IS visible at the end of the dialog body.
 *
 * Interaction patterns mirror entity-op-confirm-gate.spec.ts verbatim.
 */
import { test, expect, type Page } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { extJsonParse } from "@primebrick/core";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const DICT_URL = "/crm/settings/customer_link_types";
const API = "/svc/crm/api/v1/entities/customer_link_type";
const WARNING = /cannot be undone|non può essere annullata|irréversible|deshacer|rückgängig|anulada/i;

let seq = 0;
const tmpCode = () => `e2e_warn_${Date.now().toString(36)}_${seq++}`;
const tmpLabel = (code: string) => `crm.entities.customer_link_type.rows.${code}`;

async function createTempRow(page: Page, code: string): Promise<void> {
  const res = await page.request.post(API, {
    data: {
      entity: {
        code,
        label_key: tmpLabel(code),
        inverse_label_key: `${tmpLabel(code)}.inverse`,
        sort: 990,
      },
    },
  });
  expect(res.ok(), `temp row create failed: ${res.status()} ${await res.text()}`).toBeTruthy();
}

async function cleanupTempRow(page: Page, code: string) {
  const list = await page.request
    .get(`${API}/list?deleted_records=ALL&page_size=50`)
    .catch(() => null);
  if (!list?.ok()) return;
  const body = await list
    .text()
    .then((t) =>
      extJsonParse<{ rows?: Array<{ uuid?: string; version?: number; code?: string }> }>(t),
    )
    .catch(() => null);
  const row = (body?.rows ?? []).find((r) => r.code === code);
  if (!row?.uuid) return;
  await page.request
    .delete(`${API}/${row.uuid}/purge`, { params: { version: String(row.version ?? 0) } })
    .catch(() => undefined);
}

function tempRow(page: Page, code: string) {
  return page
    .getByTestId("entity-dict-page")
    .locator("[data-testid^='selectable-row-']")
    .filter({ hasText: code });
}

async function gotoDict(page: Page) {
  await page.goto(DICT_URL, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("entity-dict-page")).toBeVisible({ timeout: WAIT_BUDGET_MS });
}

test.describe("delete undo-warning — irreversibility-driven banner", () => {
  test.describe.configure({ mode: "serial" });

  test("soft single delete: no undo-warning anywhere in the dialog", async ({ page }) => {
    const code = tmpCode();
    await loginAsTestAdmin(page);
    await createTempRow(page, code);
    await gotoDict(page);

    const target = tempRow(page, code);
    await expect(target).toBeVisible();
    await target.getByTestId("dict-row-delete").click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(WARNING),
      "soft delete is reversible — the undo-warning is false copy and must not render",
    ).toHaveCount(0);
    await expect(
      dialog.getByTestId("op-confirm-irreversible"),
      "no irreversibility banner on soft deletes",
    ).toHaveCount(0);

    await dialog.getByRole("button", { name: /cancel|annulla/i }).click();
    await expect(dialog).not.toBeVisible();
    await cleanupTempRow(page, code);
  });

  test("soft bulk delete: the question carries no undo-warning tail", async ({ page }) => {
    const code = tmpCode();
    await loginAsTestAdmin(page);
    await createTempRow(page, code);
    await gotoDict(page);

    const target = tempRow(page, code);
    await expect(target).toBeVisible();
    await target.getByRole("checkbox").click();
    const bulkDeleteCta = page.getByTestId("entity-bulk-delete");
    await expect(bulkDeleteCta).toBeVisible();
    await bulkDeleteCta.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(WARNING),
      "bulk soft delete is reversible too — the question must not embed the undo-warning tail",
    ).toHaveCount(0);
    await expect(
      dialog.getByTestId("op-confirm-irreversible"),
      "no irreversibility banner on soft bulk deletes",
    ).toHaveCount(0);

    await dialog.getByRole("button", { name: /cancel|annulla/i }).click();
    await expect(dialog).not.toBeVisible();
    await cleanupTempRow(page, code);
  });

  test("irreversible op (role_mapping auto-purge): the destructive banner IS visible", async ({ page }) => {
    await loginAsTestAdmin(page);
    await page.goto("/system/settings/roles", { waitUntil: "domcontentloaded" });
    const row = page.locator("table tbody tr[data-row-index]").first();
    await expect(row).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.getByLabel(/row actions|azioni riga/i).click();
    await page.getByRole("menuitem", { name: /delete|elimin/i }).last().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const banner = dialog.getByTestId("op-confirm-irreversible");
    await expect(
      banner,
      "purge is irreversible — the destructive banner must render at the end of the dialog body",
    ).toBeVisible();
    await expect(
      banner.getByText(WARNING),
      "the banner carries the undo-warning copy",
    ).toBeVisible();

    await page.keyboard.press("Escape");
  });
});
