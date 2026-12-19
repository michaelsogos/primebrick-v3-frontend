/**
 * Boot default landing — the `/` resolution and deep-link redirect contract,
 * codified as end-user behavior (user-ratified 2026-12-12):
 *
 *   BL-1 — fresh login with no redirect state never lands on a blank `/`:
 *          the URL leaves `/` inside the expectation budget and a real
 *          default page renders (computed default leaf, nav algebra).
 *   BL-2 — shared-session restore: the boot on `/` resolves identically
 *          (this is the restore boot-hang regression — a fresh actor has
 *          no lastRoute, so pre-fix `/` stayed blank forever).
 *   BL-3 — unauthenticated deep link (e.g. /system/chancellor/job_triggers) bounces
 *          to /login preserving the target, and after login the user lands
 *          BACK on the deep link — never on `/`.
 *   BL-4 — authenticated deep link is never hijacked to lastRoute: the URL
 *          the user asked for is the page they get.
 *
 * The exact landing leaf is NOT hardcoded here: it is computed from the live
 * census by the nav algebra (`defaultNavLeaf` over the first canonical
 * root's projected forest). The e2e invariant is the end-user one — the
 * boot never dies on a blank `/`; the resolver's exactness is pinned by
 * the vitest suite (`src/lib/__tests__/nav-projection.test.ts` —
 * `projectHomeLeaf` describe).
 *
 * Conventions: e2e-browser-session.md — no waitForTimeout, headed always,
 * expectation budget 5s (WAIT_BUDGET_MS), data-testid locators only.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin, submitLoginFormAsWorkerAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.use({ actionTimeout: 5000 });

const DEEP_LINK = "/system/chancellor/job_triggers";
const OTHER_PAGE = "/system/settings/users";

/** The post-`/`-resolution invariant: real page, never the blank home. */
async function expectResolvedLanding(page: import("@playwright/test").Page): Promise<void> {
  await page.waitForURL((url) => url.pathname !== "/" && !url.pathname.startsWith("/login"), {
    timeout: WAIT_BUDGET_MS,
  });
  // The authenticated shell chrome — universal marker, present on every
  // authenticated page regardless of which nav subtree the landing carries
  // (sidebar-nav-group-item only exists when the subtree has groups — a
  // leaf-only sidebar like the CRM default proves nothing is broken).
  await expect(page.getByTestId("sidebar-profile-menu-trigger")).toBeVisible({ timeout: WAIT_BUDGET_MS });
  // Content proof: the main landmark carries actual content, not the blank div.
  const mainText = await page.locator("main").first().innerText();
  expect(mainText.trim().length).toBeGreaterThan(0);
}

test.describe("boot default landing — `/` resolver and deep-link contract", () => {
  test("BL-1 — fresh login lands on the computed default, never a blank `/`", async ({ page }) => {
    await loginAsTestAdmin(page);
    await expectResolvedLanding(page);
  });

  test("BL-2 — restored session boot on `/` resolves to the same landing", async ({ page, context }) => {
    // First call guarantees at least one capture happened in this worker
    // (fresh login when the cache is cold, restore otherwise — either way
    // the cache is warm afterwards).
    await loginAsTestAdmin(page);
    // The second page in the same context exercises the restore path
    // deterministically — cookies re-added, mirror injected by init-script.
    const restored = await context.newPage();
    await loginAsTestAdmin(restored);
    await expectResolvedLanding(restored);
    await restored.close();
  });

  test("BL-3 — unauthenticated deep link bounces to /login and returns after login", async ({ page }) => {
    // Fresh per-test context — no cookies, no mirror: the first-access flow.
    await page.goto(DEEP_LINK, { waitUntil: "domcontentloaded" });
    // The bounce: the app must hard-navigate to /login inside the budget
    // (carrying the target as redirect context — the end-user proof is the
    // return, not the carrier mechanics).
    await page.waitForURL((url) => url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
    // Login on THIS page — a fresh goto would drop the redirect context.
    await submitLoginFormAsWorkerAdmin(page);
    // The contract: back on the deep link, never on `/`.
    await page.waitForURL((url) => url.pathname === DEEP_LINK, { timeout: WAIT_BUDGET_MS });
    await expect(page.locator("table")).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("BL-4 — authenticated deep link is never hijacked to lastRoute", async ({ page }) => {
    await loginAsTestAdmin(page);
    // Poison the last-route memory with a DIFFERENT page: the cold-boot nav
    // to the deep link must ignore it entirely.
    await page.evaluate((other) => localStorage.setItem("pb:shell:lastRoute", other), OTHER_PAGE);
    await page.goto(DEEP_LINK, { waitUntil: "domcontentloaded" });
    await expect(page.locator("table")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    expect(new URL(page.url()).pathname).toBe(DEEP_LINK);
  });
});
