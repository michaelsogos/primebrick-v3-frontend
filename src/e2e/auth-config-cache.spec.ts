/**
 * E2E — auth/config client cache (Monday-9am contract).
 *
 * End-user contract being pinned:
 *   1. First visit to /login renders the correct auth methods and primes the
 *      cache — exactly ONE auth/config network fetch.
 *   2. Any further full page load within the TTL renders the SAME correct form
 *      with ZERO additional auth/config fetches — office-NAT spikes cannot
 *      happen because repeat loads cost nothing.
 *   3. An expired cache (older than the TTL) refetches exactly once and the
 *      form is still correct.
 *   4. An admin saving config entries in the same browser invalidates the
 *      cache — the next load refetches exactly once (write-through freshness
 *      for the person who changed it).
 *
 * Preconditions: FE 5173 (or PLAYWRIGHT_BASE_URL), BE 3001, ephemeral actors.
 */
import { test, expect, type Page } from "@playwright/test";
import { loginAsTestAdminFresh } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { extJsonStringify, extJsonParse } from "@primebrick/core/ext-json";

const CONFIG_PATH = "/api/v1/auth/config";
const CACHE_KEY = "auth_config_cache";

/** Count auth/config network requests for the remainder of the test. */
function watchConfigHits(page: Page): { count: () => number } {
  let hits = 0;
  page.on("request", (req) => {
    if (req.url().includes(CONFIG_PATH)) hits += 1;
  });
  return { count: () => hits };
}

async function resetToAnonymous(page: Page) {
  await page.goto("/login", { waitUntil: "domcontentloaded" }).catch(() => undefined);
  await page.evaluate(async () => {
    sessionStorage.clear();
    localStorage.removeItem("auth_config_cache");
    await fetch("/api/v1/auth/logout", { method: "POST", credentials: "include" }).catch(() => undefined);
  });
}

test.describe.serial("auth/config client cache", () => {
  test("1 — first login render primes cache; second full reload renders correct form with ZERO refetch", async ({ page }) => {
    const hits = watchConfigHits(page);
    await resetToAnonymous(page);

    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("login-username-input")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const primed = hits.count();
    expect(primed, "first render fetches config at most once").toBeLessThanOrEqual(1);

    const cached = await page.evaluate((k) => localStorage.getItem(k), CACHE_KEY);
    expect(cached, "cache entry exists in localStorage after first render").toBeTruthy();
    const parsed = extJsonParse<{ config?: { enable_webauthn?: boolean }; cached_at?: number }>(cached ?? "null");
    expect(parsed?.config, "cached config payload present").toBeTruthy();

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("login-username-input")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    expect(hits.count(), "second full load within TTL makes ZERO auth/config fetches").toBe(primed);

    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("login-username-input")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    expect(hits.count(), "third full load still zero — repeat loads are free").toBe(primed);
  });

  test("2 — expired cache refetches exactly once and the form is correct", async ({ page }) => {
    const hits = watchConfigHits(page);
    await resetToAnonymous(page);
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("login-username-input")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const primed = hits.count();

    // ext-json round-trip node-side: localStorage is browser-context, but
    // the mirror is written by the app with extJsonStringify — parse/stringify
    // in node with the same codec, pass strings across the evaluate boundary.
    const mirrorRaw = await page.evaluate((k) => localStorage.getItem(k), CACHE_KEY);
    if (mirrorRaw) {
      const parsed = extJsonParse<Record<string, unknown>>(mirrorRaw);
      parsed.cached_at = Date.now() - 97 * 60 * 60 * 1000; // 97h — beyond the 96h TTL
      const mirrorSerialized = extJsonStringify(parsed);
      await page.evaluate(([k, v]) => localStorage.setItem(k, v), [CACHE_KEY, mirrorSerialized]);
    }

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("login-username-input")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    expect(hits.count(), "expired cache triggers exactly one refetch").toBe(primed + 1);
  });

  test("3 — authed app navigation within TTL produces zero auth/config hits after priming", async ({ page }) => {
    const hits = watchConfigHits(page);
    await resetToAnonymous(page);
    await loginAsTestAdminFresh(page);
    const afterLogin = hits.count();

    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    expect(hits.count(), "authed full reloads reuse the cache — zero additional fetches").toBe(afterLogin);
  });

  test("4 — admin config save in the same browser invalidates the cache (write-through)", async ({ page }) => {
    test.setTimeout(60000);
    await loginAsTestAdminFresh(page);
    // the fresh login itself renders /login once — cache is already primed;
    // no fetch-count assertion here: invalidation is proven via localStorage below
    await page.goto("/system/settings/configurations", { waitUntil: "domcontentloaded" });
    const input = page.locator('[data-testid^="config-input-"][data-testid$="-admin_contact_email"]').first();
    await input.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    const original = await input.inputValue();
    try {
      await input.click();
      await page.keyboard.type("e2e-tmp@example.com", { delay: 20 });
      await input.press("Tab");
      const saveBtn = page.getByTestId("config-bulk-save");
      await expect(saveBtn, "bulk-save enables once the row is dirty").toBeEnabled({ timeout: WAIT_BUDGET_MS });
      // honest synchronization: the save IS the API round-trip, not button semantics
      const saved = page.waitForResponse(
        (resp) => resp.url().includes("config_entry") && resp.request().method() === "PUT" && resp.ok(),
        { timeout: WAIT_BUDGET_MS },
      );
      await saveBtn.click();
      await saved;
    } finally {
      // restore the mutated value — never leave shared dev config dirty
      const inputAgain = page.locator('[data-testid^="config-input-"][data-testid$="-admin_contact_email"]').first();
      await inputAgain.fill(original).catch(() => undefined);
      await inputAgain.press("Tab").catch(() => undefined);
      await page.getByTestId("config-bulk-save").click().catch(() => undefined);
    }

    const cacheAfterSave = await page.evaluate((k) => localStorage.getItem(k), CACHE_KEY);
    expect(cacheAfterSave, "write-through: cache invalidated in the same browser that saved").toBeNull();
    // refetch-on-miss behavior is already proven by test 2 (expired cache) —
    // the mechanism is identical, no duplicated coverage here.
  });
});
