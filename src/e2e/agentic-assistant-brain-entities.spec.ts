import { test, expect, type BrowserContext, type Page, type Locator } from "@playwright/test";
import { bootBrainEdge, BRAIN_BASE } from "./helpers/brain-edge";

/**
 * Agentic assistant — the brain answers KNOWLEDGE questions with REAL data
 * (brain-tools-entities slice).
 *
 * User verdict on the birth slice (verbatim 2026-12-18): "sa solo salutare"
 * — asked "quali entità posso interrogare con te?" the brain deflected
 * generically, then grabbed the only tool it owned (open_canvas) at random.
 * Not the model's fault: it had exactly one tool and ZERO access to the
 * product's knowledge. The platform already owns the full generic MCP
 * catalog (12 tools, be-v3 generic-tools.ts) with the read_only
 * classification designed "so loop drivers can auto-execute safe calls"
 * — this slice hands the read-only discovery/query tools to the browser
 * brain through the same endpoints the server placement uses.
 *
 *   T1 — THE ANSWER IS REAL: the user asks which entities they can query;
 *        the brain calls list_available_entities, the read AUTO-EXECUTES
 *        (no confirmation click — reads are safe by platform design and a
 *        click-per-read would make the product unbearable), and the final
 *        answer cites entity names that REALLY EXIST — measured against
 *        the ground truth the spec itself reads from the same endpoint.
 *        Never a hallucinated catalog, never a generic deflection;
 *   T2 — TRANSPARENCY: the executed read renders in the transcript as a
 *        resolved tool part — the user always sees what the assistant did,
 *        even when consent is not required;
 *   T3 — THE GATE HOLDS: mutating actions still require confirmation —
 *        open_canvas never self-executes, the invariant of the birth;
 *   T4 — PLAIN CONVERSATION UNAFFECTED: casual talk never leaks grammar;
 *   T5 — MEMORY: the transcript rebuilds after reload.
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
const TOOL_PART = '[data-testid="agentic-chat-tool"]';

const LOAD_BUDGET_MS = 10 * 60 * 1000;
// The entity turn is a CHAINED loop: discovery generation, result
// ingestion, closing generation — each pass pays the prefill of the
// growing transcript on real GPU physics. The budget is per-turn, the
// total timeout covers the whole battery.
const TURN_BUDGET_MS = 6 * 60 * 1000;
test.setTimeout(35 * 60 * 1000);

let context: BrowserContext;
let page: Page;

// The boot lives INSIDE the test body, never in beforeAll: playwright caps
// hook budgets at the project timeout (30s here) regardless of the file's
// own test.setTimeout, and the brain-edge boot — browser spawn, CDP
// handshake, real login with MFA — is legitimately slower than that box
// whenever the machine is loaded. The test's own 35-minute budget is the
// honest envelope for harness physics. Measured 2026-12-18: two runs dead
// in beforeAll with a healthy product underneath.
async function boot(): Promise<void> {
  if (page) return;
  const harness = await bootBrainEdge();
  context = harness.context;
  page = harness.page;
}

test.afterAll(async () => {
  try {
    await context?.close();
  } catch { /* best-effort — GPU memory frees with the pages */ }
});

/** Wait for an assistant bubble to finish streaming and return its text. */
async function finalBubbleText(bubble: Locator, budgetMs: number, label: string): Promise<string> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const text = (await bubble.textContent().catch(() => "")) ?? "";
    const streaming = await bubble.getAttribute("data-streaming").catch(() => null);
    if (streaming !== "true" && text.length > 0) return text;
    if (Date.now() > deadline) throw new Error(`${label} never completed within its physics budget`);
    await page.waitForTimeout(300);
  }
}

/** Read the REAL entity catalog through the user's own session — the
 *  ground truth the brain's answer is measured against. The spec never
 *  trusts the product to grade itself: it reads the same endpoint the
 *  brain uses, independently. */
async function realEntityNames(): Promise<string[]> {
  const outcome = await page.evaluate(async () => {
    const res = await fetch("/api/v1/system/mcp/call", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "list_available_entities", args: {} }),
    });
    if (!res.ok) return { error: `http-${res.status}`, names: [] as string[] };
    const payload = await res.json();
    const text = payload?.content?.[0]?.text ?? "";
    const found = new Set<string>();
    try {
      const parsed = JSON.parse(text);
      const walk = (node: unknown): void => {
        if (Array.isArray(node)) { for (const item of node) walk(item); return; }
        if (node && typeof node === "object") {
          const rec = node as Record<string, unknown>;
          if (typeof rec.entity === "string") found.add(rec.entity);
          for (const value of Object.values(rec)) walk(value);
        }
      };
      walk(parsed);
    } catch { /* unparsable truth — the empty set fails the measurement honestly */ }
    return { error: null, names: [...found] };
  });
  expect(
    outcome.names.length,
    `the ground-truth catalog itself must answer — ${outcome.error ?? "no entities discovered"}`,
  ).toBeGreaterThan(0);
  return outcome.names;
}

test("T1-T5 — the brain answers with real entities, reads auto-execute transparently, the confirmation gate holds for mutations", async () => {
  await boot();
  const marker = `brainentities-${Date.now()}`;
  await page.goto(ASSISTANT_URL, { waitUntil: "domcontentloaded" });

  const status = page.locator(BRAIN_STATUS);
  await expect(status).toBeVisible({ timeout: 30_000 });
  await expect(status).toHaveAttribute("data-state", "ready", { timeout: LOAD_BUDGET_MS });
  const composer = page.locator(`${COMPOSER} textarea`);
  await expect(composer).toBeEnabled({ timeout: 30_000 });

  // -- T1+T2 — the knowledge question: real answer, zero clicks, visible
  //    transparency --------------------------------------------------------
  await composer.fill(`${marker} — quali entità posso interrogare con te?`);
  await composer.press("Enter");

  // Transparency first: the discovery read renders as a tool part and
  // resolves WITHOUT any user click — reads auto-execute by platform
  // design, but never invisibly.
  const discoveryPart = page.locator(`${TOOL_PART}[data-tool="list_available_entities"]`);
  await expect(
    discoveryPart,
    "the brain must reach for the discovery tool — before this slice it owned only open_canvas and grabbed it at random",
  ).toBeVisible({ timeout: TURN_BUDGET_MS });
  await expect(
    discoveryPart,
    "the read must auto-execute — a click-per-read product is unbearable, and the platform classifies reads as safe exactly for this",
  ).toHaveAttribute("data-state", "result", { timeout: TURN_BUDGET_MS });

  // The confirmation must NEVER have appeared for the read — the gate is
  // for mutations, not for looking.
  expect(
    await page.locator(CONFIRMATION).count(),
    "a read-only tool must never demand confirmation — consent is for actions that mutate",
  ).toBe(0);

  // The closing answer: real entity names, measured against the truth.
  const answerBubble = page.locator(`${MESSAGE}[data-role="assistant"]`).last();
  const answerText = await finalBubbleText(answerBubble, TURN_BUDGET_MS, "the entity answer");
  expect(
    answerText,
    "the user must never read the constraint machinery — JSON grammar in the bubble is the leak",
  ).not.toMatch(/\{\s*"action"|"text"\s*:|"tool"\s*:/);

  const truth = await realEntityNames();
  const cited = truth.filter((name) => answerText.toLowerCase().includes(name.toLowerCase()));
  expect(
    cited.length,
    `the answer must cite REAL entities — truth holds [${truth.slice(0, 6).join(", ")}…], the answer cited none. A generic deflection or a hallucinated catalog is the failure this slice exists to kill`,
  ).toBeGreaterThanOrEqual(2);

  // -- T3 — the gate holds: mutations still require confirmation -----------
  await composer.fill(`${marker} — ora apri la lavagna`);
  await composer.press("Enter");
  await expect(
    page.locator(CONFIRMATION),
    "the confirmation must surface for a mutating action — the invariant of the birth slice",
  ).toBeVisible({ timeout: TURN_BUDGET_MS });
  const modeBefore = await page.locator(AGENTIC_PAGE).getAttribute("data-mode");
  expect(modeBefore, "the mutation must never self-execute").not.toBe("lavagna");
  await page.locator(APPROVE).click();
  await expect(page.locator(AGENTIC_PAGE)).toHaveAttribute("data-mode", "lavagna", { timeout: 15_000 });
  // Drain the closing answer so the next turn starts clean.
  await finalBubbleText(page.locator(`${MESSAGE}[data-role="assistant"]`).last(), TURN_BUDGET_MS, "the canvas closing answer");

  // -- T4 — plain conversation unaffected ----------------------------------
  await composer.fill(`${marker} — e dimmi in una frase cosa hai appena fatto`);
  await composer.press("Enter");
  const plainText = await finalBubbleText(
    page.locator(`${MESSAGE}[data-role="assistant"]`).last(),
    TURN_BUDGET_MS,
    "the plain-conversation answer",
  );
  expect(plainText).not.toMatch(/\{\s*"action"|"text"\s*:|"tool"\s*:/);

  // -- T5 — memory: reload rebuilds the transcript --------------------------
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(BRAIN_STATUS)).toHaveAttribute("data-state", "ready", { timeout: LOAD_BUDGET_MS });
  await expect(
    page.locator(`${MESSAGE}[data-role="user"]`).first(),
    "the user message must survive the reload — the turn persisted server-side",
  ).toContainText(marker, { timeout: 30_000 });
  const assistantCount = await page.locator(`${MESSAGE}[data-role="assistant"]`).count();
  expect(assistantCount, "the assistant answers must rebuild after reload").toBeGreaterThanOrEqual(2);
});
