import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { bootBrainEdge, BRAIN_BASE } from "./helpers/brain-edge";

/**
 * Agentic assistant — the REAL BRAIN uses TOOLS (L1-brain-tools slice).
 *
 * Every brain spec before this one measured conversation: the browser brain
 * could talk but never ACT — "sa solo salutare" (user verbatim 2026-12-18).
 * The battery science closed this question before the brain was even born:
 * the mechanical constraint (StructuredOutputProcessor, arm-C) is the only
 * integration mode where a 4B-class local model uses tools reliably — 100%
 * schema compliance measured in-browser on the exact stack the product runs.
 * This spec codifies the end-user result of integrating that machinery into
 * the product worker:
 *
 *   T1 — DECISION, NEVER SELF-EXECUTION: the user asks to open the canvas;
 *        the brain decides the tool call and a CONFIRMATION surfaces — the
 *        action never executes itself: before the user's approval the
 *        canvas is still closed. The assistant never acts alone, in the
 *        browser placement exactly as in the server placement;
 *   T2 — THE ACTION IS REAL: after approval the canvas OPENS — the layout
 *        machine's mode flips in the DOM, the product acted instead of
 *        hallucinating the act;
 *   T3 — THE CONFIRMATION IS CLEAN TEXT: after the action the assistant
 *        produces its closing answer and the user reads plain Italian —
 *        NEVER the JSON machinery of the constrained output. The
 *        constraint is the model's straitjacket, never the user's problem;
 *   T4 — PLAIN CONVERSATION UNAFFECTED: a normal question in the same
 *        session still streams plain text — the constraint machinery never
 *        leaks braces into casual conversation either;
 *   T5 — MEMORY: after a full reload the transcript rebuilds — the user
 *        message and the assistant's words survive, written through the
 *        same server persistence path as every browser-inferred turn.
 *
 * Harness: the shared brain-edge boot — real Edge, real GPU, the persistent
 * profile with the model already cached.
 */

const ASSISTANT_URL = `${BRAIN_BASE}/system/nimue/assistant`;
const COMPOSER = '[data-testid="agentic-chat-composer"]';
const MESSAGE = '[data-testid="agentic-chat-message"]';
const BRAIN_STATUS = '[data-testid="agentic-brain-status"]';
const CONFIRMATION = '[data-testid="agentic-chat-confirmation"]';
const APPROVE = '[data-testid="agentic-chat-confirm-approve"]';
const AGENTIC_PAGE = '[data-testid="agentic-page"]';

const LOAD_BUDGET_MS = 10 * 60 * 1000;
const TURN_BUDGET_MS = 3 * 60 * 1000;
test.setTimeout(25 * 60 * 1000);

let context: BrowserContext;
let page: Page;

test.beforeAll(async () => {
  const harness = await bootBrainEdge();
  context = harness.context;
  page = harness.page;
});

test.afterAll(async () => {
  try {
    await context?.close();
  } catch { /* best-effort — GPU memory frees with the pages */ }
});

test("T1-T5 — the browser brain acts through tools, confirmed by the user, never hallucinating the act", async () => {
  const marker = `braintools-${Date.now()}`;
  await page.goto(ASSISTANT_URL, { waitUntil: "domcontentloaded" });

  // The brain must be the local one — this spec is meaningless on the
  // server placement (whose tool contract L1.c already pins separately).
  const status = page.locator(BRAIN_STATUS);
  await expect(status).toBeVisible({ timeout: 30_000 });
  await expect(status).toHaveAttribute("data-state", "ready", { timeout: LOAD_BUDGET_MS });
  const composer = page.locator(`${COMPOSER} textarea`);
  await expect(composer).toBeEnabled({ timeout: 30_000 });

  // -- T1 — the brain decides the call; the confirmation surfaces; nothing
  //    executes itself ----------------------------------------------------
  await composer.fill(`${marker} — apri la lavagna`);
  await composer.press("Enter");

  // The confirmation element is the brain's tool request surfacing for
  // consent — the exact surface the server path uses, because the user
  // cannot and must not care which placement the brain runs on.
  await expect(
    page.locator(CONFIRMATION),
    "the brain's tool request must surface as a confirmation — before this slice the browser brain could only talk",
  ).toBeVisible({ timeout: TURN_BUDGET_MS });

  // Never self-executing: before the user approves, the layout mode must
  // NOT be lavagna — the action waits for consent, always.
  const modeBefore = await page.locator(AGENTIC_PAGE).getAttribute("data-mode");
  expect(
    modeBefore,
    `the action must never self-execute — data-mode before approval is '${modeBefore}', the canvas must still be closed`,
  ).not.toBe("lavagna");

  // -- T2 — approval: the action REALLY happens ----------------------------
  await page.locator(APPROVE).click();
  await expect(
    page.locator(AGENTIC_PAGE),
    "after approval the canvas must really open — the product acted instead of hallucinating the act",
  ).toHaveAttribute("data-mode", "lavagna", { timeout: 15_000 });

  // -- T3 — the closing answer streams and it is CLEAN TEXT ----------------
  // The constrained output is JSON machinery — the model's straitjacket,
  // never the user's problem. The rendered bubble must never carry the
  // grammar: no `{"action"`, no `"text":` keys, no trailing braces.
  const assistantBubble = page.locator(`${MESSAGE}[data-role="assistant"]`).last();
  const textDeadline = Date.now() + TURN_BUDGET_MS;
  let finalText: string;
  for (;;) {
    const text = (await assistantBubble.textContent().catch(() => "")) ?? "";
    const streaming = await assistantBubble.getAttribute("data-streaming").catch(() => null);
    if (streaming !== "true" && text.length > 0) {
      finalText = text;
      break;
    }
    if (Date.now() > textDeadline) throw new Error("the closing answer never completed within its physics budget");
    await page.waitForTimeout(300);
  }
  expect(finalText.trim().length, "the closing answer must exist — the tool result feeds back into the brain").toBeGreaterThan(0);
  expect(
    finalText,
    "the user must never read the constraint machinery — JSON grammar in the bubble is the leak this slice exists to prevent",
  ).not.toMatch(/\{\s*"action"|"text"\s*:|"tool"\s*:/);

  // -- T4 — plain conversation unaffected ----------------------------------
  await composer.fill(`${marker} — e dimmi in una frase che cosa hai appena fatto`);
  await composer.press("Enter");
  const plainBubble = page.locator(`${MESSAGE}[data-role="assistant"]`).last();
  const plainDeadline = Date.now() + TURN_BUDGET_MS;
  let plainText: string;
  for (;;) {
    const text = (await plainBubble.textContent().catch(() => "")) ?? "";
    const streaming = await plainBubble.getAttribute("data-streaming").catch(() => null);
    if (streaming !== "true" && text.length > 0) {
      plainText = text;
      break;
    }
    if (Date.now() > plainDeadline) throw new Error("the plain-conversation answer never completed");
    await page.waitForTimeout(300);
  }
  expect(plainText.trim().length).toBeGreaterThan(0);
  expect(
    plainText,
    "casual conversation must never carry constraint grammar either",
  ).not.toMatch(/\{\s*"action"|"text"\s*:|"tool"\s*:/);

  // -- T5 — memory: reload rebuilds the transcript --------------------------
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(BRAIN_STATUS)).toHaveAttribute("data-state", "ready", { timeout: LOAD_BUDGET_MS });
  await expect(
    page.locator(`${MESSAGE}[data-role="user"]`).first(),
    "the user message must survive the reload — the turn persisted server-side even though inference never touched the server",
  ).toContainText(marker, { timeout: 30_000 });
  const assistantCount = await page.locator(`${MESSAGE}[data-role="assistant"]`).count();
  expect(assistantCount, "the assistant answers must rebuild after reload").toBeGreaterThanOrEqual(2);
});
