/**
 * ai-routes-canonization — Batch D3 spec: the ai service HTTP surface becomes
 * the governed taxonomy and nothing else.
 *
 * End-user results encoded here (never the mechanism):
 *
 *  1. SNAKE BIRTHS — the canonical actions answer through the generic proxy:
 *     ai_chat (SSE, incremental), ai_docs_search, ai_docs_document,
 *     ai_docs_index, ai_docs_index_status, ai_docs_reindex. One doctrine,
 *     snake_case everywhere — the kebab exception is illegal (user 2026-12-18).
 *  2. ACCEPT GUARD SURVIVES THE RENAME — ai_chat without an explicit SSE
 *     Accept token is still refused 406 before any work.
 *  3. KEBAB DEATH — /svc/nimue/api/v1/actions/ai-chat (the D2 kebab accident)
 *     answers 404.
 *  4. LEGACY DEATHS — every legacy RPC path answers 404 through the generic
 *     proxy: /svc/nimue/api/v1/ai/health|telemetry|embed|feedback,
 *     /svc/nimue/api/v1/ai/docs/index-status, /svc/nimue/api/v1/ai/reindex,
 *     /svc/nimue/api/v1/system/docs/search|document|index.
 *  5. FEEDBACK ERASED — the feature never had a requirement or a consumer
 *     (user ratification 2026-12-18): no thumbs buttons in the chat panel,
 *     no ai_feedback table in the ai schema.
 *  6. BROWSER GUARD — the assistant panel still streams the answer visibly
 *     after the rename (regression truth, passes before and after).
 *  7. INFRA GUARD — module-assets keeps serving the module bundles: infra
 *     routes are mechanically necessary, never touched by the taxonomy.
 *
 * Brain harness: the dev default llm_base_url is the fixed port 8080 — if a
 * real inference runtime occupies it the brain-dependent tests skip honestly
 * (pattern verbatim from ai-chat-sse-transport.spec.ts).
 */
import { test, expect, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { connect as tcpConnect } from "node:net";
import { extJsonStringify, extJsonParse } from "@primebrick/core/ext-json";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { getPool } from "./helpers/db";

const CHAT_ACTION = "/svc/nimue/api/v1/actions/ai_chat";
const KEBAB_CHAT = "/svc/nimue/api/v1/actions/ai-chat";

// ─── Scripted brain (verbatim pattern) ───────────────────────────────────────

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

async function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts).toString("utf8");
}

async function startScriptedBrain(
  port: number,
  cadenceMs: number,
): Promise<{ server: Server; close: () => Promise<void> }> {
  const words = "la risposta arriva un pezzo alla volta esattamente come deve".split(" ");
  const server = createServer((req, res) => {
    if (!req.url?.endsWith("/chat/completions") || req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    void readBody(req).then(() => {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      res.write(chunkDelta({ role: "assistant" }, null));
      let i = 0;
      const tick = () => {
        if (i < words.length) {
          res.write(chunkDelta({ content: (i === 0 ? "" : " ") + words[i] }, null));
          i += 1;
          setTimeout(tick, cadenceMs);
        } else {
          res.write(chunkDelta({}, "stop"));
          res.write("data: [DONE]\n\n");
          res.end();
        }
      };
      setTimeout(tick, cadenceMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    server,
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

// ─── The spec ────────────────────────────────────────────────────────────────

test.describe("ai routes canonization — Batch D3", () => {
  test.describe.configure({ mode: "serial", timeout: 120_000 });

  let brain: Server | null = null;
  let brainClose: (() => Promise<void>) | null = null;
  let brainAvailable = false;

  test.beforeAll(async () => {
    const port = 8080;
    const realBrainPresent = await probeTcp("localhost", port);
    if (realBrainPresent) return; // honest skip — the stub cannot displace it
    const started = await startScriptedBrain(port, 120);
    brain = started.server;
    brainClose = started.close;
    brainAvailable = true;
  });

  test.afterAll(async () => {
    if (brainClose) await brainClose();
    else brain?.close();
  });

  async function bootAuthedPage(page: Page) {
    await loginAsTestAdmin(page);
    const dialog = page.getByRole("dialog");
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.waitFor({ state: "hidden", timeout: WAIT_BUDGET_MS * 3 }).catch(() => {});
    }
  }

  // ── 1/2. canonical births: snake actions answer through the proxy ─────────

  test("snake birth: ai_chat streams SSE through the proxy", async ({ page }) => {
    test.skip(!brainAvailable, "a real inference runtime occupies the brain port — the stub cannot displace it");
    await bootAuthedPage(page);
    const res = await page.request.post(CHAT_ACTION, {
      headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
      data: { message: "dimmi qualcosa", history: [], tools: [] },
    });
    expect(res.status(), `ai_chat must exist and stream — the canonical snake surface (got ${res.status()})`).toBe(200);
    expect(res.headers()["content-type"] ?? "").toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain("text-delta");
  });

  test("accept guard survives the rename: ai_chat without SSE Accept is 406", async ({ page }) => {
    test.skip(!brainAvailable, "a real inference runtime occupies the brain port — the stub cannot displace it");
    await bootAuthedPage(page);
    const res = await page.request.post(CHAT_ACTION, {
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      data: { message: "dimmi qualcosa", history: [], tools: [] },
    });
    expect(res.status(), "the guard is part of the contract — it travels with the route").toBe(406);
  });

  test("snake births: the docs actions answer through the proxy", async ({ page }) => {
    await bootAuthedPage(page);

    const search = await page.request.post("/svc/nimue/api/v1/actions/ai_docs_search", {
      headers: { "Content-Type": "application/json" },
      data: { query: "entities", limit: 3 },
    });
    expect(search.status(), "ai_docs_search must answer").toBe(200);
    const searchData = extJsonParse<{ results: unknown[] }>(await search.text());
    expect(Array.isArray(searchData.results)).toBe(true);

    const index = await page.request.post("/svc/nimue/api/v1/actions/ai_docs_index", {
      headers: { "Content-Type": "application/json" },
      data: {},
    });
    expect(index.status(), "ai_docs_index must answer").toBe(200);
    const indexData = extJsonParse<{ repos: unknown[] }>(await index.text());
    expect(Array.isArray(indexData.repos)).toBe(true);

    const statusRes = await page.request.get("/svc/nimue/api/v1/actions/ai_docs_index_status");
    expect(statusRes.status(), "ai_docs_index_status must answer").toBe(200);

    // Existence + validation without triggering work: malformed bodies must
    // be refused 400 — pre-fix these same probes answer 404, never 400.
    const badDoc = await page.request.post("/svc/nimue/api/v1/actions/ai_docs_document", {
      headers: { "Content-Type": "application/json" },
      data: { wrong: "shape" },
    });
    expect(badDoc.status(), "ai_docs_document validates — 400 proves the route alive").toBe(400);

    const badReindex = await page.request.post("/svc/nimue/api/v1/actions/ai_docs_reindex", {
      headers: { "Content-Type": "application/json" },
      data: { mode: "definitely-not-a-mode" },
    });
    expect([400, 422], "ai_docs_reindex validates — never trigger a real reindex in a probe").toContain(badReindex.status());
  });

  // ── 3. kebab death ─────────────────────────────────────────────────────────

  test("kebab death: /actions/ai-chat answers 404 — one doctrine, no exceptions", async ({ page }) => {
    await bootAuthedPage(page);
    const res = await page.request.post(KEBAB_CHAT, {
      headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
      data: { message: "dimmi qualcosa", history: [], tools: [] },
    });
    expect(res.status(), "the kebab exception is illegal (user 2026-12-18)").toBe(404);
  });

  // ── 4. legacy deaths — every legacy RPC path 404 through the proxy ────────

  const LEGACY_DEATHS: { method: "GET" | "POST"; path: string }[] = [
    { method: "GET", path: "/svc/nimue/api/v1/ai/health" },
    { method: "GET", path: "/svc/nimue/api/v1/ai/telemetry" },
    { method: "POST", path: "/svc/nimue/api/v1/ai/embed" },
    { method: "POST", path: "/svc/nimue/api/v1/ai/feedback" },
    { method: "GET", path: "/svc/nimue/api/v1/ai/feedback" },
    { method: "GET", path: "/svc/nimue/api/v1/ai/docs/index-status" },
    { method: "POST", path: "/svc/nimue/api/v1/ai/reindex" },
    { method: "POST", path: "/svc/nimue/api/v1/system/docs/search" },
    { method: "POST", path: "/svc/nimue/api/v1/system/docs/document" },
    { method: "POST", path: "/svc/nimue/api/v1/system/docs/index" },
  ];

  for (const { method, path } of LEGACY_DEATHS) {
    test(`legacy death: ${method} ${path} answers 404`, async ({ page }) => {
      await bootAuthedPage(page);
      const res = method === "GET"
        ? await page.request.get(path)
        : await page.request.post(path, { headers: { "Content-Type": "application/json" }, data: {} });
      expect(res.status(), `${path} — the legacy surface is dead, no exceptions`).toBe(404);
    });
  }

  // ── 5. feedback erased — UI + DB truth ─────────────────────────────────────

  test("feedback erased: no thumbs buttons anywhere in the chat panel", async ({ page }) => {
    test.skip(!brainAvailable, "a real inference runtime occupies the brain port — the stub cannot displace it");
    await bootAuthedPage(page);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("ai-chat-toggle").click();
    const textarea = page.locator('textarea[placeholder*="Ask anything"]');
    await expect(textarea).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await textarea.fill("parlami");
    await textarea.press("Enter");
    await expect(page.getByText(/la risposta arriva/).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("ai-chat-feedback-up"),
      "the thumbs are gone — the feature never had a requirement or a consumer",
    ).toHaveCount(0);
    await expect(page.getByTestId("ai-chat-feedback-down")).toHaveCount(0);
  });

  test("feedback erased: the ai_feedback table no longer exists in the nimue schema", async () => {
    const pool = getPool();
    const res = await pool.query(
      `SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'nimue' AND table_name = 'ai_feedback'`,
    );
    expect(res.rows[0].n, "the table dies with the feature — no orphan data structures").toBe(0);
  });

  // ── 6. browser guard — streaming still works end-user after the rename ────

  test("browser guard: the assistant panel streams the answer visibly", async ({ page }) => {
    test.skip(!brainAvailable, "a real inference runtime occupies the brain port — the stub cannot displace it");
    await bootAuthedPage(page);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("ai-chat-toggle").click();
    const textarea = page.locator('textarea[placeholder*="Ask anything"]');
    await expect(textarea).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const streamHost = page.getByTestId("sheet-secondary-pane").or(page.locator("body"));
    await textarea.fill("parlami del prodotto");
    await textarea.press("Enter");
    const samples: string[] = [];
    const finalText = "la risposta arriva un pezzo alla volta";
    for (let i = 0; i < 60; i++) {
      const text = (await streamHost.textContent()) ?? "";
      if (!samples.includes(text)) samples.push(text);
      if (text.includes(finalText)) break;
      await page.waitForTimeout(60);
    }
    expect(
      samples.length,
      `the user must WATCH the answer grow after the rename too (got ${samples.length} states)`,
    ).toBeGreaterThan(3);
  });

  // ── 7. infra guard — module-assets untouched by the taxonomy ──────────────

  test("infra guard: module-assets keeps serving the module bundle", async ({ page }) => {
    await bootAuthedPage(page);
    const res = await page.request.get("/svc/nimue/api/v1/module-assets/ai-pages.js");
    expect(res.status(), "infra routes are mechanically necessary — never touched").toBe(200);
    expect(res.headers()["content-type"] ?? "").toContain("javascript");
  });
});
