/**
 * ai-chat-sse-transport — Batch D2 spec: SSE as a declared, governed
 * streaming contract through the ONE service proxy.
 *
 * End-user results encoded here (never the mechanism):
 *  1. TRANSPORT TRUTH — POST /svc/ai/api/v1/actions/ai-chat streams SSE
 *     INCREMENTALLY through the generic service proxy: events arrive in
 *     separate network reads, never as one end-of-world blob (proof that
 *     the proxy pipes instead of buffering).
 *  2. ACCEPT GUARD — the same POST without an explicit
 *     `Accept: text/event-stream` token is refused with 406: a client that
 *     does not know what SSE is can never consume the answer honestly.
 *  3. LEGACY DEATH — POST /api/v1/ai/chat (the bespoke hardcoded proxy
 *     namespace) answers 404 through the BE.
 *  4. BROWSER END-USER — the assistant panel streams the answer visibly:
 *     the user watches partial text grow, never a frozen-then-complete blob.
 *  5. SURVIVORS — the non-streaming legacy-namespace consumers (feedback,
 *     index-status) keep working through the generic proxy after the
 *     special SSE proxy dies.
 *
 * Brain: the scripted OpenAI-compatible stub (pattern verbatim from
 * agentic-assistant-sessions.spec.ts) — deterministic word-by-word chunks
 * on a cadence the spec controls. If a REAL inference runtime occupies the
 * configured port the suite skips honestly — the stub cannot displace it.
 */
import { test, expect, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { connect as tcpConnect } from "node:net";
import { extJsonStringify, extJsonParse } from "@primebrick/core/ext-json";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const CONFIG_LIST = "/api/v1/system/config_entries/list";
const CHAT_ACTION = "/svc/ai/api/v1/actions/ai-chat";
const LEGACY_CHAT = "/api/v1/ai/chat";

// ─── Scripted brain (verbatim pattern — cadence parameterized) ──────────────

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

async function startScriptedBrain(port: number, wordCadenceMs: number): Promise<{ server: Server }> {
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url?.endsWith("/chat/completions")) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      const answer = "la risposta arriva un pezzo alla volta sempre";
      const words = answer.split(" ");
      let i = 0;
      const push = () => {
        if (i < words.length) {
          const delta: Record<string, unknown> = { content: (i === 0 ? "" : " ") + words[i] };
          if (i === 0) delta.role = "assistant";
          res.write(chunkDelta(delta, null));
          i++;
          setTimeout(push, wordCadenceMs);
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

async function getBrainUrl(page: Page): Promise<URL> {
  const res = await page.request.get(CONFIG_LIST);
  const data = extJsonParse<{ config_entries: { key: string; value: string | null }[] }>(await res.text());
  const row = data.config_entries.find((r) => r.key === "llm_base_url");
  return new URL(row?.value ?? "http://localhost:8080/v1");
}

// ─── The spec ────────────────────────────────────────────────────────────────

test.describe("ai chat SSE transport — Batch D2", () => {
  test.describe.configure({ mode: "serial", timeout: 120_000 });

  let brain: Server | null = null;
  let brainAvailable = false;

  test.beforeAll(async () => {
    // The brain probe does not need a session — the default is a fixed port.
    const port = 8080;
    const realBrainPresent = await probeTcp("localhost", port);
    if (realBrainPresent) return; // honest skip — the stub cannot displace it
    const started = await startScriptedBrain(port, 30);
    brain = started.server;
    brainAvailable = true;
  });

  test.afterAll(async () => {
    brain?.close();
  });

  async function bootAuthedPage(page: Page) {
    await loginAsTestAdmin(page);
    const dialog = page.getByRole("dialog");
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.waitFor({ state: "hidden", timeout: WAIT_BUDGET_MS * 3 }).catch(() => {});
    }
  }

  test("transport truth: the generic proxy streams the chat action incrementally", async ({ page }) => {
    test.skip(!brainAvailable, "a real inference runtime occupies the brain port — the stub cannot displace it");
    await bootAuthedPage(page);

    const res = await page.request.post(CHAT_ACTION, {
      headers: { "Accept": "text/event-stream", "Content-Type": "application/json" },
      data: { message: "dimmi qualcosa", history: [], tools: [] },
    });
    expect(res.status(), `the chat action must exist on the canonical actions surface (got ${res.status()})`).toBe(200);
    expect(res.headers()["content-type"] ?? "").toContain("text/event-stream");

    // Incremental proof — read the body in slices from the fetch response
    // node-side. page.request buffers by design, so the discrimination rides
    // a raw undici-style fetch inside the browser context instead: the
    // browser fetch exposes the real chunked stream.
    const proof = await page.evaluate(async (url) => {
      const response = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "Accept": "text/event-stream", "Content-Type": "application/json" },
        body: JSON.stringify({ message: "dimmi qualcosa", history: [], tools: [] }),
      });
      if (!response.ok || !response.body) return { error: `status ${response.status}`, readsWithEvents: 0, events: 0 };
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let carry = "";
      let readsWithEvents = 0;
      let events = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        const found = (carry + text).split("\n\n").filter((f) => f.startsWith("event:") || f.startsWith("data:"));
        if (found.length > 0) readsWithEvents++;
        events += found.length;
        carry = text.slice(-40);
      }
      return { readsWithEvents, events };
    }, CHAT_ACTION);

    expect(proof.error ?? "ok", `stream must open (got ${JSON.stringify(proof)})`).toBe("ok");
    expect(proof.events, "the stream must carry text-delta events").toBeGreaterThan(3);
    expect(
      proof.readsWithEvents,
      `INCREMENTAL TRUTH: events must arrive across MULTIPLE network reads — one single read means the proxy buffered the whole stream (got ${proof.readsWithEvents} reads for ${proof.events} events)`,
    ).toBeGreaterThan(1);
  });

  test("accept guard: missing or wrong Accept is refused with 406", async ({ page }) => {
    await bootAuthedPage(page);
    for (const accept of ["application/json", "*/*"]) {
      const res = await page.request.post(CHAT_ACTION, {
        headers: { "Accept": accept, "Content-Type": "application/json" },
        data: { message: "test", history: [], tools: [] },
      });
      expect(res.status(), `Accept '${accept}' must be refused — the route is streaming by construction`).toBe(406);
    }
  });

  test("legacy death: POST /api/v1/ai/chat answers 404 through the BE", async ({ page }) => {
    await bootAuthedPage(page);
    const res = await page.request.post(LEGACY_CHAT, {
      headers: { "Accept": "text/event-stream", "Content-Type": "application/json" },
      data: { message: "test", history: [], tools: [] },
    });
    expect(res.status(), "the bespoke hardcoded SSE proxy namespace must be dead").toBe(404);
  });

  test("browser end-user: the assistant panel streams the answer visibly", async ({ page }) => {
    test.skip(!brainAvailable, "a real inference runtime occupies the brain port — the stub cannot displace it");
    await bootAuthedPage(page);

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("ai-chat-toggle").click();
    // The composer is addressed by its stable translated placeholder —
    // the sheet host carries no panel testid of its own.
    const textarea = page.locator('textarea[placeholder*="Ask anything"]');
    await expect(textarea).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const streamHost = page.getByTestId("sheet-secondary-pane").or(page.locator("body"));
    await textarea.fill("parlami del prodotto");
    await textarea.press("Enter");

    // Sample the streaming surface while the answer grows — distinct
    // intermediate values ARE the visible-streaming proof (a frozen-then-
    // complete blob yields exactly two states: empty and final).
    const samples: string[] = [];
    const finalText = "la risposta arriva un pezzo alla volta sempre";
    for (let i = 0; i < 60; i++) {
      const text = (await streamHost.textContent()) ?? "";
      if (!samples.includes(text)) samples.push(text);
      if (text.includes(finalText)) break;
      await page.waitForTimeout(60);
    }
    expect(
      samples.length,
      `the user must WATCH the answer grow — distinct intermediate render states, never a frozen blob (got ${samples.length} states)`,
    ).toBeGreaterThan(3);
    await expect(page.getByText(/la risposta arriva/).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("survivors: feedback and index-status ride the generic proxy after the special proxy dies", async ({ page }) => {
    await bootAuthedPage(page);
    const statusRes = await page.request.get("/svc/ai/api/v1/ai/docs/index-status");
    expect(statusRes.status(), "index-status must survive on the generic proxy").toBe(200);

    const feedbackRes = await page.request.post("/svc/ai/api/v1/ai/feedback", {
      headers: { "Content-Type": "application/json" },
      data: { message_uuid: "00000000-0000-0000-0000-000000000000", rating: "up" },
    });
    // The uuid is bogus — a 4xx domain answer PROVES the route reached the
    // service through the generic proxy; only a 404 ROUTE_NOT_FOUND or 502
    // would mean the transport broke.
    const body = await feedbackRes.text();
    expect(
      feedbackRes.status() === 404 && body.includes("ROUTE_NOT_FOUND"),
      `feedback transport must survive — got ${feedbackRes.status()}: ${body.slice(0, 120)}`,
    ).toBe(false);
    expect(feedbackRes.status()).not.toBe(502);
  });
});
