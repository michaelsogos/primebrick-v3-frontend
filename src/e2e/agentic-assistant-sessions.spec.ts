import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { connect as tcpConnect } from "node:net";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { installVirtualAuthenticator } from "./helpers/webauthn";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { simulateMachineWithoutWebGPU } from "./helpers/webgpu-absent";

/**
 * Agentic assistant — the DURABLE MEMORY end-user contract (L1.d).
 *
 * Every turn since L1.b persists server-side before the brain is even
 * consulted. This spec codifies what that durability means for the user:
 * the conversation survives the page reload — the sessions panel lists it,
 * clicking rebuilds the transcript, and the next message continues the
 * SAME conversation rather than orphaning a new one.
 *
 * Fixture: the same zero-touch doctrine as L1.b/L1.c — a scripted
 * OpenAI-compatible brain binds the very port the service targets. The
 * script answers plain text (no tools): durability is the subject here,
 * and the tool-part reconstruction is exercised on the L1.c persisted
 * rows where they exist.
 *
 * End-user contract:
 *   D1 — after a turn, the sessions panel lists the conversation (never
 *        the empty state again) with a title the user recognizes;
 *   D2 — reload the page, click the session row: the transcript rebuilds —
 *        user bubble and assistant answer, same text, same order;
 *   D3 — a new message after reload CONTINUES the same conversation
 *        server-side — no orphaned duplicate conversation is born;
 *   D4 — the new-conversation action resets to the honest empty state, and
 *        the next message starts a genuinely new conversation;
 *   D5 — tool parts survive the reload: the persisted open_canvas record
 *        renders in the rebuilt transcript as the proof of what happened.
 */

const ASSISTANT_URL = "/system/nimue/assistant";
const COMPOSER = '[data-testid="agentic-chat-composer"]';
const MESSAGE = '[data-testid="agentic-chat-message"]';
const SESSIONS_PANE = '[data-testid="agentic-sessions-pane"]';
const SESSION_ROW = '[data-testid="agentic-session-row"]';
const SESSION_NEW = '[data-testid="agentic-session-new"]';
const CHAT_EMPTY = '[data-testid="agentic-chat-empty"]';
const TOOL_ELEMENT = '[data-testid="agentic-chat-tool"]';

const WIRE_BUDGET_MS = WAIT_BUDGET_MS * 5;
const CONFIG_LIST = "/svc/nimue/api/v1/entities/config_entry/list";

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
 * The scripted brain — every completion streams a text answer echoing the
 * request number, so each turn has a recognizable distinct text. The wire
 * flow in between is the real machinery end to end.
 */
async function startScriptedBrain(port: number, opts?: { withToolCall?: boolean }): Promise<{ server: Server }> {
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url?.endsWith("/chat/completions")) {
      requests++;
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      if (opts?.withToolCall && requests === 1) {
        // First completion — the brain asks the page to open the canvas,
        // exactly the L1.c shape: the loop resubmission is the next request.
        res.write(chunkDelta({
          role: "assistant",
          content: null,
          tool_calls: [{ index: 0, id: "call_open_canvas_1", type: "function", function: { name: "open_canvas", arguments: "" } }],
        }, null));
        res.write(chunkDelta({ tool_calls: [{ index: 0, function: { arguments: "{}" } }] }, null));
        res.write(chunkDelta({}, "tool_calls"));
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      const answer = `Risposta del cervello numero ${requests}`;
      const words = answer.split(" ");
      let i = 0;
      const push = () => {
        if (i < words.length) {
          const delta: Record<string, unknown> = { content: (i === 0 ? "" : " ") + words[i] };
          if (i === 0) delta.role = "assistant";
          res.write(chunkDelta(delta, null));
          i++;
          setTimeout(push, 4);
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
  return { server };
}

async function sendMessage(page: Page, text: string) {
  const textarea = page.locator(`${COMPOSER} textarea`);
  await textarea.fill(text);
  await expect(textarea, "composer must hydrate before the user gesture").toBeEnabled({ timeout: WAIT_BUDGET_MS });
  await textarea.press("Enter");
}

async function boot(page: Page, opts?: { withToolCall?: boolean }): Promise<Server> {
  await loginAsTestAdmin(page);
  const dialog = page.getByRole("dialog");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.waitFor({ state: "hidden", timeout: WAIT_BUDGET_MS * 3 }).catch(() => {});
  }
  const brain = await getBrainUrl(page);
  const brainPort = Number(brain.port || 80);
  const brainPresent = await probeTcp(brain.hostname, brainPort);
  test.skip(brainPresent, `a real inference runtime answers at ${brain.host} — the stub cannot displace it`);
  const { server } = await startScriptedBrain(brainPort, opts);
  await page.goto(ASSISTANT_URL);
  await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS * 4 });
  return server;
}

test.describe("agentic assistant — durable memory contract (L1.d)", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(async ({ context }) => {
    await simulateMachineWithoutWebGPU(context);
    await installVirtualAuthenticator(context);
    test.setTimeout(180_000);
  });

  /** Server-side truth probe — the canonical ownership-scoped entity surface
 * (batch D1 retired the bespoke /api/v1/ai/conversations routes). */
async function countConversationsWithMarker(page: import("@playwright/test").Page, marker: string): Promise<number> {
  const params = new URLSearchParams({ page_size: "50", page: "1" });
  const r = await page.request.get(`/svc/nimue/api/v1/entities/ai_conversation/list?${params.toString()}`);
  const d = await r.text().then((t) => extJsonParse<{ rows: { uuid: string; title: string }[] }>(t));
  return (d.rows ?? []).filter((c) => c.title?.includes(marker.slice(0, 10))).length;
}

test("D1-D3 — the conversation survives the reload: listed, rebuilt, continued", async ({ page }) => {
    const server = await boot(page);
    try {
      const marker = `memoria${Date.now()}`;
      await sendMessage(page, `primo messaggio ${marker}`);
      await expect(page.locator(MESSAGE).last(), "the first answer must stream").toContainText("Risposta del cervello", {
        timeout: WIRE_BUDGET_MS,
      });

      // D1 — the sessions panel lists the conversation with a recognizable title.
      await expect(
        page.locator(SESSION_ROW).first(),
        "the sessions panel must list the conversation after the first turn — never the empty state again",
      ).toBeVisible({ timeout: WAIT_BUDGET_MS });
      await expect(page.locator(SESSIONS_PANE), "the title must let the user recognize their conversation").toContainText(
        marker.slice(0, 12),
      );

      // D2 — reload: the transcript is gone from the live page but the session
      // is still listed; clicking it rebuilds the transcript identically.
      await page.goto(ASSISTANT_URL);
      await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS * 4 });
      await expect(page.locator(SESSION_ROW).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
      await page.locator(SESSION_ROW).first().click();
      const bubbles = page.locator(MESSAGE);
      await expect(
        bubbles.first(),
        "the rebuilt transcript must show the user's own message",
      ).toContainText(`primo messaggio ${marker}`, { timeout: WAIT_BUDGET_MS });
      await expect(
        bubbles.last(),
        "the rebuilt transcript must show the assistant's answer",
      ).toContainText("Risposta del cervello", { timeout: WAIT_BUDGET_MS });

      // D3 — a new message continues the SAME conversation server-side.
      const convsBefore = await countConversationsWithMarker(page, marker);
      expect(convsBefore, "exactly one conversation carries the marker before the follow-up").toBe(1);

      await sendMessage(page, `secondo messaggio ${marker}`);
      await expect(page.locator(MESSAGE).last(), "the follow-up answer must stream").toContainText("Risposta del cervello", {
        timeout: WIRE_BUDGET_MS,
      });

      await expect
        .poll(
          async () => {
            const convs = await countConversationsWithMarker(page, marker);
            return convs;
          },
          {
            timeout: WAIT_BUDGET_MS,
            message: "the follow-up must NOT birth a duplicate conversation — continuity is the contract",
          },
        )
        .toBe(1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("D4 — new conversation resets to the honest empty state and starts genuinely new", async ({ page }) => {
    const server = await boot(page);
    try {
      const marker = `reset${Date.now()}`;
      await sendMessage(page, `turno iniziale ${marker}`);
      await expect(page.locator(MESSAGE).last()).toContainText("Risposta del cervello", { timeout: WIRE_BUDGET_MS });
      await expect(page.locator(SESSION_ROW).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });

      await page.locator(SESSION_NEW).click();
      await expect(
        page.locator(CHAT_EMPTY),
        "new conversation must return the honest empty state — no residue of the previous transcript",
      ).toBeVisible({ timeout: WAIT_BUDGET_MS });

      const marker2 = `nuova${Date.now()}`;
      await sendMessage(page, `altro giro ${marker2}`);
      await expect(page.locator(MESSAGE).last()).toContainText("Risposta del cervello", { timeout: WIRE_BUDGET_MS });

      await expect
        .poll(
          async () => {
            return {
              first: await countConversationsWithMarker(page, marker),
              second: await countConversationsWithMarker(page, marker2),
            };
          },
          { timeout: WAIT_BUDGET_MS, message: "two genuinely distinct conversations must exist server-side" },
        )
        .toEqual({ first: 1, second: 1 });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("D5 — tool parts survive the reload: the persisted record renders in the rebuilt transcript", async ({ page }) => {
    // Self-contained premise: this very test drives the full L1.c loop —
    // the brain asks open_canvas, the user approves, the answer streams.
    // Only THEN does the reload prove the reconstruction: the premise can
    // never be missing because the test IS its own premise.
    const server = await boot(page, { withToolCall: true });
    try {
      const marker = `toolmem${Date.now()}`;
      await sendMessage(page, `apri la lavagna ${marker}`);
      await expect(
        page.locator('[data-testid="agentic-chat-confirmation"]'),
        "the tool request must surface for approval first",
      ).toBeVisible({ timeout: WIRE_BUDGET_MS });
      await page.locator('[data-testid="agentic-chat-confirm-approve"]').click();
      await expect(page.locator(MESSAGE).last(), "the loop answer must stream").toContainText("Risposta del cervello", {
        timeout: WIRE_BUDGET_MS,
      });

      // The reload — the live state dies, only the persisted truth remains.
      // The approved open_canvas survives too (the layout truth is durable):
      // the page reopens in lavagna mode, where sessions live behind the FAB
      // overlay by design (AE-D4) — the user clicks it, exactly like the test.
      await page.goto(ASSISTANT_URL);
      await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS * 4 });
      await page.locator('[data-testid="agentic-sessions-fab"]').click();
      const row = page.locator(SESSION_ROW, { hasText: marker.slice(0, 12) }).first();
      await expect(row, "the tool-carrying conversation must be listed").toBeVisible({ timeout: WAIT_BUDGET_MS });
      await row.click();
      await expect(
        page.locator(TOOL_ELEMENT).first(),
        "the persisted tool part must render in the rebuilt transcript — the record of what the assistant did survives",
      ).toBeVisible({ timeout: WAIT_BUDGET_MS });
      await expect(page.locator(TOOL_ELEMENT).first(), "the resolution truth survives too — completed, never pending").toHaveAttribute(
        "data-state",
        "result",
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

});
