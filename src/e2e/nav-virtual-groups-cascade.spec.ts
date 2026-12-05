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

test("CRM virtual groups replace the duplicated CRM module bucket", async ({ page }) => {
  await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/crm/customers");
  await openLauncher(page);

  const roots = launcherRows(page, 0);
  await expect(roots.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const rootLabels = await rowTexts(roots);
  expect(rootLabels.filter((x) => x.includes("CRM")).length, "CRM appears once as root").toBe(1);
  expect(rootLabels[0], "Preferiti is always the first root").toContain("Preferiti");
  expect(rootLabels[rootLabels.length - 1], "System is always the last root").toContain("System");

  await roots.filter({ hasText: "CRM" }).first().click();
  const groups = launcherRows(page, 1);
  await expect(groups.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const groupLabels = await rowTexts(groups);

  expect(groupLabels, "no CRM › CRM duplication").not.toContain("CRM");
  expect(groupLabels.slice(0, 3)).toEqual(["Gestione Clienti", "Gestione Contatti", "Gestione Indirizzi"]);
  expect(groupLabels[groupLabels.length - 1], "settings remains last inside CRM").toContain("Impostazioni");
  expect(groupLabels, "CRM authors its default operational bucket; generic fallback is absent").not.toContain("Area operativa");

  await groups.filter({ hasText: "Gestione Clienti" }).first().hover();
  const leaves = launcherRows(page, 2);
  await expect(leaves.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const leafLabels = await rowTexts(leaves);
  expect(leafLabels[0], "create precedes list inside Gestione Clienti").toContain("Nuovo Cliente");
  expect(leafLabels[1], "list follows create inside Gestione Clienti").toContain("Lista Clienti");
  expect(leafLabels.join("\n"), "unassigned operational leaves remain in the renamed default bucket").toContain("Accounts");
});

test("CRM settings expose the recursive Enumeratori cascade without moving routes", async ({ page }) => {
  await page.goto("/crm/settings/customer_types", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/crm/settings/customer_types");
  const panel = await openLauncher(page);
  await launcherRows(page, 0).filter({ hasText: "CRM" }).first().click();
  await launcherRows(page, 1).filter({ hasText: "Impostazioni" }).first().hover();
  const settingsRows = launcherRows(page, 2);
  await expect(settingsRows.filter({ hasText: "Enumeratori" }).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await settingsRows.filter({ hasText: "Enumeratori" }).first().hover();
  const enumRows = launcherRows(page, 3);
  await expect(enumRows.filter({ hasText: "Tipi cliente" }).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await enumRows.filter({ hasText: "Tipi cliente" }).first().click();
  await expect(page).toHaveURL(/\/crm\/settings\/customer_types$/, { timeout: WAIT_BUDGET_MS });
  await expect(panel).toBeHidden({ timeout: WAIT_BUDGET_MS });
});

test("System composes owner folders and exactly one Impostazioni Globali branch", async ({ page }) => {
  await page.goto("/system/job/settings/sequences", { waitUntil: "domcontentloaded" });
  await waitHydrated(page, "/system/job/settings/sequences");
  await openLauncher(page);
  await launcherRows(page, 0).filter({ hasText: "System" }).first().click();
  const owners = launcherRows(page, 1);
  await expect(owners.first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const labels = await rowTexts(owners);
  expect(labels.filter((x) => x.includes("Impostazioni Globali")).length, "exactly one platform settings branch").toBe(1);
  expect(labels.filter((x) => x === "Impostazioni" || x === "Settings").length, "no indistinguishable repeated settings owner rows").toBe(0);
  expect(labels.join("\n")).toContain("Gestione Processi");

  await owners.filter({ hasText: "Gestione Processi" }).first().hover();
  const jobRows = launcherRows(page, 2);
  await expect(jobRows.filter({ hasText: "Impostazioni" }).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await jobRows.filter({ hasText: "Impostazioni" }).first().hover();
  await expect(launcherRows(page, 3).filter({ hasText: "Sequenze" }).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
});
