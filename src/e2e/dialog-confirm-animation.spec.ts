/**
 * Confirm-dialog exit/enter animation — the END-USER contract:
 *
 *   delete/restore confirms (EntityOpConfirmHost) must play their exit
 *   animation like every other dialog. Today they are conditionally
 *   INSTANTIATED (`{#if req}` + `open={true}`): the settle nulls the
 *   request in the same frame, the component is destroyed instantly and
 *   the closing animation can NEVER play — the user sees the dialog
 *   vanish like a light switch while export/duplicate dialogs (always
 *   mounted, reactive `open`) fade out properly.
 *
 * The assertion is behavioral, never mechanism: after the user cancels,
 * the dialog must REMAIN in the DOM through the exit-animation window
 * (overlay duration-100 ≈ 100ms) and only then leave. Same-frame
 * destruction = a handful of milliseconds; a played exit ≥ ~100ms.
 */
import { test, expect, type Page } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { extJsonParse } from '@primebrick/core/ext-json';
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const DICT_URL = "/crm/settings/customer_link_types";
const API = "/svc/crm/api/v1/entities/customer_link_type";
let seq = 0;
const tmpCode = () => `e2e_anim_${Date.now().toString(36)}_${seq++}`;
const tmpLabel = (code: string) => `crm.entities.customer_link_type.rows.${code}`;

async function createTempRow(page: Page, code: string): Promise<void> {
  const res = await page.request.post(API, {
    data: { entity: { code, label_key: tmpLabel(code), inverse_label_key: `${tmpLabel(code)}.inverse`, sort: 990 } },
  });
  expect(res.ok(), `temp row create failed: ${res.status()}`).toBeTruthy();
}

async function cleanupTempRow(page: Page, code: string): Promise<void> {
  const list = await page.request.get(`${API}/list?deleted_records=EXCLUDED&page_size=50`).catch(() => null);
  if (!list?.ok()) return;
  const body = (await list.text().then((t) => extJsonParse<unknown>(t)).catch(() => null)) as {
    rows?: Array<{ uuid?: string; code?: string; version?: number }>;
    items?: Array<{ uuid?: string; code?: string; version?: number }>;
  } | null;
  const live = (body?.rows ?? body?.items ?? []).find((r) => r.code === code);
  if (live?.uuid) {
    await page.request.delete(`${API}/${live.uuid}`, { params: { version: String(live.version ?? 0) } }).catch(() => undefined);
  }
}

function tempRow(page: Page, code: string) {
  return page.getByTestId("entity-dict-page").locator("[data-testid^='selectable-row-']").filter({ hasText: code });
}

/** How long the dialog survives after the user action, sampled at ~25ms.
 *  Same-frame destruction scores ~0-1 samples; a played exit animation
 *  (≥100ms) scores ≥3. */
async function presenceSamplesAfterClick(dialog: ReturnType<Page["getByRole"]>, trigger: () => Promise<void>): Promise<number> {
  await trigger();
  let present = 0;
  for (let i = 0; i < 20; i++) {
    if ((await dialog.count()) > 0) present += 1;
    await new Promise((r) => setTimeout(r, 25));
  }
  return present;
}

test.describe("confirm-dialog exit animation — entity-op host", () => {
  test.describe.configure({ mode: "serial" });

  test("cancel — the dialog survives the exit window instead of vanishing same-frame", async ({ page }) => {
    test.setTimeout(60_000);
    const code = tmpCode();
    await loginAsTestAdmin(page);
    await createTempRow(page, code);
    await page.goto(DICT_URL, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-dict-page")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const search = page.locator('[data-testid="dict-search"] input');
    await search.fill(code);
    await search.press("Enter");
    const target = tempRow(page, code);
    await expect(target).toBeVisible({ timeout: WAIT_BUDGET_MS });

    await target.getByTestId("dict-row-delete").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    const samples = await presenceSamplesAfterClick(dialog, async () => {
      await dialog.getByRole("button", { name: /cancel|annulla/i }).click();
    });
    // THE CONTRACT — the exit animation must play: the dialog outlives
    // the same-frame destruction by the animation window. Instant-removal
    // scores 0-1; the played exit (duration-100) must score ≥3.
    expect(samples, `dialog vanished within ~${samples * 25}ms of cancel — exit animation never played`).toBeGreaterThanOrEqual(3);
    // and it does leave afterwards — no orphaned dialog
    await expect(dialog).not.toBeVisible({ timeout: WAIT_BUDGET_MS });

    await cleanupTempRow(page, code);
  });
});
