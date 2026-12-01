import { test, expect, type Page } from "@playwright/test";
import { extJsonParse } from "@primebrick/core/ext-json";
import { loginAsTestAdmin } from "./helpers/admin-login";

/**
 * combo-server-paging — the END-USER results of the combo vertical
 * (combo-api-pagination-plan.md tasks 3+4+5+6), on the real stack:
 *
 *   1. the popover carries a sticky footer "x di y {noun}" — the user
 *      always knows how much of the vocabulary is loaded;
 *   2. scrolling near the bottom appends the next server page — the
 *      loaded count grows (virtual scroll feel over real pages);
 *   3. the append NEVER flicks the scroll back to top — the user keeps
 *      their position;
 *   4. the popover search hits the SERVER (the request carries `search=`),
 *      never a client-side lie over a partial page.
 *
 * Surface: /system/job/job_triggers — the created_by filter combo fed by
 * `audit-actors`. The dev DB accumulates dead E2E actors by design, so
 * the census exceeds one page (100) — pagination is genuinely exercised.
 */

const TRIGGERS = "/system/job/job_triggers";

async function openFiltersSheet(page: Page) {
  await page.getByRole("button", { name: "Filters", exact: true }).first().click();
  await expect(page.getByTestId("filters-apply")).toBeVisible({ timeout: 5_000 });
}

async function openCreatedByCombo(page: Page) {
  await page.goto(TRIGGERS, { waitUntil: "domcontentloaded" });
  await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 5_000 });
  await openFiltersSheet(page);
  const label = page.locator("label", { hasText: /created.?by/i }).first();
  await expect(label).toBeVisible({ timeout: 5_000 });
  const id = await label.getAttribute("for");
  await page.locator(`[id="${id}"]`).click();
  const popover = page.locator("[data-popover-content], [cmdk-list]").last();
  await expect(popover).toBeVisible({ timeout: 5_000 });
  return popover;
}

test.describe("combo server paging — end-user results", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsTestAdmin(page);
  });

  test("sticky footer shows loaded-of-total while pages stream in without flick", async ({ page }) => {
    // Capture the census responses — total tells how much vocabulary exists.
    const censusBodies: { items: unknown[]; total: number | string }[] = [];
    page.on("response", async (res) => {
      if (res.url().includes("/entities/job_trigger/audit-actors") && res.status() === 200) {
        censusBodies.push(extJsonParse(await res.text()) as { items: unknown[]; total: number | string });
      }
    });

    const popover = await openCreatedByCombo(page);

    // 1 — the sticky footer exists and speaks loaded-of-total.
    const footer = popover.getByTestId("combo-pagination-footer");
    await expect(footer).toBeVisible({ timeout: 5_000 });
    const footerText = (await footer.textContent()) ?? "";
    const match = footerText.match(/(\d+)\D+(\d+)/);
    expect(match, `footer "${footerText}" carries x-of-y numbers`).toBeTruthy();

    await expect.poll(() => censusBodies.length, { timeout: 5_000 }).toBeGreaterThan(0);
    const total = Number(censusBodies[0].total);
    expect(total, "dev DB census exceeds one page — dead actors accumulate by design").toBeGreaterThan(100);

    // 2 — scroll near the bottom: the next server page appends.
    const list = popover.locator("[data-slot=\"command-list\"]");
    // the thin scrollbar is the design-system contract — the user
    // must SEE the scrollable mass (user-ratified requirement).
    await expect(list).toHaveClass(/scrollbar-thin/);
    const countItems = () => list.locator("[data-slot=\"command-item\"]").count();
    const before = await countItems();
    await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    // the append must complete — more items rendered than before
    await expect.poll(countItems, { timeout: 8_000 }).toBeGreaterThan(before);

    // 3 — NO FLICK: after the append the scroll position is preserved,
    //     never reset to top (the user is reading mid-list).
    const scrollTop = await list.evaluate((el) => el.scrollTop);
    expect(scrollTop, "scroll position survives the append — no flick to top").toBeGreaterThan(0);

    // 4 — the footer x grew with the append (more loaded than before).
    const after = await countItems();
    expect(after).toBeGreaterThan(before);
  });

  test("popover search hits the server with `search=` — never client-only over a partial page", async ({ page }) => {
    const searchRequests: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/entities/job_trigger/audit-actors") && req.url().includes("search=")) {
        searchRequests.push(req.url());
      }
    });

    const popover = await openCreatedByCombo(page);
    const input = popover.locator("[cmdk-input], input").first();
    await expect(input).toBeVisible({ timeout: 5_000 });
    // "prime" — the resolved-name group; any term reaches the server,
    // the point is the wire carries it.
    await input.fill("prime");
    await expect.poll(() => searchRequests.length, { timeout: 8_000 }).toBeGreaterThan(0);
    expect(decodeURIComponent(searchRequests[0])).toContain("search=prime");
  });
});
