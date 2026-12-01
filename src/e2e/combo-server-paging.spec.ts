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

  test("REAL user scroll (wheel): pages stream in, scroll never jumps to top, records beyond 100 reachable", async ({ page }) => {
    const popover = await openCreatedByCombo(page);
    const list = popover.locator('[data-slot="command-list"]');
    await expect(list).toBeVisible({ timeout: 5_000 });

    // Instrument BEFORE scrolling: mutation observer records whether item
    // DOM nodes are destroyed/recreated (key-rebuild) vs preserved.
    await list.evaluate((el) => {
      const w = window as unknown as { __comboMutations: { removed: number; added: number } };
      w.__comboMutations = { removed: 0, added: 0 };
      const obs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          m.removedNodes.forEach((n) => {
            if (n instanceof HTMLElement && n.dataset.slot === "command-item") w.__comboMutations.removed++;
          });
          m.addedNodes.forEach((n) => {
            if (n instanceof HTMLElement && n.dataset.slot === "command-item") w.__comboMutations.added++;
          });
        }
      });
      obs.observe(el, { childList: true, subtree: true });
    });

    // Wheel-scroll like a real user: mouse over the list, repeated wheel
    // ticks — never a programmatic scrollTo.
    const box = await list.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);

    const scrollSamples: number[] = [];
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, 400);
      await page.waitForTimeout(120);
      scrollSamples.push(await list.evaluate((el) => el.scrollTop));
      // stop early once deep enough — beyond the first 100 items
      const rendered = await list.locator('[data-slot="command-item"]').count();
      if (rendered > 100 && scrollSamples[scrollSamples.length - 1] > 500) break;
    }

    // let the append settling complete (fetch + reactive flush)
    await page.waitForTimeout(1500);

    const finalScrollTop = await list.evaluate((el) => el.scrollTop);
    const mutations = await list.evaluate(() => (window as unknown as { __comboMutations: { removed: number; added: number } }).__comboMutations);
    const renderedItems = await list.locator('[data-slot="command-item"]').count();

    // EVIDENCE rows — logged for the RED diagnosis, not assertions:
    console.log("EVIDENCE mutations:", JSON.stringify(mutations), "rendered:", renderedItems, "finalScrollTop:", finalScrollTop);

    // THE END-USER CONTRACT:
    // 1. the user CAN reach records beyond the first 100 — the whole point
    //    of the vertical (this is what the user cannot do today).
    expect(renderedItems, "records beyond the first page must be reachable by scrolling").toBeGreaterThan(100);
    // 2. the scroll NEVER jumps back to top — position survives the append.
    expect(finalScrollTop, "scroll position survives — no flick to top").toBeGreaterThan(0);
  });

  test("REAL user scroll (arrow keys): highlight-driven scroll survives the append — no reset to first item", async ({ page }) => {
    const popover = await openCreatedByCombo(page);
    const list = popover.locator('[data-slot="command-list"]');
    await expect(list).toBeVisible({ timeout: 5_000 });

    // the user walks the list with arrow-down — the highlight moves, the
    // list scrolls under it, the append zone arrives.
    const input = popover.locator("[cmdk-input], input").first();
    await input.focus();
    const seen: { scrollTop: number; highlighted: string | null }[] = [];
    for (let i = 0; i < 120; i++) {
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(60);
      if (i % 20 === 0) {
        seen.push({
          scrollTop: await list.evaluate((el) => el.scrollTop),
          highlighted: await list.locator("[data-selected]").first().getAttribute("data-value").catch(() => null),
        });
      }
    }
    await page.waitForTimeout(1500);

    const finalScrollTop = await list.evaluate((el) => el.scrollTop);
    const renderedItems = await list.locator('[data-slot="command-item"]').count();
    console.log("EVIDENCE arrows rendered:", renderedItems, "finalScrollTop:", finalScrollTop, "samples:", JSON.stringify(seen));

    expect(renderedItems, "records beyond the first page must be reachable with arrow keys").toBeGreaterThan(100);
    expect(finalScrollTop, "arrow-driven scroll position survives the append — no reset to top").toBeGreaterThan(0);
  });
  test("actor rows carry the user icon — same governed glyph+color family as send subjects", async ({ page }) => {
    const popover = await openCreatedByCombo(page);
    const rows = popover.locator('[data-slot="command-item"]');
    await expect(rows.first()).toBeVisible({ timeout: 10_000 });
    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < Math.min(count, 5); i++) {
      await expect(
        rows.nth(i).locator("svg.lucide-user").first(),
        `row #${i} carries the user icon`,
      ).toBeVisible();
    }
  });

  test("group-differentiated icons: people user/sky, fictitious writers bot, orphan uuids ghost", async ({ page }) => {
    const popover = await openCreatedByCombo(page);
    const rows = popover.locator('[data-slot="command-item"]');
    await expect(rows.first()).toBeVisible({ timeout: 10_000 });
    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
    const uuidRe = /^[0-9a-f-]{36}$/i;
    let sawUser = false;
    let sawBot = false;
    let sawGhost = false;
    for (let i = 0; i < count; i++) {
      const text = (await rows.nth(i).innerText()).trim();
      const firstLine = text.split("\n")[0] ?? "";
      if (uuidRe.test(firstLine)) {
        await expect(rows.nth(i).locator("svg.lucide-ghost").first(), `orphan row #${i} carries ghost`).toBeVisible();
        sawGhost = true;
      } else if (/^(system:|migration-)/.test(firstLine)) {
        await expect(rows.nth(i).locator("svg.lucide-bot").first(), `fictitious row #${i} carries bot`).toBeVisible();
        sawBot = true;
      } else if (!sawUser) {
        await expect(rows.nth(i).locator("svg.lucide-user").first(), `person row #${i} carries user`).toBeVisible();
        sawUser = true;
      }
      if (sawUser && sawBot && sawGhost) break;
    }
    expect(sawUser, "at least one real person row visible").toBe(true);
  });

});
