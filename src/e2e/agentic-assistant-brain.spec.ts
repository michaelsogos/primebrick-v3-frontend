import { test, expect, chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { installVirtualAuthenticator } from "./helpers/webauthn";
import { extJsonParse } from "@primebrick/core/ext-json";

/**
 * Agentic assistant — the REAL BRAIN end-user contract (L1-brain).
 *
 * Every spec before this one rode the server wire with a SCRIPTED brain —
 * the scripted fixture proved the wire, never intelligence. This spec
 * codifies what the user actually gets when the brain is real: a model
 * running INSIDE the browser on the user's own GPU (WebGPU), downloaded
 * once, answering in streaming, with the turn persisted server-side so
 * the conversation survives reload — exactly like the server-path memory,
 * except no server ever sees the inference.
 *
 * Placement resolution is capability-driven (ratified doctrine): when the
 * browser physically has WebGPU the brain is local; when it physically
 * cannot (playwright's bundled chromium), the page rides the server wire —
 * which is why the L1.b/c/d suites keep passing unchanged. Never an
 * artificial gate: the only exclusion is physical impossibility, and the
 * only resource constraint is free VRAM — the load either fits or fails
 * honestly with the physical cause surfaced.
 *
 * Harness: real Edge over CDP with a dedicated persistent profile —
 * playwright's bundled chromium has no WebGPU, and the persistent profile
 * keeps the multi-GB model cache across runs (downloaded once, cached
 * forever). The spec never mutates global config: it rides whatever model
 * `ai_assistant_model` is configured — the mechanism is model-independent.
 *
 * End-user contract:
 *   B0 — the brain surface NAMES the brain: the user can read which model
 *        is answering them, and it is the quality-winner the battery
 *        science ratified (qwen3-4b-instruct-2507), never an anonymous
 *        black box — transparency is the contract, the configured model
 *        rides the config key and the surface mirrors it verbatim;
 *   B1 — opening the page, the brain loading is HONESTLY VISIBLE: a status
 *        surface with real progress feedback — never a silent hang, never
 *        a dead composer with no explanation;
 *   B2 — once the brain is ready the user writes in Italian and the answer
 *        STREAMS VISIBLY — the bubble text grows across distinct observed
 *        states, never appearing as one frozen blob;
 *   B3 — the completed answer is non-empty in the assistant bubble;
 *   B4 — server truth: the completed turn is durable — the conversation
 *        row exists and carries both the user message and the assistant
 *        answer, written through the server persistence path even though
 *        inference never touched the server;
 *   B5 — the sessions panel lists the conversation with a title the user
 *        recognizes;
 *   B6 — after a full page reload the transcript rebuilds identical;
 *   B7 — a new message after reload CONTINUES the same conversation —
 *        no orphaned duplicate is born (the memory contract of L1.d holds
 *        in the browser-placement world).
 */

// The manual CDP context never inherits playwright's use.baseURL — every
// navigation and request in this spec is absolute by construction.
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173";
const ASSISTANT_URL = `${BASE}/system/ai/assistant`;
const COMPOSER = '[data-testid="agentic-chat-composer"]';
const MESSAGE = '[data-testid="agentic-chat-message"]';
const SESSION_ROW = '[data-testid="agentic-session-row"]';
// Brain-surface testids — the honest loading contract this spec codifies.
// They do not exist yet: their absence IS the RED.
const BRAIN_STATUS = '[data-testid="agentic-brain-status"]';
const BRAIN_PROGRESS = '[data-testid="agentic-brain-progress"]';

const PROFILE_DIR = "C:/primebrick-bench/brain-spec-profile";
const CDP_PORT = 9335; // brain-spec-dedicated — never the bench (9334), never the dev session (9333)

/** Cold download of a multi-GB model can take minutes once; warm-cache load
 *  is tens of seconds. Inference of a short answer on a 3B-class local model
 *  is tens of seconds. These budgets are honest physics, not slop. */
const LOAD_BUDGET_MS = 10 * 60 * 1000;
const TURN_BUDGET_MS = 3 * 60 * 1000;
test.setTimeout(25 * 60 * 1000);

let browser: Browser;
let context: BrowserContext;
let page: Page;

async function brainBrowserListening(): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
    return response.ok;
  } catch {
    return false;
  }
}

test.beforeAll(async () => {
  // A stale spec browser holding the profile lock must not silently reuse
  // old state: close it — profile-dir-matched, never touching other Edge
  // instances (the bench profile is a different directory by construction).
  if (await brainBrowserListening()) {
    spawnSync("powershell.exe", [
      "-NoProfile", "-Command",
      `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "msedge.exe" -and $_.CommandLine -match "brain-spec-profile" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
    ], { stdio: "ignore" });
    const deadline = Date.now() + 10_000;
    while (await brainBrowserListening()) {
      if (Date.now() > deadline) throw new Error("stale brain-spec browser did not exit");
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  // --disable-extensions is load-bearing harness hygiene, not a product
  // behavior touch: a contaminated profile's extension onboarding page
  // (observed: Grammarly /signin install tab) races newPage creation and
  // steals the foreground target — the test then reads a marketing page
  // instead of the login form. Extensions serve no purpose in this harness.
  spawn("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", [
    `--user-data-dir=${PROFILE_DIR}`,
    `--remote-debugging-port=${CDP_PORT}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--hide-crash-restore-bubble",
    "--disable-session-crashed-bubble",
  ], { detached: true, stdio: "ignore" }).unref();
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
      break;
    } catch (e) {
      if (Date.now() > deadline) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  context = browser.contexts()[0];
  page = await context.newPage();
  // Harness glue, never product behavior: the default persistent context of
  // a CDP-attached browser carries no baseURL and cannot be given one, while
  // the shared login helpers navigate relative paths. Resolve relatives
  // against the dev origin at the page boundary — the helpers stay untouched.
  const originalGoto = page.goto.bind(page);
  page.goto = ((url: string, options?: Parameters<Page["goto"]>[1]) =>
    originalGoto(url.startsWith("/") ? `${BASE}${url}` : url, options)) as Page["goto"];
  await installVirtualAuthenticator(context);
  // The persistent profile keeps the session cookie across runs — and
  // /login bounces away when a live session exists, so the login form
  // never appears and the shared helper times out. Every run starts as a
  // genuinely unauthenticated user: deterministic, and it never interacts
  // with the model cache (cookies and Cache-API storage are disjoint
  // partitions — clearing one never touches the multi-GB download cache).
  // Pre-warm before the login dance: a cold real Edge over CDP plus cold
  // vite on-demand compilation makes the first page compile take seconds —
  // inside the login helper's budgets that cost lands on the redirect wait
  // and flakes the run. Absorbing it here is harness physics, never product
  // behavior: the login itself then runs against warm infrastructure.
  await page.goto("/login", { waitUntil: "domcontentloaded" }).catch(() => {});
  await page.waitForTimeout(3000);
  await context.clearCookies();
  // Login retry is honest harness robustness, never a product mute: the
  // auth roundtrip rides the same dev stack that parallel lanes hot-reload
  // constantly, and the shared helper's 5s redirect budget cannot absorb a
  // backend stutter. A real user whose login stalls simply tries again —
  // the harness does exactly that, at most twice, never silently.
  // The redirect wait inside the helper rides SPA navigation timing: the
  // URL flips only when sveltekit finishes loading the destination route,
  // and in dev a cold vite recompile (parallel lanes invalidate constantly)
  // can hold that for longer than the shared 5s budget — while the session
  // itself is already minted server-side. The honest recovery is behavioral:
  // after a redirect timeout, navigate to a gated page — if it mounts, the
  // session exists and the login HAS succeeded in every way that matters;
  // only a bounce back to the login form means a real retry is needed.
  let loggedIn = false;
  let lastLoginError: unknown = null;
  for (let attempt = 0; attempt < 3 && !loggedIn; attempt++) {
    try {
      await loginAsTestAdmin(page);
      loggedIn = true;
    } catch (e) {
      lastLoginError = e;
      await page.goto("/system/ai/assistant", { waitUntil: "domcontentloaded" }).catch(() => {});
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
  // The auth-method enforcer ("Secure your account") overlays the app after
  // login — the helper's own dismissal lives past its redirect wait, so a
  // recovered session never gets it. The composer is unreachable beneath
  // the dialog: dismiss it here, exactly as the user would.
  const enforcerDismiss = page.getByTestId("auth-method-enforcer-dismiss-button");
  try {
    if (await enforcerDismiss.isVisible({ timeout: 3000 }).catch(() => false)) {
      const checkbox = page.getByRole("dialog").getByRole("checkbox");
      if (await checkbox.isVisible().catch(() => false)) await checkbox.check({ force: true });
      await enforcerDismiss.click();
      await enforcerDismiss.waitFor({ state: "hidden", timeout: 10_000 });
    }
  } catch { /* dialog absent — nothing to dismiss */ }
});

test.afterAll(async () => {
  // Close pages/workers so GPU memory frees; the browser process itself is
  // profile-matched killed at the next run's beforeAll if still alive.
  try {
    await context?.close();
  } catch { /* best-effort */ }
});

test("B1-B7 — the real brain answers in the page and the memory survives", async () => {
  const marker = `brain-${Date.now()}`;
  await page.goto(ASSISTANT_URL, { waitUntil: "domcontentloaded" });

  // -- B1 -- the loading is honestly visible, never a silent hang --------
  const status = page.locator(BRAIN_STATUS);
  await expect(status).toBeVisible({ timeout: 30_000 });
  // Progress feedback exists in the loading surface — bytes or percent,
  // the user watches something MOVE. Its mere presence is the contract;
  // the brain download is multi-GB on first run and silence would be a lie.
  await expect(page.locator(BRAIN_PROGRESS)).toBeVisible({ timeout: 30_000 });

  // The brain becomes ready — the composer unlocks when the brain can
  // actually answer. Cold-cache first run downloads the model: the budget
  // is physics, and the persistent profile makes it a one-time cost.
  await expect(status).toHaveAttribute("data-state", "ready", { timeout: LOAD_BUDGET_MS });

  // -- B0 -- the surface NAMES the brain --------------------------------
  // Transparency is end-user truth: the user can read which model answers
  // them, and it is the quality-winner the battery science ratified. The
  // attribute is the machine-checkable mirror of the configured model_id —
  // verbatim, never a marketing rename — and the visible text carries the
  // model family so the user does not need devtools to know.
  await expect(status, "the surface must expose the configured model identity verbatim").toHaveAttribute(
    "data-model",
    /Qwen3-4B-instruct-2507/,
  );
  await expect(status, "the user must READ which brain answers — never an anonymous black box").toContainText(/qwen3/i);
  // The composer testid rides the form wrapper — the editable element is
  // the textarea inside it (same contract the sessions spec exercises).
  const composer = page.locator(`${COMPOSER} textarea`);
  await expect(composer).toBeEnabled({ timeout: 30_000 });

  // -- B2 -- the answer streams VISIBLY, never one frozen blob -----------
  // The measurement is a MutationObserver installed BEFORE the send, never
  // a sampling loop: the observer fires on every render commit (each token
  // is one), so the cadence evidence is hardware-independent. Polling would
  // measure the test's own luck — on a fast GPU a short answer completes
  // inside a single polling interval and the streaming truth would be
  // invisible to a sampler while perfectly visible to the user.
  await page.evaluate(() => {
    (window as unknown as { __streamLens: number[] }).__streamLens = [];
    const observer = new MutationObserver(() => {
      const bubbles = document.querySelectorAll('[data-testid="agentic-chat-message"][data-role="assistant"]');
      const last = bubbles[bubbles.length - 1];
      if (!last) return;
      const len = last.textContent?.length ?? 0;
      const arr = (window as unknown as { __streamLens: number[] }).__streamLens;
      if (arr[arr.length - 1] !== len) arr.push(len);
    });
    observer.observe(document.body, { subtree: true, characterData: true, childList: true });
  });
  // The probe is verifiable-quality by construction AND streaming-compatible
  // in its physics: a paragraph answer is long enough to grow across observed
  // render commits (a one-word answer completes inside a single commit on a
  // fast GPU — correct AND invisible to the streaming measurement, a spec
  // design bug observed live), and "Parigi" is the checkable truth inside it.
  await composer.fill(`${marker} — descrivi la capitale della Francia in un paragrafo`);
  await composer.press("Enter");

  // The measured bubble is the last ASSISTANT one — between send and the
  // first token the last message in the DOM is the user's own bubble, and
  // reading that would measure the echo of the question, never the answer.
  const assistantBubble = page.locator(`${MESSAGE}[data-role="assistant"]`).last();
  const streamDeadline = Date.now() + TURN_BUDGET_MS;
  let finalText = "";
  for (;;) {
    const text = (await assistantBubble.textContent().catch(() => "")) ?? "";
    const streaming = await assistantBubble.getAttribute("data-streaming").catch(() => null);
    if (streaming !== "true" && text.length > 0) {
      finalText = text;
      break;
    }
    if (Date.now() > streamDeadline) throw new Error("streaming never completed — the turn outlived its physics budget");
    await page.waitForTimeout(300);
  }
  // Distinct growing states observed — incremental rendering proven by
  // every commit the user could see, not by a sampler's luck.
  const lengths = await page.evaluate(() => (window as unknown as { __streamLens?: number[] }).__streamLens ?? []);
  const growths = lengths.filter((len) => len > 0);
  expect(
    growths.length,
    `expected the bubble to grow across distinct observed states, saw lengths: ${lengths.join(",")}`,
  ).toBeGreaterThanOrEqual(2);
  const strictlyGrowing = lengths.every((len, i) => i === 0 || len > lengths[i - 1]);
  expect(strictlyGrowing, `bubble lengths must grow monotonically: ${lengths.join(",")}`).toBe(true);

  // -- B3 -- the completed answer is non-empty AND answers the question --
  expect(finalText.trim().length).toBeGreaterThan(0);
  // Quality smoke, end-user visible: the battery winner answers "Parigi" —
  // the probe is Italian instruction-following, the exact capability the
  // cross-family battery measured at 97% for the winner. A model that
  // cannot do this is not the brain the science chose.
  expect(finalText.toLowerCase(), "the answer must actually answer — the quality contract is the point of the winner").toContain("parigi");

  // -- B4 -- server truth: the browser-inferred turn is durably persisted -
  // Persistence rides the server write path even though inference never
  // touched the server. The conversation title derives from the first
  // user message — the marker makes truth-finding deterministic.
  const conversationsUrl = `${BASE}/svc/ai/api/v1/entities/ai_conversation/list`;
  let conversationUuid = "";
  const persistDeadline = Date.now() + 30_000;
  for (;;) {
    const res = await page.request.get(conversationsUrl);
    expect(res.ok()).toBe(true);
    const data = extJsonParse<{ rows: { uuid: string; title: string | null }[] }>(await res.text());
    const mine = data.rows.find((r) => r.title?.includes(marker));
    if (mine) {
      conversationUuid = mine.uuid;
      break;
    }
    if (Date.now() > persistDeadline) throw new Error("conversation never appeared server-side after completion");
    await page.waitForTimeout(1000);
  }
  const messagesUrl = `${BASE}/svc/ai/api/v1/entities/ai_message/list?filters[0][field]=conversation_uuid&filters[0][op]=%3D&filters[0][value]=${conversationUuid}`;
  const msgRes = await page.request.get(messagesUrl);
  expect(msgRes.ok()).toBe(true);
  const msgData = extJsonParse<{ rows: { role: string; content: unknown }[] }>(await msgRes.text());
  const userRow = msgData.rows.find((r) => r.role === "user");
  const assistantRow = msgData.rows.find((r) => r.role === "assistant");
  expect(userRow, "the user message must be persisted").toBeTruthy();
  // content is jsonb — the wire row shape is an OBJECT ({text}), never a
  // flat string; asserting against a stringification would be a spec lie.
  const userText = typeof userRow!.content === "object" && userRow!.content !== null
    ? String((userRow!.content as { text?: string }).text ?? "")
    : String(userRow!.content ?? "");
  expect(userText).toContain(marker);
  expect(assistantRow, "the assistant answer must be persisted").toBeTruthy();
  const assistantText = typeof assistantRow!.content === "object" && assistantRow!.content !== null
    ? String((assistantRow!.content as { text?: string }).text ?? "")
    : String(assistantRow!.content ?? "");
  expect(assistantText.trim().length).toBeGreaterThan(0);

  // -- B5 -- the sessions panel lists it with a recognizable title -------
  const row = page.locator(SESSION_ROW).filter({ hasText: marker });
  await expect(row).toBeVisible({ timeout: 30_000 });

  // -- B6 -- after reload the transcript rebuilds identical --------------
  await page.reload({ waitUntil: "domcontentloaded" });
  // The brain re-loads after reload (warm cache now) — the status contract
  // holds on every page birth, never only the first.
  await expect(page.locator(BRAIN_STATUS)).toHaveAttribute("data-state", "ready", { timeout: LOAD_BUDGET_MS });
  await row.first().click();
  // first(): the user bubble carries the marker by construction, and the
  // assistant answer may quote it — the contract is that the transcript
  // rebuilt the marked turn, never how many bubbles mention it.
  await expect(page.locator(MESSAGE).filter({ hasText: marker }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(MESSAGE).last()).not.toBeEmpty();

  // -- B7 -- continuation after reload keeps the SAME conversation -------
  const composerAfter = page.locator(`${COMPOSER} textarea`);
  await composerAfter.fill("e di notte?");
  await composerAfter.press("Enter");
  const continuationDeadline = Date.now() + TURN_BUDGET_MS;
  for (;;) {
    const bubbles = page.locator(MESSAGE);
    const count = await bubbles.count();
    const lastStreaming = await bubbles.last().getAttribute("data-streaming").catch(() => null);
    if (count >= 4 && lastStreaming !== "true") break;
    if (Date.now() > continuationDeadline) throw new Error(`continuation never completed — bubble count ${count}`);
    await page.waitForTimeout(500);
  }
  // Server truth again: still ONE conversation carrying the marker-title —
  // the continuation never orphans a duplicate.
  const resAfter = await page.request.get(conversationsUrl);
  const dataAfter = extJsonParse<{ rows: { uuid: string; title: string | null }[] }>(await resAfter.text());
  const mineAfter = dataAfter.rows.filter((r) => r.title?.includes(marker));
  expect(mineAfter.length, "exactly one conversation may carry this turn series").toBe(1);
});
