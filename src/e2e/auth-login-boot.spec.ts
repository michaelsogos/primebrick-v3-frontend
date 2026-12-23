/**
 * E2E — Login page session boot, post-login redirect, and logout.
 *
 * Covers the login boot state machine (`src/routes/login/+page.svelte`):
 *   1. Valid local session → auto-enter, no form.
 *   2. Expired token → one refresh attempt via HttpOnly cookie → enter.
 *   3. Empty sessionStorage (fresh tab) → refresh still recovers → enter.
 *   4. `?redirect_path=` honored (and sanitized).
 *   5. UI logout → auth cookies + local state cleared → /login shows the
 *      form and does NOT auto-enter (session is officially over).
 *   6. Forced-login flow: 401 → "Go to login" preserves the page as
 *      `?redirect_path=` → post-login lands back on it.
 *
 * Preconditions: same as other auth suites (FE 5173, BE 3001, ephemeral E2E test actors).
 */
import { test, expect, type Page } from "@playwright/test";
import { loginAsTestAdminFresh, E2E_ADMIN_USERNAME, E2E_ADMIN_PASSWORD } from "./helpers/admin-login";

import { extJsonStringify, extJsonParse } from '@primebrick/core/ext-json';
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
/** Read the mirrored session user from sessionStorage. */
async function sessionUser(page: Page) {
  const raw = await page.evaluate(() => sessionStorage.getItem("user"));
  return extJsonParse<Record<string, unknown>>(raw ?? "null");
}

/** Cookie names present in the browser context. */
async function cookieNames(page: Page): Promise<string[]> {
  const cookies = await page.context().cookies("http://localhost:5173");
  return cookies.map((c) => c.name);
}

test.describe.serial("Login boot, redirect & logout", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext();
    page = await context.newPage();
    await loginAsTestAdminFresh(page);
  });

  test.afterAll(async () => {
    await page?.context().close();
  });

  test("auto-enter: valid session skips the login form", async () => {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    // Boot sees sessionStorage['user'] with a valid expires_at → navigates away.
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  });

  test("expired token → refresh → redirect_path honored", async () => {
    // Force expires_at into the past — boot must take the refresh branch.
    const rawUser = await page.evaluate(() => sessionStorage.getItem("user")!);
    const u = extJsonParse<Record<string, unknown>>(rawUser);
    u.expires_at = Date.now() - 1000;
    await page.evaluate((v) => sessionStorage.setItem("user", v), extJsonStringify(u));
    await page.goto("/login?redirect_path=%2Fsystem%2Fsettings", { waitUntil: "domcontentloaded" });
    // Refresh succeeds via the HttpOnly cookie → lands on the sanitized path
    // (/system/settings → load redirect → /profile).
    await page.waitForURL(/\/system\/settings/, { timeout: WAIT_BUDGET_MS });
    // Token was renewed — session mirror rewritten with a fresh expires_at.
    const user = await sessionUser(page);
    expect(user?.expires_at).toBeGreaterThan(Date.now());
  });

  test("empty sessionStorage (fresh tab) → refresh cookie recovers session", async () => {
    await page.evaluate(() => sessionStorage.clear());
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
    // Refresh rewrote the session mirror.
    expect(await sessionUser(page)).toBeTruthy();
  });

  test("redirect_path sanitization rejects external/protocol-relative URLs", async () => {
    await page.goto("/login?redirect_path=%2F%2Fevil.example", { waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
    expect(page.url()).not.toContain("evil.example");
  });

  test("UI logout clears cookies + session state → login shows the form", async () => {
    // Make sure we're inside the app first.
    await page.goto("/system/settings/profile", { waitUntil: "domcontentloaded" });
    await page.getByTestId("sidebar-profile-menu-trigger").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await page.getByTestId("sidebar-profile-menu-trigger").click();
    await page.getByTestId("sidebar-logout-button").click();

    await page.waitForURL(/\/login/, { timeout: WAIT_BUDGET_MS });

    // Both auth cookies must be gone — httpOnly means only POST /auth/logout
    // could have cleared them.
    const names = await cookieNames(page);
    expect(names).not.toContain("access_token");
    expect(names).not.toContain("refresh_token");

    // Local session mirror cleared.
    expect(await sessionUser(page)).toBeNull();

    // Boot must NOT auto-enter: refresh fails → the form renders and stays.
    await page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await page.waitForTimeout(1500);
    expect(page.url()).toContain("/login");
  });

  test("mid-work session expiry → session-expired dialog → Go to login → redirect_path → lands back", async () => {
    // End-user contract (user ratification 2026-12-13, option A): at BOOT an
    // expired mirror with a dead session redirects to /login — there is no
    // work in progress to resume. The SessionExpiredDialog survives for the
    // MID-WORK scenario it exists for: the user is inside the app working,
    // the session dies server-side, the next fetch surfaces the dialog in
    // place. This test reproduces exactly that: a real page load, then the
    // server-side kill, then a single user action that refetches.
    // Harness note: the pagination click is the single-fetch trigger — it
    // needs page 2 to exist (e2e seed data carries hundreds of customers);
    // a burst/remount trigger is meaningless here because multi-fetch 401s
    // race dialog-vs-redirect in api.ts (product truth ledgered in the plan).
    // Reset to a genuinely anonymous state first — idempotent: in full-suite
    // ordering the logout test already left us here (no-op), in isolated runs
    // the beforeAll session is still alive and /login would auto-enter,
    // never showing the form (the contract test 1 asserts).
    await page.request.post("/api/v1/auth/logout");
    await page.evaluate(() => sessionStorage.clear());
    await loginAsTestAdminFresh(page);
    // Landing after login is the customers list (EntityListTable, paginated).
    await page.waitForURL(/\/crm\/customers/, { timeout: WAIT_BUDGET_MS });
    await page.locator('[data-testid$="-pagination-status"]').waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });

    // The access token locally looks expired — the expiry moment arrived
    // while the user was working (forge: same shape as the real mirror).
    await page.evaluate((v) => {
      sessionStorage.setItem("user", v);
    }, extJsonStringify({ username: "e2e_test_admin", expires_at: Date.now() - 1000 }));

    // The session dies server-side — cookies cleared, refresh token revoked.
    // The user notices nothing yet: the page in front of them is still open.
    await page.request.post("/api/v1/auth/logout");

    // Single user action — one click, exactly one fetch (pagination).
    await page.locator('[data-testid$="-page-next"]').click();

    // The refetch 401s → expired mirror → refresh fails (revoked) → the
    // SessionExpiredDialog opens IN PLACE, no full-page redirect.
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });

    // A failed login attempt inside the dialog reveals "Go to login".
    await dialog.getByTestId("login-username-input").fill(E2E_ADMIN_USERNAME);
    await dialog.getByTestId("login-password-input").fill("definitely-wrong");
    await dialog.getByTestId("login-submit-button").click();
    await page.getByTestId("session-expired-goto-login").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await page.getByTestId("session-expired-goto-login").click();

    // URL carries the original page as a sanitized redirect_path.
    await page.waitForURL(/\/login\?redirect_path=/, { timeout: WAIT_BUDGET_MS });
    const qs = new URL(page.url()).searchParams.get("redirect_path");
    expect(qs).toBe("/crm/customers");

    // Real login on the full page → lands back on the preserved path.
    await page.getByTestId("login-username-input").fill(E2E_ADMIN_USERNAME);
    await page.getByTestId("login-password-input").fill(E2E_ADMIN_PASSWORD);
    await page.getByTestId("login-submit-button").click();
    await page.waitForURL(/\/crm\/customers/, { timeout: WAIT_BUDGET_MS });
  });
});
