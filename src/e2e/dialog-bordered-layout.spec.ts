import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * Dialog bordered layout — the end-user VISUAL contract. The default-tone
 * bordered dialog is a flush composition: colored top strip THEN the
 * content, zero white gap between them. Regression evidence: the base
 * dialog-content is `grid gap-4` and the bordered override zeroed the
 * padding but not the gap — 16px of dead white space split the strip
 * from the body. The measurement is geometric truth, not class presence:
 * the distance between the strip's bottom edge and the body's top edge
 * must be zero — that is what the user's eye judges.
 */

test.describe("bordered dialog — strip flush to content, no white gap", () => {
  test("strip bottom edge meets content top edge — 0px tolerance", async ({ page }) => {
    await loginAsTestAdmin(page);
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("table tbody tr").first();
    await expect(row).toBeVisible();

    await row.getByLabel(/row actions|azioni riga/i).click();
    await page.getByRole("menuitem", { name: /delete|elimin/i }).last().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // The strip is the first child of the dialog content (h-2 colored bar);
    // the body wrapper is its sibling. Geometry is the contract.
    const strip = dialog.locator("div.rounded-t-xl").first();
    const body = dialog.locator("div.rounded-t-xl + div").first();
    await expect(strip).toBeVisible();
    await expect(body).toBeVisible();

    const gap = await page.evaluate(
      ([s, b]) => {
        const sr = (s as HTMLElement).getBoundingClientRect();
        const br = (b as HTMLElement).getBoundingClientRect();
        return br.top - sr.bottom;
      },
      [await strip.elementHandle(), await body.elementHandle()],
    );
    expect(gap, `white gap between strip and content: ${gap}px — the strip must sit flush`).toBeLessThanOrEqual(1);

    // the strip is the COLORED accent — never transparent/white
    const stripBg = await strip.evaluate((el) => getComputedStyle(el).backgroundImage);
    expect(stripBg, "the accent strip carries the severity gradient").toContain("gradient");

    await page.keyboard.press("Escape");
  });
});
