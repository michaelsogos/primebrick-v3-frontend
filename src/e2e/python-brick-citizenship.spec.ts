import { test, expect, type Page } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { extJsonStringify } from "@primebrick/core/ext-json";

/**
 * python-brick-citizenship — W3.4, the final end-user proof of the polyglot
 * program (arch-polyglot-python-microservices §13.65 design, invariant):
 * the python brick is INDISTINGUISHABLE from a TypeScript brick for the one
 * actor that matters — a human in a real browser.
 *
 * Seven serial tests (serial because each builds on the state the previous
 * one created — design ratified, never parallelized):
 *
 *   T1 nav visibility — the brick appears in the launcher sidebar with its
 *      TRANSLATED label (it-IT "Elementi di test"), never a raw key
 *   T2 ELT list — the meta-driven generic renderer shows real database rows
 *   T3 create via the auto-derived form — fill, submit, the row exists
 *   T4 update — the row is edited through the browser flow
 *   T5 delete — the row is deleted through the browser flow (cleanup built in)
 *   T6 custom page RPC — the remote chunk mounts (integrity-verified), the
 *      page invokes its demo RPCs and renders honest data + the RFC-7807
 *      error surface as content
 *   T7 cross-proof — the brick's API surface shape is identical to the crm
 *      TypeScript reference: same openapi path templates after entity-name
 *      normalization, same list envelope keys — indistinguishability as fact
 *
 * Locale doctrine: pinned it-IT so the translation resolution is asserted
 * byte-exact on the seeded anchors (a raw-key fallback can never pass silently).
 */

const ROW_STAMP = `e2e-py-${Date.now()}`;
const ROW_NOTE_INITIAL = "browser probe — initial";
const ROW_NOTE_UPDATED = "browser probe — updated";

const LIST_URL = "/system/boilerplate/test_items";
const CREATE_URL = "/system/boilerplate/test_items/create";
const CUSTOM_PAGE_URL = "/system/boilerplate/rpc_demo";

/** Pin the session locale BEFORE the app reads it — the translations
 *  resolution under test is per-locale, and it-IT carries byte-exact
 *  seeded anchors distinct from every other language. */
async function pinItalianLocale(page: Page): Promise<void> {
  await page.evaluate(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await page.reload({ waitUntil: "domcontentloaded" });
  // hydration gate — sidebar links render only after onMount + module-nav fetch.
  await expect(page.locator('[data-sidebar="content"] a[href^="/system/"]').first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
}

test.describe("W3.4 — python brick browser citizenship", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(async ({ page }) => {
    await loginAsTestAdmin(page);
  });

  test("T1 — the brick appears in the launcher sidebar with translated labels, never raw keys", async ({ page }) => {
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    await pinItalianLocale(page);
    const sidebar = page.locator('[data-sidebar="content"]');
    const listLeaf = sidebar.locator('a[href="/system/boilerplate/test_items"]:not([title])').first();
    await expect(listLeaf, "the brick's entity leaf is a sidebar citizen").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(listLeaf, "the leaf label is the seeded it-IT translation — a raw key is a citizenship failure").toHaveText(
      /Elementi di test/,
      { timeout: WAIT_BUDGET_MS },
    );
    const demoLeaf = sidebar.locator('a[href="/system/boilerplate/rpc_demo"]:not([title])').first();
    await expect(demoLeaf, "the custom-page leaf is enrolled in the same tree").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(demoLeaf).toHaveText(/Demo RPC/, { timeout: WAIT_BUDGET_MS });
  });

  test("T2 — the meta-driven entity list renders real database rows", async ({ page }) => {
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    const rows = page.locator("table tbody tr[data-row-index]");
    await expect(rows.first(), "the generic ELT renderer shows rows — meta+data contract working in the browser").toBeVisible({
      timeout: WAIT_BUDGET_MS,
    });
    const firstRowText = await rows.first().textContent();
    expect(firstRowText && firstRowText.trim().length > 0, "the row carries visible cell content").toBe(true);
  });

  test("T3 — create through the auto-derived form", async ({ page }) => {
    await page.goto(CREATE_URL, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface"), "the auto-derived create form renders").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const nameInput = page.locator('[data-testid="entity-form-field-name"] input').first();
    const noteInput = page.locator('[data-testid="entity-form-field-note"] :is(input, textarea)').first();
    await expect(nameInput).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await nameInput.fill(ROW_STAMP);
    await noteInput.fill(ROW_NOTE_INITIAL);
    await page.getByTestId("entity-form-submit").click();
    // after submit the host returns to the list — the created row must be
    // visible there.
    await expect(page).toHaveURL(/\/system\/boilerplate\/test_items/, { timeout: WAIT_BUDGET_MS });
    const rows = page.locator("table tbody tr[data-row-index]");
    await expect(rows.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.locator("table tbody tr", { hasText: ROW_STAMP }).first(),
      "the created row is visible in the list — create end-to-end through the browser",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("T4 — update through the browser row flow", async ({ page }) => {
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    const row = page.locator("table tbody tr", { hasText: ROW_STAMP }).first();
    await expect(row, "the T3 row exists").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.getByTestId("row-actions-trigger").click();
    const editAction = page.getByTestId("row-action-edit");
    await expect(editAction, "the edit row action is offered").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await editAction.click();
    // edit opens the form archetype: the form surface must render with the row loaded.
    const formSurface = page.getByTestId("entity-form-surface");
    await expect(formSurface, "the edit form renders").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const noteInput = page.locator('[data-testid="entity-form-field-note"] :is(input, textarea)').first();
    await expect(noteInput).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await noteInput.fill(ROW_NOTE_UPDATED);
    await page.getByTestId("entity-form-submit").click();
    await expect(page).toHaveURL(/\/system\/boilerplate\/test_items/, { timeout: WAIT_BUDGET_MS });
    await expect(
      page.locator("table tbody tr", { hasText: ROW_NOTE_UPDATED }).first(),
      "the updated note is visible in the list — update end-to-end",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("T5 — delete through the browser row flow (cleanup built into the proof)", async ({ page }) => {
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    const row = page.locator("table tbody tr", { hasText: ROW_STAMP }).first();
    await expect(row, "the row survives until this test").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.getByTestId("row-actions-trigger").click();
    const deleteAction = page.getByTestId("row-action-delete");
    await expect(deleteAction, "the delete row action is offered").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await deleteAction.click();
    // destructive ops carry a confirm gate — entity-op-confirm anatomy.
    const confirm = page.getByTestId("entity-op-confirm");
    await expect(confirm, "the mandatory confirm gate opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await confirm.click();
    await expect(
      page.locator("table tbody tr", { hasText: ROW_STAMP }),
      "the row is gone from the list — delete end-to-end",
    ).toHaveCount(0, { timeout: WAIT_BUDGET_MS });
  });

  test("T6 — the custom page mounts and exercises the RPC demo channel", async ({ page }) => {
    await page.goto(CUSTOM_PAGE_URL, { waitUntil: "domcontentloaded" });
    await pinItalianLocale(page);
    // the remote chunk is integrity-verified by the host BEFORE import — a
    // mounted page IS the proof the sha256 sibling matched the bytes.
    const root = page.getByTestId("rpc-demo-page");
    await expect(root, "the remote page chunk mounts — mountPage contract honored").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(root.locator("h2"), "the page title resolves translated, never the raw key").toHaveText(
      /Demo RPC — pagina personalizzata del modulo/,
      { timeout: WAIT_BUDGET_MS },
    );

    // server-info roundtrip — honest data from the brick through the gateway.
    await page.getByTestId("server-info-invoke").click();
    const infoResult = page.getByTestId("server-info-result");
    await expect(infoResult).toContainText("service: boilerplate", { timeout: WAIT_BUDGET_MS });
    await expect(infoResult).toContainText("version:", { timeout: WAIT_BUDGET_MS });

    // real DB stats — a non-negative integer count.
    await page.getByTestId("stats-invoke").click();
    const statsResult = page.getByTestId("stats-result");
    await expect(statsResult).toContainText(/test_items count: \d+/, { timeout: WAIT_BUDGET_MS });

    // the RFC-7807 business error renders as content — never a crashed page.
    await page.getByTestId("guarded-error-invoke").click();
    const errorResult = page.getByTestId("guarded-error-result");
    await expect(errorResult).toContainText(/HTTP 4\d\d/, { timeout: WAIT_BUDGET_MS });
    await expect(errorResult).toContainText("internal_code:", { timeout: WAIT_BUDGET_MS });
  });

  test("T7 — cross-proof: the API surface shape is identical to the crm TypeScript reference", async ({ page }) => {
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    // in-browser authenticated fetch — the comparison runs with the user's
    // session through the same gateway path the app itself uses.
    const comparison = await page.evaluate(async () => {
      const fetchJson = async (url: string) => {
        const res = await fetch(url, { credentials: "include" });
        return { status: res.status, body: await res.json().catch(() => null) };
      };
      const [pyOpenapi, crmOpenapi, pyList, crmList] = await Promise.all([
        fetchJson("/svc/boilerplate/api/v1/openapi.json"),
        fetchJson("/svc/crm/api/v1/openapi.json"),
        fetchJson("/svc/boilerplate/api/v1/entities/test_item/list?page=1&page_size=1"),
        fetchJson("/svc/crm/api/v1/entities/customer/list?page=1&page_size=1"),
      ]);
      // exact entity-segment match — crm hosts sibling entities whose names
      // share the prefix (customer_account, customer_contact, ...); a loose
      // includes() would contaminate the comparison surface.
      const normalize = (paths: string[], entity: string) =>
        paths
          .filter((p) => new RegExp(`/entities/${entity}(/|$)`).test(p))
          .map((p) => p.replace(`/entities/${entity}`, "/entities/{entity}"))
          .sort();
      return {
        pyOpenapiStatus: pyOpenapi.status,
        crmOpenapiStatus: crmOpenapi.status,
        pyEntityPaths: normalize(Object.keys(pyOpenapi.body?.paths ?? {}), "test_item"),
        crmEntityPaths: normalize(Object.keys(crmOpenapi.body?.paths ?? {}), "customer"),
        pyListStatus: pyList.status,
        crmListStatus: crmList.status,
        pyListKeys: Object.keys(pyList.body ?? {}).sort(),
        crmListKeys: Object.keys(crmList.body ?? {}).sort(),
      };
    });
    expect(comparison.pyOpenapiStatus, "python openapi reachable").toBe(200);
    expect(comparison.crmOpenapiStatus, "crm openapi reachable — the comparison reference must exist").toBe(200);
    expect(
      comparison.crmEntityPaths.length,
      "the crm reference carries entity paths — otherwise the cross-proof is vacuous",
    ).toBeGreaterThan(0);
    // entity routes are conditional on the ops each entity enables — customer
    // (production, full ops) exposes a superset of test_item (export/purge
    // disabled by design). The honest oracle: every template the python brick
    // exposes MUST exist identically in the TypeScript reference (nothing
    // alien), and the core CRUD surface MUST be present (nothing missing).
    const alien = comparison.pyEntityPaths.filter((p) => !comparison.crmEntityPaths.includes(p));
    expect(alien, "every python route template exists identically in the TypeScript reference — nothing alien").toEqual([]);
    // openapi emits {uuid} path-param syntax — byte-exact contract surface,
    // identical on both sides of the language boundary.
    const core = [
      "/api/v1/entities/{entity}/list",
      "/api/v1/entities/{entity}/meta",
      "/api/v1/entities/{entity}/{uuid}",
    ];
    const missingCore = core.filter((c) => !comparison.pyEntityPaths.includes(c));
    expect(
      missingCore,
      `the core entity surface is complete on the python brick — pyPaths=${extJsonStringify(comparison.pyEntityPaths)}`,
    ).toEqual([]);
    expect(comparison.pyListStatus).toBe(200);
    expect(comparison.crmListStatus).toBe(200);
    expect(
      comparison.pyListKeys,
      "the list envelope keys are byte-identical across the language boundary",
    ).toEqual(comparison.crmListKeys);
  });
});
