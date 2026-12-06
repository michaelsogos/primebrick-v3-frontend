import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.configure({ mode: "serial" });

/* Sidebar application trigger context priority — end-user contract:
 * when `{root} / {group}` overflows, the group/context remains fully visible
 * and the root side is the one that yields. Right-truncating the group hides
 * the only information that disambiguates the current navigation context. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
});

test("sidebar application trigger preserves the full group context when space is constrained", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 550 });
  await page.goto("/system/job/job_schedules", { waitUntil: "domcontentloaded" });

  const trigger = page.getByTestId("app-launcher-trigger");
  await expect(trigger, "trigger exposes the two-level context").toContainText("Sistema / Gestione Processi", { timeout: WAIT_BUDGET_MS });

  const context = trigger.getByTestId("app-launcher-trigger-context");
  await expect(context, "the group context is independently measurable").toHaveText("Gestione Processi", { timeout: WAIT_BUDGET_MS });
  const contextMetrics = await context.evaluate((el) => ({
    clientWidth: (el as HTMLElement).clientWidth,
    scrollWidth: (el as HTMLElement).scrollWidth,
  }));
  expect(contextMetrics.scrollWidth, "the group context is not clipped").toBeLessThanOrEqual(contextMetrics.clientWidth + 1);

  const root = trigger.getByTestId("app-launcher-trigger-root");
  await expect(root, "the root side is independently measurable").toContainText("Sistema", { timeout: WAIT_BUDGET_MS });
  const rootMetrics = await root.evaluate((el) => ({
    clientWidth: (el as HTMLElement).clientWidth,
    scrollWidth: (el as HTMLElement).scrollWidth,
  }));
  expect(rootMetrics.scrollWidth, "the constrained space is real — without priority the full label cannot fit").toBeGreaterThan(rootMetrics.clientWidth);

  await test.info().attach("sidebar-trigger-context-priority-visual-evidence", {
    body: await trigger.screenshot(),
    contentType: "image/png",
  });
});
