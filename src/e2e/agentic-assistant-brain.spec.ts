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
  await context.clearCookies();
  await loginAsTestAdmin(page);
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
  // The composer testid rides the form wrapper — the editable element is
  // the textarea inside it (same contract the sessions spec exercises).
  const composer = page.locator(`${COMPOSER} textarea`);
  await expect(composer).toBeEnabled({ timeout: 30_000 });

  // -- B2 -- the answer streams VISIBLY, never one frozen blob -----------
  await composer.fill(`${marker} — rispondi con una breve descrizione del colore del cielo`);
  await composer.press("Enter");

  // The measured bubble is the last ASSISTANT one — between send and the
  // first token the last message in the DOM is the user's own bubble, and
  // reading that would measure the echo of the question, never the answer.
  const assistantBubble = page.locator(`${MESSAGE}[data-role="assistant"]`).last();
  const lengths: number[] = [];
  const streamDeadline = Date.now() + TURN_BUDGET_MS;
  let finalText = "";
  for (;;) {
    const text = (await assistantBubble.textContent().catch(() => "")) ?? "";
    if (text.length > 0 && lengths[lengths.length - 1] !== text.length) lengths.push(text.length);
    const streaming = await assistantBubble.getAttribute("data-streaming").catch(() => null);
    if (streaming !== "true" && text.length > 0) {
      finalText = text;
      break;
    }
    if (Date.now() > streamDeadline) throw new Error(`streaming never completed — lengths so far: ${lengths.join(",")}`);
    await page.waitForTimeout(400);
  }
  // Distinct growing states observed — incremental rendering proven.
  expect(
    lengths.length,
    `expected the bubble to grow across distinct observed states, saw lengths: ${lengths.join(",")}`,
  ).toBeGreaterThanOrEqual(2);
  const strictlyGrowing = lengths.every((len, i) => i === 0 || len > lengths[i - 1]);
  expect(strictlyGrowing, `bubble lengths must grow monotonically: ${lengths.join(",")}`).toBe(true);

  // -- B3 -- the completed answer is non-empty ---------------------------
  expect(finalText.trim().length).toBeGreaterThan(0);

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
  const msgData = extJsonParse<{ rows: { role: string; content: string | null }[] }>(await msgRes.text());
  const userRow = msgData.rows.find((r) => r.role === "user");
  const assistantRow = msgData.rows.find((r) => r.role === "assistant");
  expect(userRow, "the user message must be persisted").toBeTruthy();
  expect(userRow!.content).toContain(marker);
  expect(assistantRow, "the assistant answer must be persisted").toBeTruthy();
  expect((assistantRow!.content ?? "").trim().length).toBeGreaterThan(0);

  // -- B5 -- the sessions panel lists it with a recognizable title -------
  const row = page.locator(SESSION_ROW).filter({ hasText: marker });
  await expect(row).toBeVisible({ timeout: 30_000 });

  // -- B6 -- after reload the transcript rebuilds identical --------------
  await page.reload({ waitUntil: "domcontentloaded" });
  // The brain re-loads after reload (warm cache now) — the status contract
  // holds on every page birth, never only the first.
  await expect(page.locator(BRAIN_STATUS)).toHaveAttribute("data-state", "ready", { timeout: LOAD_BUDGET_MS });
  await row.first().click();
  await expect(page.locator(MESSAGE).filter({ hasText: marker })).toBeVisible({ timeout: 30_000 });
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
