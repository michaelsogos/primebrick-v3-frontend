/**
 * E2E admin-login helper — authenticates as the EPHEMERAL per-worker E2E test
 * actor minted by `global.setup.ts` (see `helpers/test-users.ts`). Each run
 * creates one throwaway admin per Playwright worker (`e2e_admin_w{N}`, random
 * password) and deletes them in teardown — no static privileged credentials
 * ever persist in the environment.
 *
 * ⚠️ NEVER use the dev bootstrap `admin` user in tests of any kind. It is a
 * human first-login identity, not test data. Also never destroy/recreate the
 * real `admin`'s credentials, secrets, MFA factors, or passkeys to bypass
 * MFA — MFA suites operate on the ephemeral test actor only.
 *
 * SHARED WORKER SESSION (rate-limit doctrine): the auth-public rate limiter
 * (5 logins per user per 300s, 50 auth-public requests per IP per 300s) makes
 * a UI-login-per-test structurally impossible. This helper therefore performs
 * ONE real UI login per worker process, then reuses the captured session
 * (cookies + sessionStorage mirror) for subsequent tests in the same worker:
 *   - restore = `context.addCookies` + `addInitScript` writing the
 *     `sessionStorage['user']` mirror BEFORE app scripts run (set-if-absent,
 *     never overwriting live app state) — the boot sees a valid local session:
 *     zero login, zero /auth/refresh, zero auth-public traffic;
 *   - validate = after the restore navigation the boot is raced (shell marker
 *     vs login form); a rejected session (expiry, rotation, logout elsewhere)
 *     falls back to ONE real UI login and re-captures — self-healing, rare;
 *   - tests whose SUBJECT is authentication (login/logout/mfa/passkey flows)
 *     must use `loginAsTestAdminFresh` / `loginAs` — the shared cache would
 *     hide the very behavior they assert. Suites that log out MUST use fresh
 *     logins: logout kills the server-side session the cache points at.
 *
 * Credentials reach the workers via env vars published by globalSetup:
 *   `E2E_ADMIN_W{n}_USERNAME` / `E2E_ADMIN_W{n}_PASSWORD` (n = worker index+1).
 * (`E2E_USER_USERNAME` / `E2E_USER_PASSWORD` are reserved for a non-admin
 * actor if a suite ever needs one.)
 */
import type { BrowserContext, Page } from "@playwright/test";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";
import { WAIT_BUDGET_MS } from "./wait-budget";
import { createLogger } from "../../lib/observability/logger";

const logger = createLogger("admin-login");

const RESERVED_DEV_USERNAMES = new Set(["admin"]);

// Legacy shared-actor constants — consumed ONLY by the edge-ai project
// (persistent human-session browser, manual form logins) and by specs that
// mutate or look up the shared actor by name. Chromium-project tests MUST NOT
// authenticate as this actor: they use the per-worker `e2e_admin_w{n}` twin
// via `loginAsTestAdmin` / `loginAsTestAdminFresh`.
export const E2E_ADMIN_USERNAME = process.env.E2E_ADMIN_USERNAME ?? "";
export const E2E_ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "";
export const E2E_USER_USERNAME = process.env.E2E_USER_USERNAME ?? "";
export const E2E_USER_PASSWORD = process.env.E2E_USER_PASSWORD ?? "";
// Dedicated MFA-suite actor — enrolling TOTP on the shared admin actor would
// gate every concurrent suite's login with a challenge until afterAll.
export const E2E_MFA_USERNAME = process.env.E2E_MFA_USERNAME ?? "";
export const E2E_MFA_PASSWORD = process.env.E2E_MFA_PASSWORD ?? "";
// Dedicated enforcer-suite MFA twin — parallel-worker collision isolation,
// same covenant as the MFA-suite actor: only the enforcer-refresh spec.
export const E2E_MFA_ENFORCER_USERNAME = process.env.E2E_MFA_ENFORCER_USERNAME ?? "";
export const E2E_MFA_ENFORCER_PASSWORD = process.env.E2E_MFA_ENFORCER_PASSWORD ?? "";
// Dedicated collaboration-suite admin twin — a second identity is required
// because a same-user save is filtered as a self-change (changed_by === me).
export const E2E_COLLAB_USERNAME = process.env.E2E_COLLAB_USERNAME ?? "";
export const E2E_COLLAB_PASSWORD = process.env.E2E_COLLAB_PASSWORD ?? "";
// NOTE: the fieldsecurity-suite actor (`e2e_fle_user`) deliberately has NO
// module-level constants here — it is minted inside the spec's own worker
// (beforeAll), so load-time constants would freeze empty. `loginAsFleUser`
// reads `E2E_FLE_USERNAME`/`E2E_FLE_PASSWORD` from process.env at call time.

/** Guard: refuses to authenticate as a reserved dev identity in tests. */
function assertTestActor(username: string): void {
  if (RESERVED_DEV_USERNAMES.has(username)) {
    throw new Error(
      `[E2E] Refusing to log in as "${username}" — the dev bootstrap admin is ` +
        `forbidden in tests. Tests authenticate as the ephemeral actor minted ` +
        `by global.setup.ts (E2E_ADMIN_W{n}_* env vars).`,
    );
  }
  if (!username) {
    throw new Error(
      "[E2E] worker admin username is empty — global.setup.ts mints the test " +
        "actors before the suites run; it must have failed or been skipped.",
    );
  }
}

// ---------------------------------------------------------------------------
// Shared worker session — capture / restore / validate / self-heal
// ---------------------------------------------------------------------------

type CookieList = Parameters<BrowserContext["addCookies"]>[0];

interface CapturedSession {
  cookies: CookieList;
  userMirror: string;
  expiresAtMs: number;
}

/** Module-level cache — lives exactly as long as the worker process. */
const sessionCache = new Map<string, CapturedSession>();

// TEST_PARALLEL_INDEX — the stable worker slot (0..workers-1). NOT
// TEST_WORKER_INDEX: playwright's own docs state a restarted worker process
// gets a NEW unique workerIndex, so after any mid-run worker respawn the
// credential lookup `E2E_ADMIN_W{workerIndex+1}_*` drifts past the minted
// actors and every later test on that worker dies with empty creds. The
// parallelIndex slot stays inside the minted range by construction.
const WORKER_INDEX = Number.parseInt(process.env.TEST_PARALLEL_INDEX ?? process.env.TEST_WORKER_INDEX ?? "0", 10) + 1;

/** Resolve this worker's dedicated ephemeral admin credentials. */
function resolveWorkerAdminCreds(): { username: string; password: string } {
  const username = process.env[`E2E_ADMIN_W${WORKER_INDEX}_USERNAME`] ?? "";
  const password = process.env[`E2E_ADMIN_W${WORKER_INDEX}_PASSWORD`] ?? "";
  return { username, password };
}

/** Parse the mirror's expires_at into epoch ms — accepts epoch seconds or ISO. */
function parseExpiresAtMs(mirror: string): number | null {
  try {
    const parsed = extJsonParse<{ expires_at?: unknown }>(mirror);
    const raw = parsed.expires_at;
    // ext-json revives EVERY integer as native bigint (contract, core
    // ext-json.ts) — epoch seconds included. Handle it before the number
    // branch or session reuse silently disables itself.
    if (typeof raw === "bigint") return Number(raw) * 1000;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw * 1000;
    if (typeof raw === "string") {
      const asNum = Number(raw);
      if (Number.isFinite(asNum) && raw.trim() !== "") return asNum * 1000;
      const asDate = Date.parse(raw);
      if (!Number.isNaN(asDate)) return asDate;
    }
    return null;
  } catch {
    return null;
  }
}

/** Capture cookies + sessionStorage mirror after a successful real login. */
async function captureSession(page: Page, username: string): Promise<void> {
  const cookies = await page.context().cookies();
  const mirror = await page.evaluate(() => sessionStorage.getItem("user"));
  if (!mirror) {
    logger.warn(`[E2E] session mirror absent after login as ${username} — session reuse disabled for this capture`);
    return;
  }
  const expiresAtMs = parseExpiresAtMs(mirror);
  if (expiresAtMs === null) {
    logger.warn(`[E2E] session mirror expires_at unparsable for ${username} — session reuse disabled for this capture`);
    return;
  }
  sessionCache.set(username, { cookies, userMirror: mirror, expiresAtMs });
}

/**
 * Restore the cached session into the test's own context/page and navigate to
 * the app home. Returns true when the boot lands in the authenticated shell,
 * false when the session was rejected (caller falls back to a real login).
 */
async function tryRestoreSession(page: Page, cached: CapturedSession): Promise<boolean> {
  await page.context().addCookies(cached.cookies);
  await page.addInitScript((mirror) => {
    if (!sessionStorage.getItem("user")) sessionStorage.setItem("user", mirror);
  }, cached.userMirror);
  await page.goto("/", { waitUntil: "domcontentloaded" });

  // Race the two boot outcomes — both arms swallow rejection so the loser
  // never surfaces an unhandled rejection after the race settles.
  const probe = (wait: Promise<unknown>, tag: string) => wait.then(() => tag).catch(() => null);
  const outcome = await Promise.race([
    probe(page.getByTestId("sidebar-profile-menu-trigger").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS }), "shell"),
    probe(page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS }), "login"),
  ]);
  if (outcome !== "shell") {
    // Diagnostic evidence at the exact validation moment — without this the
    // post-fallback page state hides whether the session was really rejected
    // (boot on /login) or the probe raced wrong (shell actually rendered).
    // Permanent by design (never a throwaway probe): the DOM snapshot at the
    // failure moment is what discriminates blank-boot, redirect-in-flight
    // and error surfaces without re-investigation.
    try {
      const url = page.url();
      const mirrorPresent = await page.evaluate(() => sessionStorage.getItem("user") !== null).catch(() => null);
      const domSnapshot = await page
        .evaluate(() => document.body?.innerText?.replace(/\s+/g, " ").slice(0, 500) ?? "")
        .catch(() => "<unavailable>");
      logger.warn(
        `[E2E] restore validation outcome=${outcome ?? "timeout"} url=${url} mirror=${mirrorPresent} dom="${domSnapshot}"`,
      );
    } catch {
      // best-effort diagnostics only
    }
  }
  return outcome === "shell";
}

/**
 * Log in as the ephemeral per-worker E2E admin test actor — SHARED SESSION
 * path: the first call in each worker performs a real UI login (end-user
 * honest path), later calls restore the captured browser state. Falls back to
 * a real login when the cached session proves dead (self-healing).
 *
 * @param page  A Playwright Page (already opened).
 * @returns     The same Page, now authenticated (cookies set on the context).
 */
export async function loginAsTestAdmin(page: Page): Promise<Page> {
  const { username, password } = resolveWorkerAdminCreds();
  assertTestActor(username);

  const cached = sessionCache.get(username);
  // 30s margin mirrors the app's own isTokenExpired() contract — a session
  // this close to expiry is not worth restoring.
  if (cached && cached.expiresAtMs - 30_000 > Date.now()) {
    if (await tryRestoreSession(page, cached)) {
      await dismissAuthMethodEnforcerIfPresent(page);
      return page;
    }
    // Session rejected — wipe and fall through to one real login.
    sessionCache.delete(username);
    logger.warn(`[E2E] cached session for ${username} rejected — falling back to a real UI login`);
    // Purge the injected state before the fresh login. The restore left its
    // cookies + mirror inside this very context, and the mirror survives
    // navigations (sessionStorage persists per tab; the init-script only
    // sets-if-absent). Left in place, `/login`'s auto-return fast path
    // (`hasLocalSession() && !isTokenExpired()`) redirects away from the form
    // whenever the rejection was a false negative — a transient slow boot,
    // not a dead session — and the fallback could never recover: batch v2
    // cascade, white `/login`, `login-username-input` forever invisible.
    // Clearing the cookies kills the silent-refresh path; zeroing the
    // mirror's expires_at (falsy → isTokenExpired() true unconditionally)
    // kills the auto-return fast path. The login boot machine then reaches
    // the form deterministically, and the real login mints a fresh session
    // either way — correct whether the rejection was true or false.
    await page.context().clearCookies();
    // extJson round-trip node-side: the app writes the mirror with
    // extJsonStringify (user-profile-store), so the purge must speak the
    // same encoding — and browser-context evaluate cannot import it.
    try {
      const rawMirror = await page.evaluate(() => sessionStorage.getItem("user"));
      if (rawMirror) {
        const mirror = extJsonParse<Record<string, unknown>>(rawMirror);
        mirror.expires_at = 0;
        mirror.expiresAt = 0;
        const serialized = extJsonStringify(mirror);
        await page.evaluate((value) => {
          sessionStorage.setItem("user", value);
        }, serialized);
      }
    } catch {
      /* best-effort purge */
    }
  }

  await loginAs(page, username, password);
  await captureSession(page, username);
  return page;
}

/**
 * FORCED-FRESH variant — always a real UI login, never the shared cache.
 * Reserved for suites whose subject IS authentication (login boot, logout,
 * password/passkey/MFA flows): the shared session would hide the behavior
 * they exist to assert.
 */
export async function loginAsTestAdminFresh(page: Page): Promise<Page> {
  const { username, password } = resolveWorkerAdminCreds();
  assertTestActor(username);
  return loginAs(page, username, password);
}

/**
 * Log in as a non-admin E2E test actor via the UI LoginForm (env-provided).
 */
export async function loginAsTestUser(page: Page): Promise<Page> {
  assertTestActor(E2E_USER_USERNAME);
  return loginAs(page, E2E_USER_USERNAME, E2E_USER_PASSWORD);
}

/**
 * Log in as the collaboration-suite admin twin — the "other user" in
 * two-context merge/conflict scenarios.
 */
export async function loginAsCollabAdmin(page: Page): Promise<Page> {
  assertTestActor(E2E_COLLAB_USERNAME);
  return loginAs(page, E2E_COLLAB_USERNAME, E2E_COLLAB_PASSWORD);
}

/**
 * Log in as the fieldsecurity-suite actor — always a real UI login: the
 * actor is minted per spec-run and the suite is the only consumer, so no
 * shared-session cache exists for it. Credentials are read at CALL time,
 * never from the module-level constants: the actor is minted in the spec's
 * own beforeAll INSIDE this worker process, so a load-time constant would
 * freeze empty (unlike globalSetup-minted actors, whose env precedes the
 * worker spawn and is inherited at load).
 */
export async function loginAsFleUser(page: Page): Promise<Page> {
  const username = process.env.E2E_FLE_USERNAME ?? "";
  const password = process.env.E2E_FLE_PASSWORD ?? "";
  assertTestActor(username);
  return loginAs(page, username, password);
}

/**
 * Log in as the fieldsecurity-AUDIT-suite actor (`e2e_fle_audit_user`) — a
 * real UI login, same contract as loginAsFleUser: call-time env reads because
 * the actor is minted in the spec's own beforeAll inside this worker process.
 */
export async function loginAsFleAuditUser(page: Page): Promise<Page> {
  const username = process.env.E2E_FLE_AUDIT_USERNAME ?? "";
  const password = process.env.E2E_FLE_AUDIT_PASSWORD ?? "";
  assertTestActor(username);
  return loginAs(page, username, password);
}

/**
 * Fill + submit the LoginForm on the page the test is ALREADY on — never
 * navigates. Suites asserting redirect-preservation MUST use this primitive:
 * a fresh `goto("/login")` would drop the `redirect_path` query param the
 * unauthenticated deep-link bounce carried.
 */
export async function submitLoginFormAsWorkerAdmin(page: Page): Promise<void> {
  const { username, password } = resolveWorkerAdminCreds();
  assertTestActor(username);
  // Wait for the LoginForm to hydrate — the username input is always visible
  // (form auth is an invariant, not gated by any config flag).
  await page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  await page.getByTestId("login-username-input").fill(username);
  await page.getByTestId("login-password-input").fill(password);
  await page.getByTestId("login-submit-button").click();
}

async function loginAs(page: Page, username: string, password: string): Promise<Page> {
  // A re-login on an already-authenticated page is impossible as written:
  // the login route bounces a live session straight back into the app — the
  // form never renders and the input wait hangs (measured in the
  // fieldsecurity-audit suite 2027-01-01, second login of the export test).
  // Force the clean slate first: the first navigation lands on the app
  // origin whatever it renders, the mirror wipe + cookie clear kill the
  // session, and the second navigation finally shows the real form. The
  // extra navigation is the deterministic cost of a raw login primitive —
  // callers choose loginAs exactly because they need the real thing.
  const hadSession = (await page.context().cookies()).length > 0;
  if (hadSession) {
    // The wipe needs no navigation at all — and navigating first is actively
    // harmful: booting the shell on /login WITH the session still alive is
    // exactly what arms the in-app guard, whose bounce back into the app
    // then races (and in the production-shape shell, milliseconds-fast,
    // BEATS) any navigation we issue — "interrupted by another navigation"
    // measured against uat.localhost 2027-01-01 in both wipe positions. The
    // page is already on the app origin in every re-login flow, so the
    // storage wipe runs in place; if the page has no document there is
    // nothing to wipe and the evaluate failure is the correct no-op.
    await page.evaluate(() => sessionStorage.clear()).catch(() => {});
    await page.context().clearCookies();
  }
  // `commit` + tolerance: with the session dead no guard can fire, but a
  // dying in-flight navigation of the old document may still technically
  // interrupt this goto — irrelevant either way, because whichever
  // navigation wins lands on a cookieless /login, and the hydration retry
  // loop below converges from any such state.
  await page.goto("/login", { waitUntil: "commit" }).catch(() => {});

  // Wait for the LoginForm to hydrate — the username input is always visible
  // (form auth is an invariant, not gated by any config flag). Dev-edge
  // hydration is a race the test cannot win by waiting harder: a blank page
  // at budget expiry means one of the hundreds of dev modules stalled in
  // flight, never that the form does not exist (measured 2027-01-01 — blank
  // screenshot, edge answering in single-digit ms right after). The reload
  // is the resilient pattern applied to navigation: unsafe actions retried
  // inside a poll — a re-navigation of a not-yet-hydrated page is a no-op
  // for the app, and the second load runs on the warm browser cache.
  const loginInput = page.getByTestId("login-username-input");
  let hydrated = false;
  for (let attempt = 0; attempt < 3 && !hydrated; attempt++) {
    try {
      await loginInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
      hydrated = true;
    } catch {
      if (attempt < 2) await page.reload({ waitUntil: "domcontentloaded" });
    }
  }
  if (!hydrated) {
    await loginInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  }

  await page.getByTestId("login-username-input").fill(username);
  await page.getByTestId("login-password-input").fill(password);
  await page.getByTestId("login-submit-button").click();

  // Wait for redirect away from /login (success → / or the redirect URL).
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });

  // The auth-method enforcer dialog may overlay the app ("Secure your
  // account"). Dismiss it so it never intercepts pointer events in tests.
  await dismissAuthMethodEnforcer(page);

  return page;
}

/**
 * If the AuthMethodsPromptDialog is visible, check "Don't show this again"
 * (persists `auth_method_enforcer_dismissed` via the API) and dismiss it.
 * No-op when the dialog never appears. Never throws.
 */
async function dismissAuthMethodEnforcer(page: Page): Promise<void> {
  const dismissButton = page.getByTestId("auth-method-enforcer-dismiss-button");
  try {
    await dismissButton.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    const checkbox = page.getByRole("dialog").getByRole("checkbox");
    if (await checkbox.isVisible().catch(() => false)) {
      await checkbox.check({ force: true });
    }
    await dismissButton.click();
    await dismissButton.waitFor({ state: "hidden", timeout: WAIT_BUDGET_MS });
  } catch {
    // Dialog not shown (already dismissed / a method already enrolled).
  }
}

/**
 * Non-blocking variant for the restore path — by the time the shell marker is
 * visible the boot has settled, so the dialog either already rendered or never
 * will. Never waits, never throws.
 */
async function dismissAuthMethodEnforcerIfPresent(page: Page): Promise<void> {
  const dismissButton = page.getByTestId("auth-method-enforcer-dismiss-button");
  try {
    if (!(await dismissButton.isVisible().catch(() => false))) return;
    const checkbox = page.getByRole("dialog").getByRole("checkbox");
    if (await checkbox.isVisible().catch(() => false)) {
      await checkbox.check({ force: true });
    }
    await dismissButton.click();
    await dismissButton.waitFor({ state: "hidden", timeout: WAIT_BUDGET_MS });
  } catch {
    // Dialog absent or already gone — nothing to dismiss.
  }
}
