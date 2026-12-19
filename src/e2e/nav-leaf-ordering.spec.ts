import { test, expect, type Page, type Locator } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

// Shared Edge session + one ephemeral actor: parallel workers race the same
// login surface. Ordering evidence is sequential user truth, never concurrency.
test.describe.configure({ mode: "serial" });

/* Nav leaf ordering — the end-user contract (2026-11-27, user-ratified;
 * extended by nav virtual groups parent Part C row 7):
 *
 *   pinned    — a node carrying explicit `order` occupies its position
 *   unpinned  — every other node fills the remaining slots ALPHABETICALLY
 *               by the translated label, in the app's language
 *   settings  — last inside its owner scope by structural rule
 *   sequences — last inside settings BY DESIGN, never a merge side effect
 *
 * The spec reads the VISIBLE launcher/breadcrumb/sidebar labels in DOM order
 * and verifies the property on those very strings — no payload inspection:
 * the truth as the user sees it. */

/** Visible sidebar leaf labels+hrefs in DOM order, scoped to one prefix. */
async function sidebarLeaves(page: Page, hrefPrefix: string): Promise<{ label: string; href: string }[]> {
  const anchors = page.locator(`[data-sidebar="sidebar"] a[href^="${hrefPrefix}"]`);
  await expect(anchors.first(), "at least one sidebar leaf is visible").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const out: { label: string; href: string }[] = [];
  for (const a of await anchors.all()) {
    const label = ((await a.textContent()) ?? "").trim();
    const href = (await a.getAttribute("href")) ?? "";
    if (label && href) out.push({ label, href });
  }
  return out;
}

function launcherRows(page: Page, col: number): Locator {
  return page.getByTestId("app-launcher-panel").locator(`[data-launcher-col="${col}"] [data-launcher-row]`);
}

async function rowTexts(rows: Locator): Promise<string[]> {
  const out: string[] = [];
  for (const row of await rows.all()) out.push(((await row.textContent()) ?? "").trim());
  return out;
}

async function openLauncher(page: Page): Promise<Locator> {
  await page.getByTestId("app-launcher-trigger").click();
  const panel = page.getByTestId("app-launcher-panel");
  await expect(panel, "the launcher panel opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
  return panel;
}

async function openCrmLauncher(page: Page): Promise<void> {
  await openLauncher(page);
  const roots = launcherRows(page, 0);
  await expect(roots.first(), "the apps column lists entries").toBeVisible({ timeout: WAIT_BUDGET_MS });
  await roots.filter({ hasText: "CRM" }).first().click();
}

function expectAlphabetical(labels: string[], context: string): void {
  const sorted = [...labels].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  expect(labels, `${context}: unpinned leaves must be alphabetical by their visible label`).toEqual(sorted);
}

test.describe("nav leaf ordering — pinned + alphabetical + recursive structural order", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
    await loginAsTestAdmin(page);
  });

  test("crm settings — Enumeratori precedes Sequenze, dict leaves alphabetical, sequences last", async ({ page }) => {
    await page.goto("/crm/settings/customer_types", { waitUntil: "domcontentloaded" });
    const leaves = await sidebarLeaves(page, "/crm/settings");
    expect(leaves.length, "the settings subtree carries several terminal dict leaves").toBeGreaterThan(5);

    const last = leaves[leaves.length - 1];
    expect(last.href, "sequences closes the settings subtree — last by design").toBe("/crm/settings/sequences");

    const unpinned = leaves.slice(0, -1).map((l) => l.label);
    expectAlphabetical(unpinned, "crm settings Enumeratori");

    await openCrmLauncher(page);
    const settingsGroup = launcherRows(page, 1).filter({ hasText: "Impostazioni" });
    await expect(settingsGroup, "CRM exposes exactly one settings group").toHaveCount(1, { timeout: WAIT_BUDGET_MS });
    await settingsGroup.first().click();
    const settingsRows = launcherRows(page, 2);
    await expect(settingsRows.first(), "settings children render in the next cascade column").toBeVisible({ timeout: WAIT_BUDGET_MS });
    expect(await rowTexts(settingsRows), "settings keeps Enumeratori first and Sequenze structurally last").toEqual([
      "Enumeratori",
      "Sequenze",
    ]);
  });

  test("crm operational groups — pinned order, settings last, no generic operational bucket, breadcrumb coherent", async ({ page }) => {
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const all = await sidebarLeaves(page, "/crm");
    const leaves = all.filter((l) => !l.href.startsWith("/crm/settings"));
    expect(leaves.length, "Gestione Clienti carries several terminal leaves").toBeGreaterThan(2);

    expect(leaves[0].href, "customers is pinned first inside Gestione Clienti").toBe("/crm/customers");
    expectAlphabetical(leaves.slice(1).map((l) => l.label), "Gestione Clienti sidebar");

    await openCrmLauncher(page);
    const groupRows = launcherRows(page, 1);
    await expect(groupRows.first(), "CRM groups render below the root").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const groupLabels = await rowTexts(groupRows);
    expect(groupLabels.slice(0, 3), "CRM authored operational groups keep their pinned order").toEqual([
      "Gestione Clienti",
      "Gestione Contatti",
      "Gestione Indirizzi",
    ]);
    expect(groupLabels[groupLabels.length - 1], "settings remains structurally last inside CRM").toBe("Impostazioni");
    expect(groupLabels, "CRM authors its default operational bucket; generic fallback is absent").not.toContain("Area operativa");

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("app-launcher-panel"), "launcher closes before reading the breadcrumb").toBeHidden({ timeout: WAIT_BUDGET_MS });
    const breadcrumb = page.getByTestId("page-header").locator("nav").first();
    await breadcrumb.getByRole("button", { name: "Gestione Clienti", exact: true }).click();
    const menu = page.locator('[data-slot="dropdown-menu-content"]').last();
    await expect(menu, "Gestione Clienti sibling menu opens").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const menuLabels = (await menu.getByRole("menuitem").allTextContents()).map((x) => x.replace(/\s+/g, " ").trim());
    expect(menuLabels, "breadcrumb sibling ordering matches the launcher group ordering").toEqual(groupLabels);
  });

  test("launcher and sidebar terminal ordering stay coherent inside Enumeratori", async ({ page }) => {
    await page.goto("/crm/settings/customer_types", { waitUntil: "domcontentloaded" });
    const sidebarTerminalLeaves = await sidebarLeaves(page, "/crm/settings");
    const sidebarDictLabels = sidebarTerminalLeaves
      .filter((leaf) => leaf.href !== "/crm/settings/sequences")
      .map((leaf) => leaf.label);
    expect(sidebarDictLabels.length, "the sidebar exposes the terminal dict leaves").toBeGreaterThan(5);

    await openCrmLauncher(page);
    await launcherRows(page, 1).filter({ hasText: "Impostazioni" }).first().click();
    const enumGroup = launcherRows(page, 2).filter({ hasText: "Enumeratori" });
    await expect(enumGroup, "settings exposes the recursive Enumeratori group").toHaveCount(1, { timeout: WAIT_BUDGET_MS });
    await enumGroup.first().click();
    const enumRows = launcherRows(page, 3);
    await expect(enumRows.first(), "Enumeratori terminal leaves render in the recursive cascade").toBeVisible({ timeout: WAIT_BUDGET_MS });
    expect(await rowTexts(enumRows), "launcher and sidebar expose the same terminal ordering").toEqual(sidebarDictLabels);
  });
});
