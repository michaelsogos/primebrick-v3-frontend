/**
 * brain-edge harness — the shared boot sequence for real-brain specs.
 *
 * Real Edge over CDP with a dedicated persistent profile, because
 * playwright's bundled chromium has no WebGPU and the persistent profile
 * keeps the multi-GB model cache across runs (downloaded once, cached
 * forever). Extracted from agentic-assistant-brain.spec.ts when the tools
 * spec was born — duplication of this dance would be drift by construction.
 *
 * Everything here is harness physics, never product behavior:
 * - profile-matched stale browser kill (the profile lock is exclusive);
 * - --disable-extensions hygiene (a contaminated profile's extension
 *   onboarding tab once stole the foreground target mid-run);
 * - the relative-goto shim (the CDP persistent context carries no baseURL);
 * - cookie reset per run (the profile keeps the session cookie, and /login
 *   bounces away when a live session exists — every run must start as a
 *   genuinely unauthenticated user; cookies and Cache-API storage are
 *   disjoint partitions, the model cache is never touched);
 * - login retry riding behavioral recovery (a redirect timeout often means
 *   the session was minted but the SPA navigation outlived the budget —
 *   navigating to a gated page is the truthful probe);
 * - the auth-method enforcer dismissal (it overlays the composer).
 */
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { loginAsTestAdmin } from "./admin-login";
import { installVirtualAuthenticator } from "./webauthn";

export const BRAIN_BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173";
export const BRAIN_PROFILE_DIR = "C:/primebrick-bench/brain-spec-profile";
export const BRAIN_CDP_PORT = 9335; // brain-spec-dedicated — never the bench (9334), never the dev session (9333)

export interface BrainEdgeHarness {
  browser: Browser;
  context: BrowserContext;
  page: Page;
}

async function brainBrowserListening(): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${BRAIN_CDP_PORT}/json/version`);
    return response.ok;
  } catch {
    return false;
  }
}

export async function bootBrainEdge(): Promise<BrainEdgeHarness> {
  // The profile lock is EXCLUSIVE and zombies do not always answer CDP —
  // a crashed run leaves processes that never listen on the port yet still
  // hold the profile, and the conditional kill never reached them (measured
  // 2026-12-18: 9 zombies, beforeAll deadlocked at boot). The kill is
  // unconditional: a brain-spec-profile browser is never legitimate before
  // the boot completes, because this harness is the only thing that spawns
  // them.
  // Kill the ROOT first — Edge resurrecting its children is measured
  // behavior (2026-12-18: sweeping renderers first, the root respawned them
  // faster than the loop could kill). The root carries no --type= flag; its
  // death collapses the tree. One sweep after for orphan gpu/utility
  // processes that can outlive it.
  spawnSync("powershell.exe", [
    "-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -match 'brain-spec-profile' -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 1500; Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -match 'brain-spec-profile' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
  ], { stdio: "ignore" });
  {
    const deadline = Date.now() + 10_000;
    while (await brainBrowserListening()) {
      if (Date.now() > deadline) throw new Error("stale brain-spec browser did not exit");
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  spawn("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", [
    `--user-data-dir=${BRAIN_PROFILE_DIR}`,
    `--remote-debugging-port=${BRAIN_CDP_PORT}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--hide-crash-restore-bubble",
    "--disable-session-crashed-bubble",
  ], { detached: true, stdio: "ignore" }).unref();
  let browser!: Browser;
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${BRAIN_CDP_PORT}`);
      break;
    } catch (e) {
      if (Date.now() > deadline) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  const context = browser.contexts()[0];
  const page = await context.newPage();
  const originalGoto = page.goto.bind(page);
  page.goto = ((url: string, options?: Parameters<Page["goto"]>[1]) =>
    originalGoto(url.startsWith("/") ? `${BRAIN_BASE}${url}` : url, options)) as Page["goto"];
  await installVirtualAuthenticator(context);
  await page.goto("/login", { waitUntil: "domcontentloaded" }).catch(() => {});
  await page.waitForTimeout(3000);
  await context.clearCookies();
  // localStorage is the third partition: the persistent profile carries the
  // layout machine (an approved lavagna of a PREVIOUS run reopens the canvas
  // before this run's approval — a false self-execution reading) and the
  // active-conversation memory. A genuinely fresh user owns neither — the
  // model cache is never here (Cache-API/IDB are disjoint partitions).
  await page.evaluate(() => {
    try { localStorage.clear(); } catch { /* opaque origin — nothing to clear */ }
  }).catch(() => {});
  let loggedIn = false;
  let lastLoginError: unknown = null;
  for (let attempt = 0; attempt < 3 && !loggedIn; attempt++) {
    try {
      await loginAsTestAdmin(page);
      loggedIn = true;
    } catch (e) {
      lastLoginError = e;
      await page.goto("/system/nimue/assistant", { waitUntil: "domcontentloaded" }).catch(() => {});
      const landed = await page
          .locator('[data-testid="agentic-page"]')
          .waitFor({ state: "visible", timeout: 15_000 })
          .then(() => true)
          .catch(() => false);
      if (landed) {
        loggedIn = true;
        break;
      }
      await context.clearCookies();
      await page.goto("/login", { waitUntil: "domcontentloaded" }).catch(() => {});
    }
  }
  if (!loggedIn) throw lastLoginError;
  const enforcerDismiss = page.getByTestId("auth-method-enforcer-dismiss-button");
  try {
    if (await enforcerDismiss.isVisible({ timeout: 3000 }).catch(() => false)) {
      const checkbox = page.getByRole("dialog").getByRole("checkbox");
      if (await checkbox.isVisible().catch(() => false)) await checkbox.check({ force: true });
      await enforcerDismiss.click();
      await enforcerDismiss.waitFor({ state: "hidden", timeout: 10_000 });
    }
  } catch { /* dialog absent — nothing to dismiss */ }
  return { browser, context, page };
}
