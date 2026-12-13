/**
 * ai-bench-smoke — THE measurement machine, first light.
 *
 * End-user contract (the user is the bench operator): a persistent browser
 * on C: loads the first candidate brain (DeepSeek-R1-Distill-Qwen-1.5B-ONNX)
 * into WebGPU, generates, and the run produces REAL measured numbers —
 * never assumed: webgpu availability, model load, thinking visibly separated
 * in the output stream, ttft, tokens/sec, and a JSON report artifact on C:.
 *
 * Doctrine: persistent profile so multi-GB model downloads survive across
 * runs; headed always; evidence polling, never blind sleeps. The spec is
 * the deliverable — sharpened as evidence arrives, never a throwaway probe.
 */
import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import { extJsonStringify } from "@primebrick/core/ext-json";
import { startBenchServer } from "./bench/serve.mjs";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { mkdirSync, writeFileSync } from "node:fs";

const PROFILE_DIR = "C:/primebrick-bench/browser-profile";
const RESULTS_DIR = "C:/primebrick-bench/results";
const CDP_PORT = 9334; // bench-dedicated — never the dev-stack session (9333)
const MODEL_LOAD_LONG_POLL_MS = 18 * 60 * 1000; // declared: first-run multi-GB model download/load
const GENERATION_LONG_POLL_MS = 5 * 60 * 1000; // declared: one bounded WebGPU generation

// First run downloads ~1.3GB of model — the deadline is generous on purpose;
// warm runs complete in a couple of minutes. Evidence polling inside.
test.setTimeout(20 * 60 * 1000);

let server: Awaited<ReturnType<typeof startBenchServer>>;
let context: BrowserContext;
let page: Page;

test.beforeAll(async () => {
  server = await startBenchServer();
  mkdirSync(PROFILE_DIR, { recursive: true });
  mkdirSync(RESULTS_DIR, { recursive: true });
  context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: "msedge",
    headless: false,
    args: [`--remote-debugging-port=${CDP_PORT}`],
  });
  page = context.pages()[0] ?? (await context.newPage());
});

test.afterAll(async () => {
  // The session is deliberately left alive for observation and reuse —
  // closing the server only frees the measurement instrument's port.
  await server?.close();
});

test("bench smoke — DeepSeek-1.5B measured end-to-end in WebGPU", async () => {
  await page.goto(`http://127.0.0.1:${server.port}/bench-page.html`);

  // 1. WebGPU adapter present in the measurement browser
  await expect(page.locator("[data-bench='webgpu-yes']")).toBeVisible({ timeout: WAIT_BUDGET_MS });

  // 2. Model load completes (download progress visible en route)
  await expect(page.locator("[data-bench='model-ready']")).toBeVisible({ timeout: MODEL_LOAD_LONG_POLL_MS });

  // 3. Generation completes with measured numbers on screen
  await expect(page.locator("[data-bench='done']")).toBeVisible({ timeout: GENERATION_LONG_POLL_MS });

  // 4. The output visibly separated thinking from answer — the spec feature
  await expect(page.locator("[data-bench='thinking-detected']")).toBeVisible({ timeout: WAIT_BUDGET_MS });

  // 5. Measurements are real positive numbers, and the report artifact lands on C:
  const result = await page.evaluate(() => (window as unknown as { __benchResult: unknown }).__benchResult);
  expect(result).toBeTruthy();
  const r = result as {
    model: string; ttft_ms: number; tokens_per_sec: number; output_tokens: number;
    thinking_detected: boolean; dtype: string; load_ms: number; vram_note?: string;
  };
  expect(r.ttft_ms).toBeGreaterThan(0);
  expect(r.tokens_per_sec).toBeGreaterThan(0);
  expect(r.output_tokens).toBeGreaterThan(0);
  expect(r.thinking_detected).toBe(true);
  const out = `${RESULTS_DIR}/bench-${r.model.replace(/[^a-z0-9]+/gi, "_")}-${Date.now()}.json`;
  writeFileSync(out, extJsonStringify({ ...r, measured_at: new Date().toISOString() }, 2));
  console.log(`BENCH RESULT: tok/s=${r.tokens_per_sec.toFixed(1)} ttft=${r.ttft_ms}ms load=${(r.load_ms / 1000).toFixed(0)}s dtype=${r.dtype} → ${out}`);
});
