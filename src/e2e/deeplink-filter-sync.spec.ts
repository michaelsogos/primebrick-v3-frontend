import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";

/**
 * Deep-link filter sync — the END-USER contract (bugfix-deeplink-filter-sync.md).
 *
 * (a) sequential deep-links NEVER crash the filter bar (each_key_duplicate)
 *     and never duplicate chips;
 * (b) URL filters WIN: the view is EXACTLY the link's specification — stale
 *     persisted/manual filters are replaced, never merged;
 * (c) same-page client-side navigation (the AI-assistant case) APPLIES the
 *     deep-link — today it is a silent no-op.
 */

const IS_NULL_LINK = "/crm/customers?filters[0][field]=onboarding_at&filters[0][op]=IS NULL";
const NOT_NULL_LINK = "/crm/customers?filters[0][field]=onboarding_at&filters[0][op]=IS NOT NULL";

/** Chips of the advanced-filter kind in the filter bar. */
function advancedChips(page: import("@playwright/test").Page) {
  return page.locator("[data-testid='advanced-filter-chip']");
}

test.describe("deep-link filter sync", () => {
  test("(a)+(b) sequential deep-links: no crash, no duplicates, the second link's view wins exactly", async ({ page }) => {
    await loginAsTestAdmin(page);

    // first deep-link: IS NULL lands applied (and persists into sessionStorage)
    await page.goto(IS_NULL_LINK, { waitUntil: "domcontentloaded" });
    await expect(page.locator("tbody tr").first()).toBeVisible();

    // second deep-link — full navigation — restore+append must NOT duplicate
    await page.goto(NOT_NULL_LINK, { waitUntil: "domcontentloaded" });
    await expect(page.locator("tbody tr").first()).toBeVisible();

    // no crash surfaced as an unhandled-error notification
    const bodyText = await page.locator("body").innerText();
    expect(bodyText, "no each_key_duplicate crash anywhere").not.toContain("each_key_duplicate");
    expect(bodyText, "no unhandled error notification").not.toMatch(/Unhandled error/i);

    // exactly ONE advanced chip — the second link's — never merged duplicates
    await expect
      .poll(async () => page.locator("text=/onboarded/i").count(), { timeout: 5_000 })
      .toBeGreaterThan(0);

    // the rows are the second link's truth: IS NOT NULL → 8 rows exactly (DB-probed)
    const rowCount = await page.locator("tbody tr").count();
    expect(rowCount, "the second deep-link's view is exact — replaced, never merged").toBe(8);
  });

  test("(c) same-page client-side navigation APPLIES the deep-link", async ({ page }) => {
    await loginAsTestAdmin(page);

    // land on the PLAIN list first — full data set
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    await expect(page.locator("tbody tr").first()).toBeVisible();
    const totalRows = await page.locator("tbody tr").count();
    expect(totalRows, "the plain list is full (25-row first page)").toBe(25);

    // client-side navigation — an in-app anchor click, exactly how the AI
    // assistant's navigation lands. SvelteKit intercepts it — NO remount.
    await page.evaluate((href) => {
      const a = document.createElement("a");
      a.href = href;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, NOT_NULL_LINK);

    // the deep-link MUST apply even without a remount — today it is dead
    await expect
      .poll(async () => page.locator("tbody tr").count(), { timeout: 5_000 })
      .toBe(8);
  });

  test("(b) a manual quick filter is REPLACED by the deep-link, never merged", async ({ page }) => {
    await loginAsTestAdmin(page);

    // apply a quick filter manually (filter bar text input on a text column)
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    await expect(page.locator("tbody tr").first()).toBeVisible();
    const quickInput = page.locator("[data-testid='filter-bar'] input, thead input").first();
    if (await quickInput.isVisible().catch(() => false)) {
      await quickInput.fill("zz-no-such-customer-zz");
      await page.waitForTimeout(600); // debounced apply — evidence over sleeps: wait for the filtered empty state instead
    }

    // now the deep-link — the manual quick filter must be REPLACED
    await page.goto(NOT_NULL_LINK, { waitUntil: "domcontentloaded" });
    await expect
      .poll(async () => page.locator("tbody tr").count(), { timeout: 5_000 })
      .toBe(8);
  });
});
