import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.configure({ mode: "serial" });

/* Sidebar application trigger — end-user geometry contract:
 * `{root} / {group}` truncates from the left, so the trailing group remains
 * visible; the label never crosses the reserved trailing-chevrons boundary. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("pb.lang", "it-IT"));
  await loginAsTestAdmin(page);
});

test("sidebar application trigger ellipsizes left and preserves the trailing group", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 550 });
  await page.goto("/system/chancellor/job_schedules", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => document.fonts.ready);

  const trigger = page.getByTestId("app-launcher-trigger");
  await expect(trigger, "trigger exposes the two-level context").toHaveText("Sistema / Gestione Processi", { timeout: WAIT_BUDGET_MS });

  const label = trigger.getByTestId("app-launcher-trigger-label");
  await expect(label, "the trigger label is one end-user text surface").toBeVisible({ timeout: WAIT_BUDGET_MS });
  const metrics = await label.evaluate((el) => {
    const htmlEl = el as HTMLElement;
    const style = getComputedStyle(htmlEl);
    const measure = (text: string) => {
      const probe = document.createElement("span");
      probe.style.position = "absolute";
      probe.style.visibility = "hidden";
      probe.style.whiteSpace = "nowrap";
      probe.style.fontFamily = style.fontFamily;
      probe.style.fontSize = style.fontSize;
      probe.style.fontWeight = style.fontWeight;
      probe.textContent = text;
      document.body.appendChild(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return width;
    };
    return {
      clientWidth: htmlEl.clientWidth,
      fullWidth: measure(htmlEl.textContent ?? ""),
      groupWidth: measure("Chancellor"),
      direction: style.direction,
      textAlign: style.textAlign,
    };
  });
  expect(metrics.fullWidth, "the constrained space is real").toBeGreaterThan(metrics.clientWidth);
  expect(metrics.clientWidth, "enough trailing width exists for the full group").toBeGreaterThanOrEqual(metrics.groupWidth - 1);
  expect(metrics.direction, "the ellipsis is placed at the start/left side").toBe("rtl");
  expect(metrics.textAlign, "the visible tail remains left-aligned in the label box").toBe("left");

  const triggerBox = await trigger.boundingBox();
  const labelBox = await label.boundingBox();
  expect(triggerBox).not.toBeNull();
  expect(labelBox).not.toBeNull();
  const reservedTrailingBoundaryPx = 32; // right padding 8 + chevron glyph 16 + canonical flex gap 8
  expect(labelBox!.x + labelBox!.width, "label never crosses the trailing chevrons boundary").toBeLessThanOrEqual(triggerBox!.x + triggerBox!.width - reservedTrailingBoundaryPx + 1);

  await test.info().attach("sidebar-trigger-left-ellipsis-visual-evidence", {
    body: await trigger.screenshot(),
    contentType: "image/png",
  });
});

test("sidebar application trigger reserves the chevrons boundary on the longest owner context", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 550 });
  await page.goto("/system/nimue/console", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => document.fonts.ready);

  const trigger = page.getByTestId("app-launcher-trigger");
  await expect(trigger, "AI owner context is the long real trigger case").toHaveText("Sistema / Gestione Assistenti AI", { timeout: WAIT_BUDGET_MS });
  const label = trigger.getByTestId("app-launcher-trigger-label");
  const triggerBox = await trigger.boundingBox();
  const labelBox = await label.boundingBox();
  expect(triggerBox).not.toBeNull();
  expect(labelBox).not.toBeNull();
  const reservedTrailingBoundaryPx = 32;
  expect(labelBox!.x + labelBox!.width, "visible label never crosses the trailing chevrons boundary").toBeLessThanOrEqual(triggerBox!.x + triggerBox!.width - reservedTrailingBoundaryPx + 1);

  await test.info().attach("sidebar-trigger-chevron-boundary-visual-evidence", {
    body: await trigger.screenshot(),
    contentType: "image/png",
  });
});
