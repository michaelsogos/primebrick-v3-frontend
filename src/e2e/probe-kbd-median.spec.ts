import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";

import { extJsonStringify } from '@primebrick/core/ext-json';
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
test("probe — kbd legend median layout", async ({ page }) => {
  await loginAsTestAdmin(page);
  await page.goto("/system/chancellor/job_triggers", { waitUntil: "domcontentloaded" });
  await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  await page.getByTestId("elt-kbd-legend").hover();
  const panel = page.getByTestId("elt-kbd-legend-panel");
  await expect(panel).toBeVisible({ timeout: WAIT_BUDGET_MS });

  const rows = await panel.evaluate((el) => {
    return Array.from(el.querySelectorAll('[data-slot="keyboard-hints"] > span')).map((row) => {
      const cells = row.children;
      const label = cells[0]?.getBoundingClientRect();
      const chips = cells[1]?.getBoundingClientRect();
      return {
        labelText: cells[0]?.textContent?.trim(),
        labelRight: label ? Math.round(label.right) : 0,
        chipsLeft: chips ? Math.round(chips.left) : 0,
      };
    });
  });
  console.log("[probe] median rows:", extJsonStringify(rows,1));
  await panel.screenshot({ path: "probe-kbd-median.png" });
});
