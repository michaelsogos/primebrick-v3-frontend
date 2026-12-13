/**
 * versions-panel licensing — every installed-module row exposes its registry
 * licensing state honestly, and the existing service.record sheet carries the
 * wire counts without invention. Live fixtures come from the real dev stack:
 * ai/emailsender are the J4 in-the-wild rows; settings is the platform null row.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { extJsonParse } from "@primebrick/core/ext-json";

test.use({ actionTimeout: 5000 });

type WireService = {
  code: string;
  licensing?: {
    self_license?: string;
    state: string;
    deps_total: number;
    deps_violations: number;
    deps_asserted: number;
    obligations_count: number;
  } | null;
};

async function pinEnglish(page: import("@playwright/test").Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const langNow = await page.evaluate(() => sessionStorage.getItem("pb.lang"));
  if (langNow !== "en-GB") {
    await page.evaluate(() => sessionStorage.setItem("pb.lang", "en-GB"));
    await page.reload({ waitUntil: "domcontentloaded" });
  }
}

async function openInstalledModules(page: import("@playwright/test").Page) {
  await loginAsTestAdmin(page);
  await pinEnglish(page);
  if (!page.url().includes("/system/settings")) {
    await page.goto("/system/settings", { waitUntil: "domcontentloaded" });
  }
  await page.locator('a[href^="/system/"]').first().waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  await page.getByRole("button", { name: "Versions" }).first().click();
  const installed = page.getByTestId("versions-accordion-installed");
  await expect(installed).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await installed.getByRole("button").first().click();
  return installed;
}

function moduleRow(page: import("@playwright/test").Page, code: string) {
  return page.locator(`[data-testid="versions-installed-module-item"][data-service-code="${code}"]`);
}

async function expectLicensingDetail(
  page: import("@playwright/test").Page,
  expected: { state: string; self_license: string; deps_total: number; obligations_count: number; deps_asserted: number; deps_violations: number },
) {
  const detail = page.getByTestId("service-record-licensing");
  await expect(detail).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(page.getByTestId("service-record-licensing-state")).toContainText(expected.state, { timeout: WAIT_BUDGET_MS });
  await expect(page.getByTestId("service-record-licensing-self-license")).toContainText(expected.self_license, { timeout: WAIT_BUDGET_MS });
  await expect(page.getByTestId("service-record-licensing-deps-total")).toContainText(String(expected.deps_total), { timeout: WAIT_BUDGET_MS });
  await expect(page.getByTestId("service-record-licensing-obligations")).toContainText(String(expected.obligations_count), { timeout: WAIT_BUDGET_MS });
  await expect(page.getByTestId("service-record-licensing-asserted")).toContainText(String(expected.deps_asserted), { timeout: WAIT_BUDGET_MS });
  await expect(page.getByTestId("service-record-licensing-violations")).toContainText(String(expected.deps_violations), { timeout: WAIT_BUDGET_MS });
}

test("versions panel — service licensing badges and registry detail counts", async ({ page }) => {
  const installed = await openInstalledModules(page);

  const servicesRes = await page.request.get("/api/v1/system/services");
  if (!servicesRes.ok()) throw new Error(`services wire failed: ${servicesRes.status()}`);
  const services = (await servicesRes.text().then((t) => extJsonParse<{ services: WireService[] }>(t))).services;
  const ai = services.find((s) => s.code === "ai");
  const emailsender = services.find((s) => s.code === "emailsender");
  const settings = services.find((s) => s.code === "settings");
  expect(ai?.licensing?.state).toBe("compliant-with-obligations");
  expect(emailsender?.licensing?.state).toBe("compliant");
  expect(settings?.licensing ?? null).toBeNull();

  const aiRow = moduleRow(page, "ai");
  await expect(aiRow).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(aiRow.getByTestId("versions-installed-licensing-badge")).toContainText("Compliant with obligations", { timeout: WAIT_BUDGET_MS });

  const emailsenderRow = moduleRow(page, "emailsender");
  await expect(emailsenderRow).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(emailsenderRow.getByTestId("versions-installed-licensing-badge")).toContainText("Compliant", { timeout: WAIT_BUDGET_MS });

  const settingsRow = moduleRow(page, "settings");
  await expect(settingsRow).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await expect(settingsRow.getByTestId("versions-installed-licensing-badge")).toContainText("No licensing data", { timeout: WAIT_BUDGET_MS });

  await emailsenderRow.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const screenshotPath = test.info().outputPath("versions-panel-licensing-badges.png");
  await page.screenshot({ path: screenshotPath, fullPage: false });
  await test.info().attach("versions panel licensing badges", {
    path: screenshotPath,
    contentType: "image/png",
  });

  await aiRow.click();
  await expectLicensingDetail(page, {
    state: "Compliant with obligations",
    self_license: "MIT",
    deps_total: 86,
    obligations_count: 86,
    deps_asserted: 0,
    deps_violations: 0,
  });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("service-record-panel")).toHaveCount(0, { timeout: WAIT_BUDGET_MS });

  await expect(installed).toBeVisible({ timeout: WAIT_BUDGET_MS });
  const installedTrigger = installed.getByRole("button").first();
  if ((await installedTrigger.getAttribute("aria-expanded")) !== "true") {
    await installedTrigger.click();
  }
  await expect(emailsenderRow).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await emailsenderRow.click();
  await expectLicensingDetail(page, {
    state: "Compliant",
    self_license: "MIT",
    deps_total: 29,
    obligations_count: 29,
    deps_asserted: 0,
    deps_violations: 0,
  });
});
