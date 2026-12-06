import { test, expect, type Page, type Locator } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.configure({ mode: "serial" });

/* Popover create leaves — end-user contract (user-ratified 2026-11-27,
 * extended by nav virtual groups parent Part C row 6):
 *
 *   create leaves are visible in the POPOVER inside their assigned virtual
 *   group — never in the sidebar. Recursive settings sub-nav does not change
 *   that terminal-leaf-only sidebar rule.
 *
 * The spec walks the launcher columns exactly like the user does and reads
 * the rows that render in the preview column. The evidence is the DOM the
 * user sees. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
});

function launcherRows(page: Page, col: number): Locator {
  return page.getByTestId("app-launcher-panel").locator(`[data-launcher-col="${col}"] [data-launcher-row]`);
}

async function openLauncher(page: Page): Promise<Locator> {
  await page.getByTestId("app-launcher-trigger").click();
  const panel = page.getByTestId("app-launcher-panel");
  await expect(panel, "the launcher panel opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
  return panel;
}

test("the popover preview lists create leaves inside their assigned group — and the sidebar does NOT", async ({ page }) => {
  await page.goto("/crm/customer_accounts", { waitUntil: "domcontentloaded" });
  await expect(page.locator('a[href="/crm/customer_accounts"]').first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const sidebarCreates = await page.locator('[data-sidebar="sidebar"] a[href$="/create"]').count();
  expect(sidebarCreates, "the sidebar carries NO create leaves").toBe(0);

  await openLauncher(page);
  const appRows = launcherRows(page, 0);
  await expect(appRows.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await appRows.filter({ hasText: "CRM" }).first().click();
  const groupRows = launcherRows(page, 1);
  const customerGroup = groupRows.filter({ hasText: "Gestione Clienti" });
  await expect(customerGroup, "CRM exposes the authored customer-management group").toHaveCount(1, { timeout: WAIT_BUDGET_MS });
  await customerGroup.first().click();
  const rows = launcherRows(page, 2);
  await expect(rows.first(), "the preview lists the group leaves").toBeVisible({ timeout: WAIT_BUDGET_MS });

  // The hidden channel carries the creates — reveal it through the panel's
  // own switch (canonical testid), never a text guess.
  await page.locator("#app-launcher-show-all-switch").click();

  const labels: string[] = [];
  for (const r of await rows.all()) {
    labels.push(((await r.textContent()) ?? "").trim());
  }

  // End-user property: every standard entity with create permission shows
  // its create entry in the popover preview. Pairing + label contract
  // (user-ratified 2026-11-27): every create leaf carries the SAME label as
  // the create page title ("New"/"Nuovo") and sits immediately BEFORE its
  // list leaf inside the assigned virtual group.
  const createIdx = labels.map((l, i) => (/^New |^Nuovo /.test(l) ? i : -1)).filter((i) => i >= 0);
  expect(createIdx.length, "the popover lists exactly the create leaves of entities that may be created — customer_consent is read/audit-only by construction").toBe(2);
  for (const i of createIdx) {
    const next = labels[i + 1] ?? "";
    expect(next, `the create at position ${i} immediately precedes its list leaf`).not.toMatch(/^New |^Nuovo /);
  }

  // Wired icon contract (user-ratified 2026-11-27): create pages default
  // to file-plus unless an explicit authored cosmetic overrides the glyph.
  // The rows render DynamicIcon — lucide stamps the name in the svg class
  // list; the visible svg presence is the end-user truth.
  const createRows = [];
  for (const r of await rows.all()) {
    const t = ((await r.textContent()) ?? "").trim();
    if (/^New |^Nuovo /.test(t)) createRows.push({ label: t, row: r });
  }
  const customerCreate = createRows.find((x) => x.label === "Nuovo Cliente");
  const accountCreate = createRows.find((x) => x.label === "Nuovo Account cliente");
  expect(customerCreate, "customer create row is visible").toBeTruthy();
  expect(accountCreate, "customer-account create row is visible").toBeTruthy();
  expect(await customerCreate!.row.locator("svg.lucide-user-round").count(), "customer create keeps its user-ratified authored icon").toBe(1);
  expect(await accountCreate!.row.locator("svg.lucide-file-plus").count(), "unoverridden create leaves keep the wired file-plus default").toBe(1);
});

test("recursive settings sub-nav still renders zero create leaves in the sidebar", async ({ page }) => {
  await page.goto("/crm/settings/customer_types", { waitUntil: "domcontentloaded" });
  await expect(page.locator('a[href="/crm/settings/customer_types"]').first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const sidebar = page.locator('[data-sidebar="sidebar"]');
  await expect(sidebar.getByRole("button", { name: "Enumeratori", exact: true }), "Enumeratori is collapsible sub-nav, not a leaf").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(sidebar.locator('a[href$="/create"]'), "create leaves remain popover-only even inside recursive sub-nav").toHaveCount(0);
});
