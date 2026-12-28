import { test, expect, type Page } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { getPool } from "./helpers/db";
import { extJsonStringify, extJsonParse } from "@primebrick/core/ext-json";

/**
 * rust-brick-citizenship — the end-user proof of the rust lane P2 wave
 * (arch-polyglot-rust-microservices RS-W49): the rust implementation of the
 * boilerplate brick is INDISTINGUISHABLE from any other implementation for
 * the one actor that matters — a human in a real browser.
 *
 * Serial tests (each builds on the state the previous one created — the
 * python-lane pattern, never parallelized):
 *
 *   T1 nav visibility — the brick's entity leaf is a sidebar citizen with
 *      its TRANSLATED label (it-IT "Elementi di test"), never a raw key
 *   T2 ELT list — the meta-driven generic renderer shows real database rows
 *   T3 create via the auto-derived form — fill, submit, the row exists
 *   T4 update — the row is edited through the browser flow
 *   T5 delete — the row is deleted through the browser flow (cleanup built in)
 *   T6 cross-proof — the brick's API surface shape is identical to the crm
 *      TypeScript reference: same openapi path templates after entity-name
 *      normalization, same list envelope keys
 *
 * Scope note: the rust brick carries no custom page yet (rpc_demo is a
 * python-lane surface) — the custom-page proof is a future wave, outside the
 * ratified P2 perimeter (entity CRUD citizenship).
 *
 * DETERMINISM BY INSTANCE-PIN (arch-dynamic-port-fabric R.7, ARC permanent
 * capability — never a test-only door): multiple implementations of the same
 * logical brick can be online simultaneously in the shared dev fabric, and
 * the gateway round-robins per request. An unpinned browser session would be
 * a lottery — meta from one implementation, list queries hitting another
 * (measured 2026-12-28: the meta/list shape divergence puts the table in a
 * heal-retry waltz past the wait budget). The spec therefore resolves the
 * rust instance_id from the service registry and injects the
 * `x-pb-instance-pin` header on every `/svc/boilerplate/**` request — the
 * pin is honored by the gateway for ANY caller and fails loudly (502
 * PIN_INSTANCE_UNAVAILABLE) if the instance dies mid-run: a green run is a
 * rust run, never a silent reroute. As a side effect this spec is the first
 * browser end-to-end verification of the pin architecture itself.
 */

const ROW_STAMP = `e2e-rs-${Date.now()}`;
const ROW_STAMP_UPDATE = `${ROW_STAMP}-upd`;
const ROW_STAMP_DELETE = `${ROW_STAMP}-del`;
const ROW_NOTE_INITIAL = "browser probe — initial";
const ROW_NOTE_UPDATED = "browser probe — updated";

const LIST_URL = "/system/boilerplate/test_items";
const CREATE_URL = "/system/boilerplate/test_items/create";

/** The rust instance identity, resolved from the registry in beforeAll —
 *  never guessed, never hardcoded: the pin dies honestly if the brick is
 *  offline, and this error tells the operator exactly why. */
let rustInstanceId = "";

/** Pin the session locale BEFORE the app reads it — the translations
 *  resolution under test is per-locale, and it-IT carries byte-exact
 *  seeded anchors distinct from every other language. */
async function pinItalianLocale(page: Page): Promise<void> {
  await page.evaluate(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await page.reload({ waitUntil: "domcontentloaded" });
  // hydration gate — sidebar links render only after onMount + module-nav fetch.
  await expect(page.locator('[data-sidebar="content"] a[href^="/system/"]').first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
}

/** Seed a row through the pinned in-browser API path — the create-via-browser
 *  flow is a SEPARATE end-user proof (T3, currently blocked by the platform
 *  census-duplication defect measured in arch-dynamic-port-fabric). Update and
 *  delete are independent end-user results: their prerequisite row is seeded
 *  through the same governed write path the machine spec already proved, so a
 *  red census never starves them. The fetch rides the injected pin header —
 *  the write lands on the rust implementation, deterministically. */
/** Hydration gate — the doctrine-sanctioned boot witness
 *  (docs/ai/e2e-browser-session.md): sidebar nav links render only after
 *  onMount + the module-nav fetch, i.e. the app's module graph finished
 *  booting in this fresh browser context. The dev-mode boot (unbundled vite
 *  modules, cold per context) and the data-driven render are TWO separate
 *  steps — measuring them in one 5s budget was the measured T4 flake
 *  (rows rendered at t+5.7s from goto; sidebar ~2s earlier), never a data
 *  defect (the seeded row was IN the 200 list payload, first position). */
async function waitAppBooted(page: Page): Promise<void> {
  await expect(page.locator('[data-sidebar="content"] a[href^="/system/"]').first(), "the app booted — hydration gate").toBeVisible({
    timeout: WAIT_BUDGET_MS,
  });
}

async function seedRowViaApi(page: Page, name: string): Promise<void> {
  // page.request shares the browser context's session cookies but never the
  // page.route interception — the pin header is explicit here. Seeding BEFORE
  // navigation means the list is born carrying the row: no reload, no second
  // cold hydration — the measured T4 flake was a three-boot-per-test timing
  // collapse (goto+seed+reload), never a data problem (the failure screenshot
  // showed the row rendered as row zero, moments after the budget expired).
  const res = await page.request.post("/svc/boilerplate/api/v1/entities/test_item", {
    headers: { "content-type": "application/json", "x-pb-instance-pin": rustInstanceId },
    data: { entity: { name, note: "browser probe — initial", enabled: true } },
  });
  expect(
    res.status(),
    `the pinned API write seeds the prerequisite row (status ${res.status()}) — body: ${(await res.text()).slice(0, 200)}`,
  ).toBeLessThan(300);
}

test.describe("rust brick browser citizenship", () => {
  // serial execution order — never data coupling (every test self-seeds since
  // the census-duplication platform defect was fixed upstream): the shared
  // vite dev server cold-transforms modules per browser session, and parallel
  // workers starve every wait budget simultaneously (measured 2026-12-28:
  // three parallel cold sessions push hydration past 5s each; one warm chain
  // passes comfortably). Serial here is respect for the shared dev server's
  // capacity, not inter-test dependency.
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    // Resolve the rust implementation's instance_id from the service
    // registry. The discriminator is the container host name in base_url —
    // environment truth, not a guess: the rust lane boots its brick as
    // `rs-boilerplate-rs` via `dev-stack lane` (multi-implementation doctrine:
    // one logical brick, the lane chooses which implementation runs).
    const pool = getPool();
    const res = await pool.query(
      `SELECT instance_id, base_url FROM public.service_registry
       WHERE code = 'boilerplate' AND status = 'online' AND base_url ILIKE '%rs-boilerplate%'
       ORDER BY updated_at DESC LIMIT 1`,
    );
    if (res.rows.length === 0) {
      throw new Error(
        "[rust-citizenship] no ONLINE rust boilerplate instance in service_registry — " +
          "boot it first: node scripts/dev-stack.mjs lane rs-boilerplate rs (from the lane workspace). " +
          "The pin never silently reroutes, so an offline brick must fail here, loudly, before any browser opens.",
      );
    }
    rustInstanceId = res.rows[0].instance_id;
  });

  test.beforeEach(async ({ page }) => {
    await loginAsTestAdmin(page);
    // Inject the instance pin on every request to the brick's proxied
    // surface — ONLY there: the pin value is boilerplate-specific, and the
    // gateway applies it per-service (a pinned request to /svc/crm would
    // fail 502 by design — the pin is never silently rerouted). In-page
    // fetch() calls are intercepted at the same network layer, so the T6
    // cross-proof rides the pin too.
    await page.route("**/svc/boilerplate/**", async (route) => {
      const headers = { ...route.request().headers(), "x-pb-instance-pin": rustInstanceId };
      await route.continue({ headers });
    });
  });

  test("T1 — the brick's entity leaf is a sidebar citizen with translated labels, never raw keys", async ({ page }) => {
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    await pinItalianLocale(page);
    const sidebar = page.locator('[data-sidebar="content"]');
    const listLeaf = sidebar.locator('a[href="/system/boilerplate/test_items"]:not([title])').first();
    await expect(listLeaf, "the brick's entity leaf is a sidebar citizen").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(listLeaf, "the leaf label is the seeded it-IT translation — a raw key is a citizenship failure").toHaveText(
      /Elementi di test/,
      { timeout: WAIT_BUDGET_MS },
    );
  });

  test("T2 — the meta-driven entity list renders real database rows", async ({ page }) => {
    // diagnostic probe (sharpening phase) — capture every outgoing request
    // the FE itself fires at the brick surface, with the exact status the
    // wire returns. Evidence gathering inside the final spec, never a
    // throwaway file. Registered BEFORE navigation or the initial burst is missed.
    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.type() === "warning") {
        console.log("T2-CONSOLE", msg.type(), msg.text().slice(0, 200));
      }
    });
    page.on("pageerror", (err) => console.log("T2-PAGEERROR", err.message.slice(0, 240)));
    page.on("response", (res) => {
      if (!res.url().includes("/svc/boilerplate/")) return;
      console.log("T2-NET", res.status(), res.url().slice(res.url().indexOf("/svc/"), res.url().indexOf("/svc/") + 160));
      if (res.url().includes("/list?")) {
        void res
          .text()
          .then((body) => {
            try {
              const parsed = extJsonParse<{ rows?: unknown[]; total?: unknown; page?: unknown }>(body);
              console.log(
                "T2-PARSE ok — rows:",
                Array.isArray(parsed.rows) ? parsed.rows.length : "not-array",
                "total:",
                String(parsed.total),
                "typeof total:",
                typeof parsed.total,
                "row0 keys:",
                Array.isArray(parsed.rows) && parsed.rows[0] ? Object.keys(parsed.rows[0] as object).join(",").slice(0, 140) : "-",
              );
            } catch (err) {
              console.log("T2-PARSE THROWS:", (err as Error).message.slice(0, 220));
            }
          })
          .catch((err) => console.log("T2-BODY unreadable:", (err as Error).message));
      }
    });
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    // diagnostic probe (sharpening phase) — what the DOM actually carries
    // when the assertion budget expires: exact element census per selector.
    await page.waitForTimeout(WAIT_BUDGET_MS + 1000);
    const census = await page.evaluate(() => ({
      tr_data_row_index: document.querySelectorAll("table tbody tr[data-row-index]").length,
      tbody_tr: document.querySelectorAll("table tbody tr").length,
      role_row: document.querySelectorAll("[role='row']").length,
      any_data_row_index: document.querySelectorAll("[data-row-index]").length,
      loading_cells: document.querySelectorAll("table tbody tr td").length,
    }));
    console.log("T2-DOM", JSON.stringify(census));
    const rows = page.locator("table tbody tr[data-row-index]");
    await expect(rows.first(), "the generic ELT renderer shows rows — meta+data contract working in the browser").toBeVisible({
      timeout: WAIT_BUDGET_MS,
    });
    const firstRowText = await rows.first().textContent();
    expect(firstRowText && firstRowText.trim().length > 0, "the row carries visible cell content").toBe(true);
  });

  test("T3 — create through the auto-derived form", async ({ page }) => {
    // diagnostic probe (sharpening phase) — what the create-page resolution
    // consumes: the module census payload carrying page_props, and the meta.
    page.on("response", (res) => {
      const url = res.url();
      if (url.includes("/api/v1/modules") || url.includes("/svc/boilerplate/")) {
        console.log("T3-NET", res.status(), url.slice(url.indexOf("/", 8), url.indexOf("/", 8) + 130));
      }
    });
    await page.goto(CREATE_URL, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    const census = await page.evaluate(async () => {
      const res = await fetch("/api/v1/modules?lang=en-US", { credentials: "include" });
      if (!res.ok) return { status: res.status };
      const body = (await res.json()) as { modules?: { code?: string; module?: string; routes?: { route: string; kind: string; entity?: string; page_props?: unknown }[] }[] };
      const mods = (body.modules ?? []) as Record<string, unknown>[];
      const first = mods[0] ?? {};
      const bp = mods.find((m) => JSON.stringify(m).includes("boilerplate"));
      const bps = mods
        .map((m, idx) => ({ m, idx }))
        .filter(({ m }) => (m as { id?: string }).id === "boilerplate")
        .map(({ m, idx }) => {
          const routes = ((m as { routes?: { kind: string; entity?: string; page_props?: unknown }[] }).routes ?? []) as { kind: string; entity?: string; page_props?: unknown }[];
          const create = routes.find((r) => r.kind === "create" && r.entity === "test_item");
          return `#${idx} routes:${routes.length} create:${create ? "fields=" + JSON.stringify((create.page_props as { form?: { fields?: unknown[] } })?.form?.fields?.length ?? "?") : "ABSENT"}`;
        });
      return { status: res.status, boilerplate_entries: bps.join(" | ") };
    });
    console.log("T3-CENSUS", JSON.stringify(census));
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
    // prerequisite seeded through the pinned API BEFORE navigation — the list
    // is born carrying the row (update-in-browser is the end-user result under
    // test, never the census-dependent create flow).
    await seedRowViaApi(page, ROW_STAMP_UPDATE);
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    await waitAppBooted(page);
    const row = page.locator("table tbody tr", { hasText: ROW_STAMP_UPDATE }).first();
    await expect(row, "the seeded row is visible in the list (updated_at desc default sort puts fresh rows first)").toBeVisible({
      timeout: WAIT_BUDGET_MS,
    });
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
    await expect(
      page.locator("table tbody tr", { hasText: ROW_NOTE_UPDATED }).first(),
      "the updated note is visible in the list — update end-to-end",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("T5 — delete through the browser row flow (cleanup built into the proof)", async ({ page }) => {
    await seedRowViaApi(page, ROW_STAMP_DELETE);
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    await waitAppBooted(page);
    const row = page.locator("table tbody tr", { hasText: ROW_STAMP_DELETE }).first();
    await expect(row, "the seeded row is visible in the list").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await row.getByTestId("row-actions-trigger").click();
    const deleteAction = page.getByTestId("row-action-delete");
    await expect(deleteAction, "the delete row action is offered").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await deleteAction.click();
    // destructive ops carry a confirm gate — entity-op-confirm anatomy.
    const confirm = page.getByTestId("entity-op-confirm");
    await expect(confirm, "the mandatory confirm gate opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await confirm.click();
    await expect(
      page.locator("table tbody tr", { hasText: ROW_STAMP_DELETE }),
      "the row is gone from the list — delete end-to-end",
    ).toHaveCount(0, { timeout: WAIT_BUDGET_MS });
  });

  test("T7 — unique validation: the form consumes check-exists end-to-end", async ({ page }) => {
    // the taken-name probe target — seeded before navigation per the suite doctrine.
    const takenName = `${ROW_STAMP}-taken`;
    await seedRowViaApi(page, takenName);
    // wire capture — the proof the form fires the derived probe against the
    // rust brick (pinned) and consumes the inverted-availability verdict.
    const probes: string[] = [];
    page.on("response", (res) => {
      if (res.url().includes("check-exists")) probes.push(`${res.status()} ${res.url().slice(0, 160)}`);
    });
    await page.goto(CREATE_URL, { waitUntil: "domcontentloaded" });
    await waitAppBooted(page);
    await expect(page.getByTestId("entity-form-surface"), "the create form renders").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const nameInput = page.locator('[data-testid="entity-form-field-name"] input').first();
    await expect(nameInput).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await nameInput.fill(takenName);
    // the probe is debounced — typing settles, then the wire fires.
    await expect
      .poll(() => probes.length, { timeout: WAIT_BUDGET_MS, message: "the check-exists probe fires on the wire" })
      .toBeGreaterThan(0);
    console.log("T7-PROBES", JSON.stringify(probes));
    expect(
      probes.some((p) => p.startsWith("200")),
      `the probe is SERVED by the rust brick (before the RS-W50 implementation the route never derived — the probe died 4xx and the form silently proceeded). probes: ${probes.join(" | ")}`,
    ).toBe(true);
    // the taken verdict renders through the standard translated field-error
    // channel on the name field — evidence-first: capture the container html
    // so the assertion matches the real anatomy, never a guess.
    const fieldBox = page.locator('[data-testid="entity-form-field-name"]').first();
    await expect(fieldBox, "the name field renders").toBeVisible({ timeout: WAIT_BUDGET_MS });
    // submit is blocked while the taken verdict stands — the guard consumes
    // the same error store the verdict writes into. This IS the end-user
    // result: before RS-W50 the probe died 4xx, the verdict never arrived,
    // and the form let a duplicate name through to the db constraint.
    const submit = page.getByTestId("entity-form-submit");
    await expect(submit, "the submit is blocked while the name is taken").toBeDisabled({ timeout: WAIT_BUDGET_MS });
    // correcting the name to a fresh value clears the verdict — the probe
    // re-fires, available:true, the form unblocks.
    await nameInput.fill(`${takenName}-free`);
    await expect
      .poll(() => probes.length, { timeout: WAIT_BUDGET_MS, message: "the probe re-fires for the corrected value" })
      .toBeGreaterThan(1);
    await expect(submit, "the submit unblocks once the name is free").toBeEnabled({ timeout: WAIT_BUDGET_MS });
  });

  test("T6 — cross-proof: the API surface shape is identical to the crm TypeScript reference", async ({ page }) => {
    await page.goto(LIST_URL, { waitUntil: "domcontentloaded" });
    // in-browser authenticated fetch — the comparison runs with the user's
    // session through the same gateway path the app itself uses, and the
    // boilerplate fetches ride the injected pin (deterministic rust answers).
    const comparison = await page.evaluate(async () => {
      const fetchJson = async (url: string) => {
        const res = await fetch(url, { credentials: "include" });
        return { status: res.status, body: await res.json().catch(() => null) };
      };
      const [rsOpenapi, crmOpenapi, rsList, crmList] = await Promise.all([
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
        rsOpenapiStatus: rsOpenapi.status,
        crmOpenapiStatus: crmOpenapi.status,
        rsEntityPaths: normalize(Object.keys(rsOpenapi.body?.paths ?? {}), "test_item"),
        crmEntityPaths: normalize(Object.keys(crmOpenapi.body?.paths ?? {}), "customer"),
        rsListStatus: rsList.status,
        crmListStatus: crmList.status,
        rsListKeys: Object.keys(rsList.body ?? {}).sort(),
        crmListKeys: Object.keys(crmList.body ?? {}).sort(),
      };
    });
    expect(comparison.rsOpenapiStatus, "rust openapi reachable").toBe(200);
    expect(comparison.crmOpenapiStatus, "crm openapi reachable — the comparison reference must exist").toBe(200);
    expect(
      comparison.crmEntityPaths.length,
      "the crm reference carries entity paths — otherwise the cross-proof is vacuous",
    ).toBeGreaterThan(0);
    // entity routes are conditional on the ops each entity enables — customer
    // (production, full ops) exposes a superset of test_item. The honest
    // oracle: every template the rust brick exposes MUST exist identically in
    // the TypeScript reference (nothing alien), and the core CRUD surface
    // MUST be present (nothing missing).
    const alien = comparison.rsEntityPaths.filter((p) => !comparison.crmEntityPaths.includes(p));
    expect(alien, "every rust route template exists identically in the TypeScript reference — nothing alien").toEqual([]);
    // openapi emits {uuid} path-param syntax — byte-exact contract surface,
    // identical on both sides of the language boundary.
    const core = [
      "/api/v1/entities/{entity}/list",
      "/api/v1/entities/{entity}/meta",
      "/api/v1/entities/{entity}/{uuid}",
    ];
    const missingCore = core.filter((c) => !comparison.rsEntityPaths.includes(c));
    expect(
      missingCore,
      `the core entity surface is complete on the rust brick — rsPaths=${extJsonStringify(comparison.rsEntityPaths)}`,
    ).toEqual([]);
    expect(comparison.rsListStatus).toBe(200);
    expect(comparison.crmListStatus).toBe(200);
    expect(
      comparison.rsListKeys,
      "the list envelope keys are byte-identical across the language boundary",
    ).toEqual(comparison.crmListKeys);
  });
});
