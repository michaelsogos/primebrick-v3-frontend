import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";
import { test, expect, type Page, type Locator } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.configure({ mode: "serial" });

/* Nav virtual groups cascade — final persistent end-user contract.
 * Parent plan: ai-plans/feature-nav-virtual-groups-redesign.md Part C.
 * RED expectation: the current flat/root-module/sibling implementation cannot
 * render the recursive virtual-group anatomy asserted here. */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
});

function launcherRows(page: Page, col: number): Locator {
  return page.getByTestId("app-launcher-panel").locator(`[data-launcher-col="${col}"] [data-launcher-row]`);
}

async function rowTexts(rows: Locator): Promise<string[]> {
  const out: string[] = [];
  for (const row of await rows.all()) out.push(((await row.textContent()) ?? "").trim());
  return out;
}

async function waitHydrated(page: Page, href: string): Promise<void> {
  await expect(page.locator(`[data-sidebar="sidebar"] a[href="${href}"]`).first(), "sidebar hydration gate").toBeVisible({ timeout: WAIT_BUDGET_MS });
}

async function openLauncher(page: Page): Promise<Locator> {
  await page.getByTestId("app-launcher-trigger").click();
  const panel = page.getByTestId("app-launcher-panel");
  await expect(panel, "launcher panel opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
  return panel;
}

async function putFavoritePages(page: Page, routes: string[]): Promise<void> {
  // The wire codec is ext-json — serialization happens in the test realm,
  // the browser context only carries the encoded string across.
  const body = extJsonStringify({ value: routes });
  const result = await page.evaluate(async (payload) => {
    const res = await fetch("/api/v1/auth/me/preferences/favorite_pages", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: payload,
    });
    return { ok: res.ok, status: res.status, body: await res.text() };
  }, body);
  expect(result.ok, `favorite_pages PUT failed: ${result.status} ${result.body}`).toBeTruthy();
}

async function deleteFavoritePages(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await fetch("/api/v1/auth/me/preferences/favorite_pages", { method: "DELETE" });
  });
}

async function serverFavoritePages(page: Page): Promise<string[]> {
  const raw = await page.evaluate(async () => {
    const res = await fetch("/api/v1/auth/me/preferences");
    return res.text();
  });
  const body = extJsonParse(raw) as { preferences?: { favorite_pages?: unknown } };
  const value = body.preferences?.favorite_pages;
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

test("launcher header always occupies two lines when the previewed path has no href", async ({ page }) => {
  await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/crm/customers");
  await openLauncher(page);

  const header = page.getByTestId("app-launcher-path");
  await expect(header, "launcher path header is visible").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const heightOf = () => header.evaluate((el) => (el as HTMLElement).offsetHeight);
  const initialHeight = await heightOf();

  const favoritesRoot = launcherRows(page, 0).filter({ hasText: "Preferiti" }).first();
  await favoritesRoot.hover();
  await expect(header, "favorites preview owns the first header line").toContainText("Preferiti", { timeout: WAIT_BUDGET_MS });

  const hoverHeight = await heightOf();
  expect(hoverHeight, "empty mono href must not collapse the second header line").toBe(initialHeight);
  const monoLineHeight = await header.locator("div").nth(1).evaluate((el) => (el as HTMLElement).offsetHeight);
  expect(monoLineHeight, "mono path line reserves its row even when visually empty").toBeGreaterThan(0);

  await test.info().attach("launcher-header-two-line-measurements", {
    body: extJsonStringify({ initial_height_px: initialHeight, empty_href_hover_height_px: hoverHeight, mono_line_height_px: monoLineHeight }),
    contentType: "application/json",
  });
  await test.info().attach("launcher-header-empty-href-visual-evidence", {
    body: await header.screenshot(),
    contentType: "image/png",
  });
});

test("CRM virtual groups replace the duplicated CRM module bucket", async ({ page }) => {
  await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/crm/customers");
  await openLauncher(page);

  const roots = launcherRows(page, 0);
  await expect(roots.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const rootLabels = await rowTexts(roots);
  expect(rootLabels.filter((x) => x.includes("CRM")).length, "CRM appears once as root").toBe(1);
  expect(rootLabels[0], "Preferiti is always the first root").toContain("Preferiti");
  expect(rootLabels[rootLabels.length - 1], "System is always the last root").toContain("Sistema");

  await roots.filter({ hasText: "CRM" }).first().click();
  const groups = launcherRows(page, 1);
  await expect(groups.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const groupLabels = await rowTexts(groups);

  expect(groupLabels, "no CRM › CRM duplication").not.toContain("CRM");
  expect(groupLabels.slice(0, 3)).toEqual(["Gestione Clienti", "Gestione Contatti", "Gestione Indirizzi"]);
  expect(groupLabels[groupLabels.length - 1], "settings remains last inside CRM").toContain("Impostazioni");
  expect(groupLabels, "CRM authors its default operational bucket; generic fallback is absent").not.toContain("Area operativa");

  await groups.filter({ hasText: "Gestione Clienti" }).first().click();
  const leaves = launcherRows(page, 2);
  await expect(leaves.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const leafLabels = await rowTexts(leaves);
  expect(leafLabels[0], "create precedes list inside Gestione Clienti").toContain("Nuovo Cliente");
  expect(leafLabels[1], "list follows create inside Gestione Clienti").toContain("Elenco Clienti");
  expect(leafLabels.join("\n"), "unassigned operational leaves remain in the renamed default bucket").toContain("Elenco Account cliente");
  await test.info().attach("launcher-elenco-clienti-visual-evidence", {
    body: await page.getByTestId("app-launcher-panel").screenshot(),
    contentType: "image/png",
  });
});

test("launcher opens on the current recursive path inside an adaptive three-column viewport", async ({ page }) => {
  await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/crm/customers");
  await openLauncher(page);

  await expect(launcherRows(page, 1).first(), "root children column is populated on open").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(launcherRows(page, 2).filter({ hasText: "Elenco Clienti" }).first(), "current leaf column is populated before any hover").toBeVisible({ timeout: WAIT_BUDGET_MS });

  const groups = launcherRows(page, 1);
  for (const label of ["Gestione Clienti", "Gestione Contatti", "Gestione Indirizzi"]) {
    const row = groups.filter({ hasText: label }).first();
    await expect(row).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const metrics = await row.locator("span").first().evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth }));
    expect(metrics.scroll, `${label} label is not truncated`).toBeLessThanOrEqual(metrics.client + 1);
  }

  await expect(groups.filter({ hasText: "Gestione Clienti" }).first().locator("svg.lucide-users-round"), "customer management inherits the customers glyph").toHaveCount(1, { timeout: WAIT_BUDGET_MS });
  await expect(groups.filter({ hasText: "Gestione Contatti" }).first().locator("svg.lucide-box"), "unadorned contact group uses the box convention").toHaveCount(1, { timeout: WAIT_BUDGET_MS });
  await expect(groups.filter({ hasText: "Gestione Indirizzi" }).first().locator("svg.lucide-box"), "unadorned address group uses the box convention").toHaveCount(1, { timeout: WAIT_BUDGET_MS });

  const contacts = groups.filter({ hasText: "Gestione Contatti" }).first();
  await contacts.hover();
  await expect(contacts, "hover alone never selects a sibling group").not.toHaveAttribute("aria-selected", "true");
  await expect(launcherRows(page, 2).filter({ hasText: "Elenco Contatti" }), "hover alone never replaces the current child column").toHaveCount(0);
  await contacts.click();
  await expect(contacts, "click selects the sibling group").toHaveAttribute("aria-selected", "true");

  const geometry = await page.evaluate(() => {
    const firstCol = document.querySelector('[data-launcher-col="0"]');
    const viewport = firstCol?.parentElement;
    const cols = [...document.querySelectorAll('[data-launcher-col]')].map((el) => el.getBoundingClientRect().width);
    return {
      vw: window.innerWidth,
      viewport: viewport?.getBoundingClientRect().width ?? 0,
      cols,
    };
  });
  for (const width of geometry.cols) expect(width, "each column is capped near 25vw").toBeLessThanOrEqual(geometry.vw * 0.25 + 1);
  expect(geometry.viewport, "columns viewport is capped near 75vw").toBeLessThanOrEqual(geometry.vw * 0.75 + 1);

  await page.goto("/crm/settings/customer_types", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/crm/settings/customer_types");
  await openLauncher(page);
  await expect(launcherRows(page, 3).filter({ hasText: "Tipi cliente" }).first(), "current deep leaf is visible on open").toBeVisible({ timeout: WAIT_BUDGET_MS });

  // Inter Variable is gate-loaded before ANY render (app.html clamp + boot
  // release), so the first rendered frame IS the final frame — a single-shot
  // measurement is the deterministic end-user invariant, no frame timing.
  const trailing = await page.evaluate(() => {
    const viewport = document.querySelector('[data-launcher-col="0"]')?.parentElement;
    if (!viewport) return null;
    const cols = [...viewport.querySelectorAll('[data-launcher-col]')];
    const v = viewport.getBoundingClientRect();
    return {
      count: cols.length,
      trailing: cols.slice(-3).map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right };
      }),
      viewport_left: v.left,
      viewport_right: v.right,
      scroll_left: viewport.scrollLeft,
    };
  });
  expect(trailing, "columns viewport exists").not.toBeNull();
  expect(trailing!.count, "deep path renders the full recursive cascade").toBeGreaterThanOrEqual(4);
  await test.info().attach('deep-open-launcher-visual-evidence', {
    body: await page.getByTestId('app-launcher-panel').screenshot(),
    contentType: 'image/png',
  });
  expect(trailing!.scroll_left, "viewport is scrolled into the trailing window").toBeGreaterThan(0);
  for (const [idx, edge] of trailing!.trailing.entries()) {
    expect(edge.left, `trailing column ${idx + 1} left edge fully inside — never icon-clipped`).toBeGreaterThanOrEqual(trailing!.viewport_left - 1);
    expect(edge.right, `trailing column ${idx + 1} right edge fully inside`).toBeLessThanOrEqual(trailing!.viewport_right + 1);
  }
});

test("CRM settings expose the recursive Enumeratori cascade without moving routes", async ({ page }) => {
  await page.goto("/crm/settings/customer_types", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/crm/settings/customer_types");
  const panel = await openLauncher(page);
  await launcherRows(page, 0).filter({ hasText: "CRM" }).first().click();
  await launcherRows(page, 1).filter({ hasText: "Impostazioni" }).first().click();
  const settingsRows = launcherRows(page, 2);
  await expect(settingsRows.filter({ hasText: "Enumeratori" }).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await settingsRows.filter({ hasText: "Enumeratori" }).first().click();
  const enumRows = launcherRows(page, 3);
  await expect(enumRows.filter({ hasText: "Tipi cliente" }).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await enumRows.filter({ hasText: "Tipi cliente" }).first().click();
  await expect(page).toHaveURL(/\/crm\/settings\/customer_types$/, { timeout: WAIT_BUDGET_MS });
  await expect(panel).toBeHidden({ timeout: WAIT_BUDGET_MS });
});

test("post-open root selection uses the default path inside three fully visible columns", async ({ page }) => {
  await page.goto("/crm/settings/customer_types", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/crm/settings/customer_types");
  await openLauncher(page);

  await expect(launcherRows(page, 3).filter({ hasText: "Tipi cliente" }).first(), "current deep leaf is preselected only on open").toBeVisible({ timeout: WAIT_BUDGET_MS });

  await launcherRows(page, 0).filter({ hasText: "Sistema" }).first().click();
  await expect(launcherRows(page, 1).filter({ hasText: "Gestione Assistenti AI" }).first(), "System root click shows owner folders").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(launcherRows(page, 2).filter({ hasText: "Gestione Modelli AI" }).first(), "System root click preselects the AI default leaf instead of collapsing to two columns").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(page).toHaveURL(/\/crm\/settings\/customer_types$/, { timeout: WAIT_BUDGET_MS });

  const systemGeometry = await page.evaluate(() => {
    const viewport = document.querySelector('[data-launcher-col="0"]')?.parentElement;
    if (!viewport) return null;
    const v = viewport.getBoundingClientRect();
    return {
      count: viewport.querySelectorAll('[data-launcher-col]').length,
      scroll_left: viewport.scrollLeft,
      viewport_left: v.left,
      viewport_right: v.right,
      columns: [...viewport.querySelectorAll('[data-launcher-col]')].slice(0, 3).map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right };
      }),
    };
  });
  expect(systemGeometry, "columns viewport exists").not.toBeNull();
  expect(systemGeometry!.count, "System default path populates at least three columns").toBeGreaterThanOrEqual(3);
  for (const [idx, edge] of systemGeometry!.columns.entries()) {
    expect(edge.left, `System root-click column ${idx} left edge fully inside`).toBeGreaterThanOrEqual(systemGeometry!.viewport_left - 1);
    expect(edge.right, `System root-click column ${idx} right edge fully inside`).toBeLessThanOrEqual(systemGeometry!.viewport_right + 1);
  }
  await test.info().attach("post-open-system-root-default-three-columns-visual-evidence", {
    body: await page.getByTestId("app-launcher-panel").screenshot(),
    contentType: "image/png",
  });

  await launcherRows(page, 0).filter({ hasText: "CRM" }).first().click();
  await expect(launcherRows(page, 1).filter({ hasText: "Impostazioni" }).first(), "CRM root click still shows CRM children").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(launcherRows(page, 2).filter({ hasText: "Elenco Clienti" }).first(), "CRM root click preselects the root default leaf chain instead of collapsing to two columns").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(launcherRows(page, 2).filter({ hasText: "Tipi cliente" }), "default path is not the current deep page path").toHaveCount(0);
  await expect(page).toHaveURL(/\/crm\/settings\/customer_types$/, { timeout: WAIT_BUDGET_MS });

  const rootGeometry = await page.evaluate(() => {
    const viewport = document.querySelector('[data-launcher-col="0"]')?.parentElement;
    if (!viewport) return null;
    const v = viewport.getBoundingClientRect();
    return {
      count: viewport.querySelectorAll('[data-launcher-col]').length,
      scroll_left: viewport.scrollLeft,
      viewport_left: v.left,
      viewport_right: v.right,
      columns: [...viewport.querySelectorAll('[data-launcher-col]')].slice(0, 3).map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right };
      }),
    };
  });
  expect(rootGeometry, "columns viewport exists").not.toBeNull();
  expect(rootGeometry!.count, "root default path populates at least three columns").toBeGreaterThanOrEqual(3);
  for (const [idx, edge] of rootGeometry!.columns.entries()) {
    expect(edge.left, `root-click column ${idx} left edge fully inside`).toBeGreaterThanOrEqual(rootGeometry!.viewport_left - 1);
    expect(edge.right, `root-click column ${idx} right edge fully inside`).toBeLessThanOrEqual(rootGeometry!.viewport_right + 1);
  }
  await test.info().attach("post-open-root-default-three-columns-visual-evidence", {
    body: await page.getByTestId("app-launcher-panel").screenshot(),
    contentType: "image/png",
  });

  await launcherRows(page, 1).filter({ hasText: "Impostazioni" }).first().click();
  await expect(launcherRows(page, 2).filter({ hasText: "Enumeratori" }).first(), "branch click shows its children").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(launcherRows(page, 3), "branch click does not auto-expand the next current-path branch").toHaveCount(0, { timeout: WAIT_BUDGET_MS });
  await expect(page).toHaveURL(/\/crm\/settings\/customer_types$/, { timeout: WAIT_BUDGET_MS });

  const branchGeometry = await page.evaluate(() => {
    const viewport = document.querySelector('[data-launcher-col="0"]')?.parentElement;
    const clicked = document.querySelector('[data-launcher-col="1"]');
    if (!viewport || !clicked) return null;
    const v = viewport.getBoundingClientRect();
    const c = clicked.getBoundingClientRect();
    return { viewport_left: v.left, viewport_right: v.right, clicked_left: c.left, clicked_right: c.right };
  });
  expect(branchGeometry, "clicked L1 column geometry exists").not.toBeNull();
  expect(branchGeometry!.clicked_left, "clicked L1 column left edge stays fully visible").toBeGreaterThanOrEqual(branchGeometry!.viewport_left - 1);
  expect(branchGeometry!.clicked_right, "clicked L1 column right edge stays fully visible").toBeLessThanOrEqual(branchGeometry!.viewport_right + 1);

  await launcherRows(page, 2).filter({ hasText: "Enumeratori" }).first().click();
  await expect(launcherRows(page, 3).filter({ hasText: "Tipi cliente" }).first(), "explicit deeper branch click shows the leaf column").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(page).toHaveURL(/\/crm\/settings\/customer_types$/, { timeout: WAIT_BUDGET_MS });

  const deeperGeometry = await page.evaluate(() => {
    const viewport = document.querySelector('[data-launcher-col="0"]')?.parentElement;
    const clicked = document.querySelector('[data-launcher-col="2"]');
    if (!viewport || !clicked) return null;
    const v = viewport.getBoundingClientRect();
    const c = clicked.getBoundingClientRect();
    return { viewport_left: v.left, viewport_right: v.right, clicked_left: c.left, clicked_right: c.right };
  });
  expect(deeperGeometry, "clicked deeper column geometry exists").not.toBeNull();
  expect(deeperGeometry!.clicked_left, "clicked deeper column left edge stays fully visible").toBeGreaterThanOrEqual(deeperGeometry!.viewport_left - 1);
  expect(deeperGeometry!.clicked_right, "clicked deeper column right edge stays fully visible").toBeLessThanOrEqual(deeperGeometry!.viewport_right + 1);
});

test("System composes owner folders and exactly one Impostazioni Globali branch", async ({ page }) => {
  await page.goto("/system/job/settings/sequences", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/system/job/settings/sequences");
  await openLauncher(page);
  await launcherRows(page, 0).filter({ hasText: "Sistema" }).first().click();
  const owners = launcherRows(page, 1);
  await expect(owners.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const labels = await rowTexts(owners);
  expect(labels.filter((x) => x.includes("Impostazioni Globali")).length, "exactly one platform settings branch").toBe(1);
  expect(labels.filter((x) => x === "Impostazioni" || x === "Settings").length, "no indistinguishable repeated settings owner rows").toBe(0);
  expect(labels.join("\n")).toContain("Gestione Processi");

  await owners.filter({ hasText: "Gestione Comunicazioni" }).first().click();
  const communicationLabels = await rowTexts(launcherRows(page, 2));
  for (const rawKey of ["emailsender.email_templates.nav", "emailsender.email_templates.nav.create", "emailsender.providers.nav.create"]) {
    expect(communicationLabels.join("\n"), "stale raw i18n keys never reach end users").not.toContain(rawKey);
  }

  await owners.filter({ hasText: "Gestione Processi" }).first().click();
  const jobRows = launcherRows(page, 2);
  await expect(jobRows.filter({ hasText: "Impostazioni" }).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await jobRows.filter({ hasText: "Impostazioni" }).first().click();
  await expect(launcherRows(page, 3).filter({ hasText: "Sequenze" }).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
});

test.describe("favorites path-placeholder rows with directly clickable leaves", () => {
  test.afterEach(async ({ page }) => {
    await deleteFavoritePages(page);
  });

  /* w4f-redesign option A "path | leaf table" — user-ratified 2026-12-08,
   * plan feature-nav-virtual-groups-04-fe-green-docs.md:1083-1104.
   * Selecting Preferiti populates TWO columns in one click: L2 inert
   * path-placeholder rows (joined source chain) index-aligned to L3 live
   * leaf rows. Reaching any favorite is exactly 2 clicks. */
  test("Preferiti show path-placeholder rows aligned to directly clickable leaves", async ({ page }) => {
    const dictRoute = "/crm/settings/customer_types";
    const operationalRoute = "/crm/customers";
    const orphanRoute = "/crm/settings/definitely_missing";

    await page.goto(operationalRoute, { waitUntil: "domcontentloaded" });
    await waitHydrated(page, operationalRoute);
    // Duplicate seed on purpose: storage holding the same href twice must
    // still render exactly one row — duplicates collapse by href.
    await putFavoritePages(page, [dictRoute, operationalRoute, orphanRoute, dictRoute]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitHydrated(page, operationalRoute);
    await expect(page.getByTestId("page-header-favorite-toggle")).toHaveAttribute("aria-pressed", "true", { timeout: WAIT_BUDGET_MS });

    const panel = await openLauncher(page);
    // Click 1 of exactly 2 — the only intermediate click the contract allows.
    await launcherRows(page, 0).filter({ hasText: "Preferiti" }).first().click();

    // (a) BOTH columns populate without any further click.
    const pathRows = launcherRows(page, 1);
    const leafRows = launcherRows(page, 2);
    await expect(pathRows, "path-placeholder column populates immediately when Preferiti is selected").toHaveCount(2, { timeout: WAIT_BUDGET_MS });
    await expect(leafRows, "leaf column populates immediately when Preferiti is selected — no intermediate expansion clicks").toHaveCount(2, { timeout: WAIT_BUDGET_MS });

    // (h) chronological insertion order preserved verbatim + (b) joined source
    // chain text — synthetic root label first, real ancestors below.
    await expect(pathRows.nth(0), "first path row is the joined chain of the first-inserted favorite").toHaveText("CRM / Impostazioni / Enumeratori");
    await expect(pathRows.nth(1), "second path row keeps chronological order").toHaveText("CRM / Gestione Clienti");
    await expect(leafRows.nth(0), "first leaf row is the first-inserted favorite").toContainText("Tipi cliente");
    await expect(leafRows.nth(1), "second leaf row keeps chronological order").toContainText("Elenco Clienti");

    // (g) duplicates collapse — exactly 2 rows although storage was seeded
    // with the dict href twice.
    // (f) orphan favorite stays hidden everywhere in the panel.
    await expect(panel.getByText(orphanRoute, { exact: true }), "orphan favorite stays hidden").toHaveCount(0);

    // (b) path rows are inert placeholders — no click/keyboard affordance:
    // never listbox options, never keyboard-focusable, visually muted.
    const firstPathRow = pathRows.nth(0);
    await expect(firstPathRow, "path row is not a selectable listbox option").not.toHaveAttribute("role", "option");
    await expect(firstPathRow, "path row is excluded from keyboard focus").toHaveAttribute("tabindex", "-1");
    const urlBeforeInertClick = page.url();
    await firstPathRow.click({ force: true });
    expect(page.url(), "clicking a path row never navigates").toBe(urlBeforeInertClick);
    await expect(panel, "clicking a path row never closes the panel").toBeVisible();
    await expect(leafRows, "clicking a path row never changes the leaf column").toHaveCount(2);

    // (d) 1:1 vertical alignment — row N in the path column shares the exact
    // vertical position of row N in the leaf column (fixed-height rows).
    for (const index of [0, 1]) {
      const pathBox = await pathRows.nth(index).boundingBox();
      const leafBox = await leafRows.nth(index).boundingBox();
      expect(pathBox, `path row ${index} is measurable`).not.toBeNull();
      expect(leafBox, `leaf row ${index} is measurable`).not.toBeNull();
      expect(Math.abs((pathBox?.y ?? 0) - (leafBox?.y ?? 0)), `row ${index} path/leaf pair is vertically aligned`).toBeLessThanOrEqual(1);
    }

    // (e) remove affordance exists on the live leaf rows only — never on the
    // inert path placeholders.
    await expect(leafRows.nth(0).getByTestId("launcher-favorite-remove"), "remove affordance on first leaf").toHaveCount(1);
    await expect(leafRows.nth(1).getByTestId("launcher-favorite-remove"), "remove affordance on second leaf").toHaveCount(1);
    await expect(pathRows.nth(0).getByTestId("launcher-favorite-remove"), "no remove affordance on path rows").toHaveCount(0);
    await expect(pathRows.nth(1).getByTestId("launcher-favorite-remove"), "no remove affordance on path rows").toHaveCount(0);

    // Keyboard: the inert path column never enters the focus model — arrows
    // operate on the leaf column only; ArrowLeft from the leaves lands back
    // on the roots column.
    const focusColumn = () =>
      page.evaluate(() => document.activeElement?.closest("[data-launcher-col]")?.getAttribute("data-launcher-col") ?? null);
    await launcherRows(page, 0).filter({ hasText: "Preferiti" }).first().focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(focusColumn, "ArrowRight from the roots skips the inert path column and lands on the leaves").toBe("2");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(focusColumn, "ArrowLeft from the leaves returns to the roots column").toBe("0");

    // (i) hovering a leaf highlights the aligned path row — a visible computed
    // style change on row N, never on the non-aligned sibling rows.
    const backgroundOf = (row: number) =>
      pathRows.nth(row).evaluate((el) => {
        const style = getComputedStyle(el);
        return `${style.backgroundColor}|${style.color}|${style.fontWeight}`;
      });
    const beforeAligned = await backgroundOf(0);
    const beforeSibling = await backgroundOf(1);
    await leafRows.nth(0).hover();
    await expect
      .poll(() => backgroundOf(0), "hovering leaf 0 visibly highlights the aligned path row 0")
      .not.toBe(beforeAligned);
    expect(await backgroundOf(1), "non-aligned path row 1 keeps its resting style").toBe(beforeSibling);

    // Hover footer preview keeps the full source path and the concrete href.
    await expect(page.getByTestId("app-launcher-path")).toContainText("Preferiti › CRM › Impostazioni › Enumeratori › Tipi cliente", { timeout: WAIT_BUDGET_MS });
    await expect(page.getByTestId("app-launcher-path")).toContainText(dictRoute);
    await test.info().attach("favorites-path-leaf-table-visual-evidence", {
      body: await page.getByTestId("app-launcher-panel").screenshot(),
      contentType: "image/png",
    });

    // (c) click 2 of exactly 2 — the leaf navigates directly.
    await leafRows.nth(0).click();
    await expect(page).toHaveURL(/\/crm\/settings\/customer_types$/, { timeout: WAIT_BUDGET_MS });
    await expect(panel).toBeHidden({ timeout: WAIT_BUDGET_MS });

    const reopenedPanel = await openLauncher(page);
    await launcherRows(page, 0).filter({ hasText: "Preferiti" }).first().click();
    const operationalLeaf = launcherRows(page, 2).nth(1);
    await expect(operationalLeaf, "second favorite is one click away on reopen").toContainText("Elenco Clienti", { timeout: WAIT_BUDGET_MS });
    await operationalLeaf.click();
    await expect(page).toHaveURL(/\/crm\/customers$/, { timeout: WAIT_BUDGET_MS });
    await expect(reopenedPanel).toBeHidden({ timeout: WAIT_BUDGET_MS });

    // (f) the orphan favorite remains stored while hidden — hiding is a
    // projection rule, never destructive.
    const stored = await serverFavoritePages(page);
    expect(stored, "orphan favorite remains stored while hidden").toEqual(expect.arrayContaining([orphanRoute]));
    expect(stored, "both real favorites remain stored").toEqual(expect.arrayContaining([dictRoute, operationalRoute]));
  });
});

test("breadcrumb and sidebar follow the recursive virtual-group path", async ({ page }) => {
  await page.goto("/crm/settings/customer_types", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/crm/settings/customer_types");

  const breadcrumb = page.getByTestId("page-header").locator("nav").first();
  await expect(breadcrumb, "page header breadcrumb renders").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const segmentButtons = breadcrumb.locator("button");
  await expect(segmentButtons, "every recursive path segment remains a clickable combo-select").toHaveCount(4, { timeout: WAIT_BUDGET_MS });
  const segmentLabels = (await segmentButtons.allTextContents()).map((x) => x.replace(/\s+/g, " ").trim());
  expect(segmentLabels, "breadcrumb exposes the full recursive CRM settings path").toEqual([
    "CRM",
    "Impostazioni",
    "Enumeratori",
    "Tipi cliente",
  ]);
  for (let i = 0; i < segmentLabels.length; i++) {
    await expect(segmentButtons.nth(i), `breadcrumb segment ${segmentLabels[i]} is clickable`).toBeEnabled();
  }

  const sidebar = page.locator('[data-sidebar="sidebar"]');
  await expect(page.getByTestId("app-launcher-trigger"), "sidebar application trigger keeps the two-level context").toHaveText(/^CRM \/ Impostazioni$/, { timeout: WAIT_BUDGET_MS });

  const enumGroup = sidebar.getByRole("button", { name: "Enumeratori", exact: true });
  await expect(enumGroup, "Enumeratori is the minimum collapsible sub-nav needed to reach dict leaves").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(sidebar.locator("a").filter({ hasText: "Enumeratori" }), "Enumeratori is a virtual group, never a terminal href").toHaveCount(0);
  const dictSidebarLeaf = sidebar.locator('a[href="/crm/settings/customer_types"]');
  await expect(dictSidebarLeaf, "terminal dict leaf remains a sidebar link").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(dictSidebarLeaf, "dict leaf uses the entity display name, never legacy list copy").toHaveText(/^Tipi cliente$/, { timeout: WAIT_BUDGET_MS });
  await expect(sidebar.locator('a[href="/crm/settings/sequences"]'), "terminal sibling leaf remains direct inside Impostazioni").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(sidebar.locator('a[href$="/create"]'), "create leaves never render in the sidebar").toHaveCount(0);

  await expect(page.getByTestId("page-header").getByRole("heading", { name: "Tipi cliente", exact: true }), "dict page title uses the entity display name").toBeVisible({ timeout: WAIT_BUDGET_MS });

  await test.info().attach("recursive-breadcrumb-end-user-visual-evidence", {
    body: await page.getByTestId("page-header").screenshot(),
    contentType: "image/png",
  });
  await test.info().attach("recursive-sidebar-end-user-visual-evidence", {
    body: await sidebar.screenshot(),
    contentType: "image/png",
  });

  await segmentButtons.nth(1).click();
  const menu = page.locator('[data-slot="dropdown-menu-content"]').last();
  await expect(menu, "Impostazioni sibling menu opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const clientsGroup = menu.getByRole("menuitem", { name: "Gestione Clienti", exact: true });
  await expect(clientsGroup, "same-level virtual groups are selectable breadcrumb items").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await clientsGroup.click();
  await expect(page, "selecting a hrefless group resolves to its default visible descendant leaf").toHaveURL(/\/crm\/customers$/, { timeout: WAIT_BUDGET_MS });
});
