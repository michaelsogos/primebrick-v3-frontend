import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { extJsonParse } from "@primebrick/core";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * `@ReasonOf("deleted_at")` — the end-user contract (arch-reason-field-binding
 * plan, task 7). Deleting a customer asks WHY inside the SAME confirm dialog
 * (the dialog merge — never a second dialog); the reason lands on the row as
 * a translated badge in the hidden-by-default `deleted_at_reason` column;
 * the column never renders in any form; the API double-enforces the pair;
 * the reasons vocabulary is deletion-protected against orphaning active paths.
 *
 * RED-authored against the ratified contract — implementation conforms.
 */

const CRM = "/svc/crm/api/v1/entities/customer";
const MARK = `e2e_reason_${Date.now().toString(36)}`;
let seq = 0;

async function createTempCustomer(page: import("@playwright/test").Page) {
  const res = await page.request.post(CRM, {
    data: { entity: { status: "ACTIVE", display_name: `${MARK} ${seq++}` } },
  });
  expect(res.ok(), `temp customer create failed: ${res.status()} ${await res.text()}`).toBeTruthy();
  const body = extJsonParse<{ uuid?: string; entity?: { uuid?: string; version?: number } }>(await res.text());
  const uuid = body.uuid ?? body.entity?.uuid;
  expect(uuid).toBeTruthy();
  return uuid as string;
}

async function cleanup(page: import("@playwright/test").Page, uuid: string) {
  const list = await page.request
    .get(`${CRM}/list?deleted_records=ONLY&page_size=50`)
    .catch(() => null);
  if (!list?.ok()) return;
  const body = await list
    .text()
    .then((t) =>
      extJsonParse<{
        rows?: Array<{ uuid?: string; version?: number }>;
        items?: Array<{ uuid?: string; version?: number }>;
      }>(t),
    )
    .catch(() => null);
  const row = (body?.rows ?? body?.items ?? []).find((r) => r.uuid === uuid);
  if (!row?.uuid) return;
  await page.request
    .delete(`${CRM}/${row.uuid}/purge`, { params: { version: String(row.version ?? 0) } })
    .catch(() => undefined);
}

test.describe("crm customers — @ReasonOf delete-reason contract", () => {
  test.describe.configure({ mode: "serial" });

  test("the merged delete dialog asks WHY — required, translated, confirm-gated — and the reason lands on the row", async ({ page }) => {
    test.setTimeout(120_000);
    await loginAsTestAdmin(page);
    const uuid = await createTempCustomer(page);
    const displayName = `${MARK} 0`;

    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr").filter({ hasText: displayName }).first();
    await expect(row).toBeVisible();

    // ── Row actions → delete. ──
    await row.getByLabel(/row actions|azioni riga/i).click();
    await page.getByRole("menuitem", { name: /delete|elimin/i }).last().click();

    // ── THE MERGE: ONE dialog, confirm copy + the required reason combobox. ──
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const reasonCombo = dialog.getByTestId("op-confirm-reason");
    await expect(
      reasonCombo,
      "the merged confirm dialog embeds the reason combobox — the dialog merge is the ONLY capture path",
    ).toBeVisible();

    // ── LA DOMANDA TRADOTTA: the capture is a LABELED field (PrimeField anatomy) —
    //    the user-ratified standard question above the combobox, never a bare widget. ──
    const reasonLabel = dialog.locator("label").filter({ hasText: /reason|motivo|motif|grund/i }).first();
    await expect(
      reasonLabel,
      "the capture renders as a labeled field — the translated question above the combobox",
    ).toBeVisible();
    const labelText = (await reasonLabel.innerText()).trim();
    expect(
      labelText,
      "the label carries the ratified platform copy (customer authors no override — the default applies)",
    ).toMatch(/select a reason|seleziona un motivo|sélectionnez un motif|seleccione un motivo|wählen sie einen grund|selecione um motivo/i);
    expect(labelText, "the label renders translated copy, never the raw dotted key").not.toMatch(/\w+\.\w+\.\w+/);
    // ── Required by contract — the capture is mandatory, the field shows it. ──
    await expect(
      reasonLabel,
      "the label carries the required marker — the capture is mandatory by contract",
    ).toContainText("*");
    // ── Label-for wiring — clicking the label focuses the control. ──
    const forAttr = await reasonLabel.getAttribute("for");
    const comboId = await reasonCombo.getAttribute("id");
    expect(forAttr, "the label is wired to the combobox trigger (label-for/id)").toBeTruthy();
    expect(forAttr).toBe(comboId);
    // ── Confirm is gated: disabled until a reason is chosen. ──
    const confirmCta = dialog.getByRole("button", { name: /delete|elimin/i }).last();
    await expect(confirmCta, "confirm must be disabled before a reason is selected").toBeDisabled();

    // ── The vocabulary is the translated seed — never raw dotted keys. ──
    await reasonCombo.click();
    const options = page.getByRole("option");
    await expect(options.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const count = await options.count();
    expect(count, "the seeded reasons vocabulary renders in the combobox").toBeGreaterThanOrEqual(5);
    for (let i = 0; i < count; i++) {
      const text = (await options.nth(i).innerText()).trim();
      expect(text, `option ${i} renders translated copy, never the raw label_key`).not.toMatch(/\./);
      expect(text.length).toBeGreaterThan(0);
    }

    // ── Pick the duplicate reason (locale-flexible match), confirm unlocks. ──
    await options.filter({ hasText: /duplicat/i }).first().click();
    await expect(confirmCta).toBeEnabled();
    await confirmCta.click();
    await expect(dialog).not.toBeVisible();

    // ── The row leaves the live list. ──
    await expect(row).not.toBeVisible();

    // ── DB truth: the record carries the reason as the verbatim label_key. ──
    const db = await getPool().query(
      "SELECT deleted_at, deleted_at_reason FROM crm.customers WHERE uuid = $1",
      [uuid],
    );
    expect(db.rowCount).toBe(1);
    expect(db.rows[0].deleted_at, "the delete landed").not.toBeNull();
    expect(
      db.rows[0].deleted_at_reason,
      "the stored reason is the reason row label_key — verbatim, self-contained history",
    ).toMatch(/\.duplicate$/);

    // ── The column exists hidden-by-default — toggleable, never absent. ──
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    await page.getByTestId("elt-column-selector").first().click();
    const toggle = page.getByTestId("columns-toggle-deleted_at_reason");
    await expect(
      toggle,
      "the reason column is in the selector — hidden-by-default but NEVER absent",
    ).toBeVisible();
    await toggle.click();
    await page.keyboard.press("Escape");

    // ── Deleted view: the badge renders translated copy, never the raw key. ──
    const deletedFilter = page.getByTestId("entity-deletion-filter-deleted");
    await deletedFilter.waitFor({ state: "visible" });
    await deletedFilter.click();
    const deletedRow = page.locator("tr").filter({ hasText: displayName }).first();
    await expect(deletedRow).toBeVisible();
    const badgeCell = deletedRow.locator("td").filter({ hasText: /duplicat/i }).first();
    await expect(
      badgeCell,
      "the deleted row renders the reason as translated badge copy",
    ).toBeVisible();

    await page.getByTestId("entity-deletion-filter-non_deleted").click();
    await cleanup(page, uuid);
  });

  test("the reason column never renders in forms — capture happens only in merged dialogs", async ({ page }) => {
    test.setTimeout(60_000);
    await loginAsTestAdmin(page);

    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();
    await expect(
      page.getByTestId("entity-form-field-deleted_at_reason"),
      "the create form never renders the reason column — no form widget exists by contract",
    ).toHaveCount(0);

    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr[data-row-uuid], tbody tr").first();
    await expect(row).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.dblclick();
    const sheet = page.getByTestId("entity-record-sheet");
    await expect(sheet).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      sheet.getByTestId("entity-form-field-deleted_at_reason"),
      "the record sheet never renders the reason column as an editable field",
    ).toHaveCount(0);
  });

  test("the API double-enforces the pair — reasonless or foreign deletes are validation errors", async ({ page }) => {
    test.setTimeout(60_000);
    await loginAsTestAdmin(page);
    const uuid = await createTempCustomer(page);

    // ── The live version — optimistic concurrency is exact, never assumed. ──
    const vrow = await getPool().query("SELECT version FROM crm.customers WHERE uuid = $1", [uuid]);
    const liveVersion = String(vrow.rows[0]?.version ?? 1);

    // ── Raw DELETE without the reason — the graph mandates it. ──
    const bare = await page.request.delete(`${CRM}/${uuid}`, { params: { version: liveVersion } });
    expect(
      bare.status(),
      "a reasonless delete of a @ReasonOf-bound transition is a coded client error, never a silent write",
    ).toBeGreaterThanOrEqual(400);
    expect(bare.status()).toBeLessThan(500);

    // ── Raw DELETE with an invented reason — outside the matched vocabulary.
    //    The first-class wire is the reasons envelope (bracket notation,
    //    keyed by the source field): `reasons[deleted_at]=<label_key>`. ──
    const foreign = await page.request.delete(`${CRM}/${uuid}`, {
      params: { version: liveVersion, "reasons[deleted_at]": "invented.not.in.the.vocabulary" },
    });
    expect(
      foreign.status(),
      "a foreign reason — outside the matched set — is rejected the same way",
    ).toBeGreaterThanOrEqual(400);

    // ── The row is still alive: nothing wrote. ──
    const db = await getPool().query("SELECT deleted_at FROM crm.customers WHERE uuid = $1", [uuid]);
    expect(db.rows[0]?.deleted_at ?? null, "rejected writes never land").toBeNull();

    // ── The positive case seals the causality: a VALID reason is accepted
    //    through the same wire — foreign rejection is about foreignness,
    //    never about the envelope itself. ──
    const vocab = await getPool().query(
      "SELECT label_key FROM crm.customers_deleted_at_reasons WHERE deleted_at IS NULL ORDER BY sort LIMIT 1",
    );
    const validKey = vocab.rows[0]?.label_key as string;
    expect(validKey, "the seeded vocabulary serves at least one active reason").toBeTruthy();
    const accepted = await page.request.delete(`${CRM}/${uuid}`, {
      params: { version: liveVersion, "reasons[deleted_at]": validKey },
    });
    const acceptedBody = await accepted.text().catch(() => "");
    expect(
      accepted.status(),
      `a valid reason through the reasons envelope is accepted — wire says: ${acceptedBody.slice(0, 300)}`,
    ).toBeLessThan(400);
    const landed = await getPool().query("SELECT deleted_at, deleted_at_reason FROM crm.customers WHERE uuid = $1", [
      uuid,
    ]);
    expect(landed.rows[0]?.deleted_at, "the accepted delete lands").not.toBeNull();
    expect(
      landed.rows[0]?.deleted_at_reason,
      "the reason rides the same write — verbatim label_key, self-contained history",
    ).toBe(validKey);

    await cleanup(page, uuid);
  });

  test("the reason companions are canonical dict entities — meta, list and the settings page", async ({ page }) => {
    test.setTimeout(90_000);
    await loginAsTestAdmin(page);

    for (const entity of ["customer_deleted_at_reasons", "customer_deleted_at_reason_graph"]) {
      const base = `/svc/crm/api/v1/entities/${entity}`;

      const meta = await page.request.get(`${base}/meta`);
      expect(meta.ok(), `${entity} serves /meta — mounted by construction like every dict`).toBeTruthy();
      const metaBody = extJsonParse<{ columns?: unknown[]; dict?: unknown; actions?: Array<{ op?: string }> }>(
        await meta.text(),
      );
      expect(metaBody.columns?.length ?? 0, `${entity} meta carries the column dictionary`).toBeGreaterThan(0);
      expect(metaBody.dict, `${entity} meta carries the dict facet — @Dict by construction`).toBeTruthy();
      expect(
        (metaBody.actions ?? []).some((a) => a.op === "list"),
        `${entity} meta.actions advertises the list op`,
      ).toBeTruthy();

      const list = await page.request.get(`${base}/list?page_size=50`);
      expect(list.ok(), `${entity} serves /list`).toBeTruthy();
      const listBody = extJsonParse<{ rows?: unknown[]; items?: unknown[] }>(await list.text());
      expect((listBody.rows ?? listBody.items ?? []).length, `${entity} serves seeded rows`).toBeGreaterThan(0);
    }

    // ── The settings leaf — a real dict page the user navigates to under
    //    /crm/settings/, the canonical dict placement. ──
    await page.goto("/crm/settings/customers/deleted_at/reasons", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByTestId("entity-dict-page"),
      "the vocabulary companion renders as the canonical dict page under settings",
    ).toBeVisible();
    await expect(
      page.getByTestId("dict-row-drag").first(),
      "the dict page renders its seeded rows",
    ).toBeVisible();
  });

  test("the reasons vocabulary is orphan-protected — deleting every active row is a coded error, zero writes", async ({ page }) => {
    test.setTimeout(60_000);
    await loginAsTestAdmin(page);

    const REASONS = "/svc/crm/api/v1/entities/customer_deleted_at_reasons";
    const list = await page.request.get(`${REASONS}/list?page_size=100`);
    expect(
      list.ok(),
      "the auto-derived reasons vocabulary entity exists and serves its list",
    ).toBeTruthy();
    const body = extJsonParse<{
      rows?: Array<{ uuid: string; version: number }>;
      items?: Array<{ uuid: string; version: number }>;
    }>(await list.text());
    const rows = body.rows ?? body.items ?? [];
    expect(rows.length, "the seeded vocabulary is populated").toBeGreaterThanOrEqual(5);

    // ── Bulk-deleting ALL of them would orphan the active graph path —
    //    the whole batch is rejected, atomically. ──
    const bulk = await page.request.post(`${REASONS}/bulk-delete`, {
      data: { items: rows.map((r) => ({ uuid: r.uuid, version: Number(r.version) })) },
    });
    expect(
      bulk.status(),
      "orphaning the active path is a coded client error — virtual referential integrity",
    ).toBeGreaterThanOrEqual(400);
    expect(bulk.status()).toBeLessThan(500);
    const problem = await bulk
      .text()
      .then((t) => extJsonParse<{ type?: string; detail?: string; internal_code?: string }>(t))
      .catch(() => null);
    expect(
      problem?.internal_code ?? "",
      "the RFC7807 problem carries the ERR14 stable code — consumers branch on the literal, never on prose",
    ).toBe("ERR14");

    // ── Zero writes: every row survived. ──
    const after = await page.request.get(`${REASONS}/list?page_size=100`);
    const afterBody = extJsonParse<{ rows?: unknown[]; items?: unknown[] }>(await after.text());
    expect(
      (afterBody.rows ?? afterBody.items ?? []).length,
      "the batch rejection is atomic — nothing deleted",
    ).toBe(rows.length);
  });
});
