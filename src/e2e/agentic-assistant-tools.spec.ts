import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { connect as tcpConnect } from "node:net";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { installVirtualAuthenticator } from "./helpers/webauthn";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { simulateMachineWithoutWebGPU } from "./helpers/webgpu-absent";

/**
 * Agentic assistant — the WIRE-DRIVEN ELEMENTS end-user contract (L1.c).
 *
 * L1.b connected the cable. This spec codifies what happens when the brain
 * asks the page to ACT: tool calls travel the wire as first-class events,
 * the chrome renders them honestly, and the execution is gated behind the
 * user's explicit approval — the assistant never acts alone.
 *
 * Fixture design (zero-touch, same doctrine as L1.b): a scripted
 * OpenAI-compatible stub brain binds the very port the service targets.
 * The script is the honest shape of a real model turn:
 *   completion 1 → a tool_call for open_canvas (the page's own UI tool)
 *   completion 2 → the final text answer (after the loop resubmission)
 * Everything between the two completions is the REAL machinery: the ai
 * service orchestrator, the SSE wire, the normalization layer, the chrome,
 * the caller-driven loop resubmission. Nothing is mocked in the middle.
 *
 * End-user contract:
 *   T1 — the brain's tool request surfaces as a confirmation element in the
 *        transcript with approve/decline affordances; the action does NOT
 *        happen before the user decides — never an assistant acting alone;
 *   T2 — approve: the canvas ACTUALLY OPENS (the layout mode flips — the
 *        end-user truth, not a mechanism), the loop resubmits, and the
 *        final answer streams into the transcript;
 *   T3 — decline: the canvas stays closed, the loop completes gracefully
 *        with the final answer — dismissal is a first-class answer, never
 *        an error, never a stuck spinner;
 *   T4 — the wire truth persists server-side: the assistant row carries the
 *        tool call, the caller-executed result rides a tool row.
 */

const ASSISTANT_URL = "/system/nimue/assistant";
const COMPOSER = '[data-testid="agentic-chat-composer"]';
const MESSAGE = '[data-testid="agentic-chat-message"]';
const CONFIRMATION = '[data-testid="agentic-chat-confirmation"]';
const APPROVE = '[data-testid="agentic-chat-confirm-approve"]';
const DECLINE = '[data-testid="agentic-chat-confirm-decline"]';
const PAGE_ROOT = '[data-testid="agentic-page"]';
const TOOL_ELEMENT = '[data-testid="agentic-chat-tool"]';

const WIRE_BUDGET_MS = WAIT_BUDGET_MS * 5;
const CONFIG_LIST = "/svc/nimue/api/v1/entities/config_entry/list";
const FINAL_ANSWER = "Ecco la lavagna, aperta per te";

type Page = import("@playwright/test").Page;

async function getBrainUrl(page: Page): Promise<URL> {
  const res = await page.request.get(CONFIG_LIST);
  const text = await res.text();
  if (!res.ok()) {
    throw new Error(`config_entry list unreadable: status ${res.status()} — ${text.slice(0, 160)}`);
  }
  const data = extJsonParse<{ config_entries: { key: string; value: string | null }[] }>(text);
  const row = data.config_entries.find((r) => r.key === "llm_base_url");
  return new URL(row?.value ?? "http://localhost:8080/v1");
}

function probeTcp(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tcpConnect({ host, port, timeout: 1500 });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => { socket.destroy(); resolve(false); });
  });
}

function sseChunk(obj: unknown): string {
  return `data: ${extJsonStringify(obj)}\n\n`;
}

function chunkDelta(delta: Record<string, unknown>, finishReason: string | null): string {
  return sseChunk({
    id: "chatcmpl-stub",
    object: "chat.completion.chunk",
    created: 1,
    model: "stub",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
}

/**
 * The scripted brain — completion 1 asks for open_canvas in the exact
 * OpenAI streaming tool_call shape, completion 2 streams the final text.
 * Stateful by request order: the caller-driven loop resubmission IS the
 * second completion — if it never arrives, the final answer never exists
 * and the spec fails honestly.
 */
async function startScriptedBrain(port: number): Promise<{ server: Server; requests: number }> {
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url?.endsWith("/chat/completions")) {
      requests++;
      const n = requests;
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      if (n === 1) {
        // First completion — the brain asks the page to open the canvas.
        res.write(chunkDelta({
          role: "assistant",
          content: null,
          tool_calls: [{
            index: 0,
            id: "call_open_canvas_1",
            type: "function",
            function: { name: "open_canvas", arguments: "" },
          }],
        }, null));
        res.write(chunkDelta({ tool_calls: [{ index: 0, function: { arguments: "{}" } }] }, null));
        res.write(chunkDelta({}, "tool_calls"));
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      // Subsequent completions — the loop resubmission arrived: answer in text.
      const words = FINAL_ANSWER.split(" ");
      let i = 0;
      const push = () => {
        if (i < words.length) {
          const delta: Record<string, unknown> = { content: (i === 0 ? "" : " ") + words[i] };
          if (i === 0) delta.role = "assistant";
          res.write(chunkDelta(delta, null));
          i++;
          setTimeout(push, 5);
        } else {
          res.write(chunkDelta({}, "stop"));
          res.write("data: [DONE]\n\n");
          res.end();
        }
      };
      push();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(extJsonStringify({ object: "list", data: [] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, resolve);
  });
  return { server, requests };
}

async function sendMessage(page: Page, text: string) {
  const textarea = page.locator(`${COMPOSER} textarea`);
  const submit = page.locator(`${COMPOSER} button[type="submit"], ${COMPOSER} form button`).last();
  await textarea.fill(text);
  await expect(submit, "composer must hydrate before the user gesture").toBeEnabled({ timeout: WAIT_BUDGET_MS });
  await textarea.press("Enter");
}

test.describe("agentic assistant — wire-driven elements contract (L1.c)", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(async ({ context }) => {
    await simulateMachineWithoutWebGPU(context);
    await installVirtualAuthenticator(context);
    test.setTimeout(150_000);
  });

  async function settleEnforcer(page: Page) {
    const dialog = page.getByRole("dialog");
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.waitFor({ state: "hidden", timeout: WAIT_BUDGET_MS * 3 }).catch(() => {});
    }
  }

  async function boot(page: Page) {
    await loginAsTestAdmin(page);
    await settleEnforcer(page);
    const brain = await getBrainUrl(page);
    const brainPort = Number(brain.port || 80);
    const brainPresent = await probeTcp(brain.hostname, brainPort);
    test.skip(brainPresent, `a real inference runtime answers at ${brain.host} — the stub cannot displace it`);
    const { server } = await startScriptedBrain(brainPort);
    await page.goto(ASSISTANT_URL);
    await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS * 4 });
    return server;
  }

  test("T1+T2 — approve: confirmation gates the action, then the canvas really opens and the answer streams", async ({ page }) => {
    const server = await boot(page);
    try {
      await sendMessage(page, `apri la lavagna per me run${Date.now()}`);

      // T1 — the tool request surfaces as a confirmation element with both
      // affordances — and NOTHING has happened yet: the canvas is still closed.
      await expect(
        page.locator(CONFIRMATION),
        "the brain's tool request must surface as an in-transcript confirmation — never silent execution",
      ).toBeVisible({ timeout: WIRE_BUDGET_MS });
      await expect(page.locator(APPROVE)).toBeVisible();
      await expect(page.locator(DECLINE)).toBeVisible();
      await expect(page.locator(PAGE_ROOT), "the action must NOT happen before the user decides").toHaveAttribute(
        "data-mode",
        "conversation",
      );

      // T2 — approve: the canvas REALLY opens (layout mode is the end-user
      // truth), the loop resubmits, the final answer streams in.
      await page.locator(APPROVE).click();
      await expect(page.locator(PAGE_ROOT), "approval must actually open the canvas — the user sees it happen").toHaveAttribute(
        "data-mode",
        "lavagna",
        { timeout: WAIT_BUDGET_MS },
      );
      const bubbles = page.locator(MESSAGE);
      await expect(
        bubbles.last(),
        "the loop continuation must stream the final answer into the transcript",
      ).toContainText(FINAL_ANSWER, { timeout: WIRE_BUDGET_MS });

      // And the tool element in the transcript shows the completed truth —
      // the user can always see what the assistant did.
      await expect(page.locator(TOOL_ELEMENT).first(), "the tool element must remain visible as the record of what happened").toBeVisible();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("T3 — decline: the canvas stays closed and the loop completes gracefully", async ({ page }) => {
    const server = await boot(page);
    try {
      await sendMessage(page, `apri la lavagna ma poi rifiuto run${Date.now()}`);
      await expect(page.locator(CONFIRMATION)).toBeVisible({ timeout: WIRE_BUDGET_MS });

      await page.locator(DECLINE).click();
      await expect(page.locator(PAGE_ROOT), "decline must never open the canvas").toHaveAttribute("data-mode", "conversation");
      const bubbles = page.locator(MESSAGE);
      await expect(
        bubbles.last(),
        "even a declined tool lets the brain close the turn — dismissal is a first-class answer",
      ).toContainText(FINAL_ANSWER, { timeout: WIRE_BUDGET_MS });
      // The confirmation is consumed — never a stuck pending state.
      await expect(page.locator(APPROVE), "the confirmation must be consumed after the decision").toBeHidden();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("T4 — the wire truth persists: tool call on the assistant row, result on a tool row", async ({ page }) => {
    const server = await boot(page);
    try {
      const marker = `persist${Date.now()}`;
      await sendMessage(page, `apri la lavagna ${marker}`);
      await expect(page.locator(CONFIRMATION)).toBeVisible({ timeout: WIRE_BUDGET_MS });
      await page.locator(APPROVE).click();
      await expect(page.locator(MESSAGE).last()).toContainText(FINAL_ANSWER, { timeout: WIRE_BUDGET_MS });

      await expect
        .poll(
          async () => {
            // Batch D1 retired the bespoke routes — the canonical ownership-
            // scoped entity surface is the server-truth probe.
            const convs = await page.request.get("/svc/nimue/api/v1/entities/ai_conversation/list?page_size=100&page=1").then(async (r) => {
              const d = await r.text().then((t) => extJsonParse<{ rows: { uuid: string; title: string }[] }>(t));
              return d.rows;
            });
            for (const c of convs) {
              if (!c.title.includes(marker.slice(0, 10))) continue;
              const detail = await page.request.get(
                `/svc/nimue/api/v1/entities/ai_message/list?page_size=200&page=1&filters[0][field]=conversation_uuid&filters[0][op]=%3D&filters[0][value]=${c.uuid}`,
              ).then(async (r) => {
                const d = await r.text().then((t) =>
                  extJsonParse<{ rows: { role: string; content: Record<string, unknown> }[] }>(t),
                );
                return d.rows;
              });
              const assistantWithTools = detail.some(
                (m) => m.role === "assistant" && Array.isArray(m.content?.tool_calls) && (m.content.tool_calls as unknown[]).length > 0,
              );
              const toolRow = detail.some((m) => m.role === "tool" && m.content?.tool_name === "open_canvas");
              if (assistantWithTools && toolRow) return true;
            }
            return false;
          },
          { timeout: WAIT_BUDGET_MS, message: "the wire truth must persist: tool call on the assistant row, result on a tool row" },
        )
        .toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
