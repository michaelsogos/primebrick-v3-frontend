/**
 * ai-bench-matrix — the crown-contender head-to-head, measured never narrated.
 *
 * End-user contract: ONE run measures every matrix candidate with the SAME
 * instrument, SAME prompt, SAME sampling row — producing a comparable report:
 * per-model load/tok-s/ttft/thinking-separation/answer, plus honest failure
 * entries (a model that cannot load is a MEASUREMENT, not a skip). The suite
 * RED-gates on: every matrix model attempted, at least the two crown
 * contenders producing valid positive measurements, thinking separation
 * detected on at least one thinker, artifacts persisted per model on C:.
 */
import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import { extJsonStringify } from "@primebrick/core/ext-json";
import { startBenchServer } from "./bench/serve.mjs";
import { MATRIX } from "./bench/matrix.mjs";
import { mkdirSync, writeFileSync } from "node:fs";

const PROFILE_DIR = "C:/primebrick-bench/browser-profile";
const RESULTS_DIR = "C:/primebrick-bench/results";
const CDP_PORT = 9334;
const MODEL_MEASUREMENT_LONG_POLL_MS = 25 * 60 * 1000; // declared: multi-GB model download/load + one measured generation

// Worst case: ~9GB of first-run downloads at residential bandwidth, plus
// per-model load+generate. Warm runs are a fraction. Evidence polling inside.
test.setTimeout(70 * 60 * 1000);

let server: Awaited<ReturnType<typeof startBenchServer>>;
let context: BrowserContext;
let page: Page;

interface BenchResult {
  model: string; dtype?: string; load_ms?: number; ttft_ms?: number;
  gen_ms?: number; output_tokens?: number; tokens_per_sec?: number;
  thinking_detected?: boolean; answer_preview?: string; error?: string;
}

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

test.afterAll(async () => { await server?.close(); });

test("matrix — every candidate measured with one instrument", async () => {
  const results: BenchResult[] = [];
  for (const m of MATRIX) {
    // Fresh navigation per model — the page/worker/WebGPU context of the
    // previous candidate is destroyed, GPU memory honestly released.
    await page.goto(`http://127.0.0.1:${server.port}/bench-page.html?model=${encodeURIComponent(m.bench_id)}`);
    const done = page.locator("[data-bench='done']");
    const failed = page.locator("[data-bench='failed']");
    // Poll either terminal state — evidence, never blind sleeps.
    const outcome = await Promise.race([
      done.waitFor({ state: "visible", timeout: MODEL_MEASUREMENT_LONG_POLL_MS }).then(() => "done" as const),
      failed.waitFor({ state: "visible", timeout: MODEL_MEASUREMENT_LONG_POLL_MS }).then(() => "failed" as const),
    ]).catch(() => "timeout" as const);
    const result = await page.evaluate(() => (window as unknown as { __benchResult?: BenchResult; __benchError?: string }).__benchResult);
    const error = await page.evaluate(() => (window as unknown as { __benchError?: string }).__benchError);
    const entry: BenchResult = result ?? { model: m.bench_id, error: error ?? `outcome=${outcome}` };
    results.push(entry);
    writeFileSync(
      `${RESULTS_DIR}/matrix-${m.bench_id.replace(/[^a-z0-9]+/gi, "_")}-${Date.now()}.json`,
      extJsonStringify({ ...entry, measured_at: new Date().toISOString() }, 2),
    );
    console.log(`MATRIX ROW: ${m.bench_id} → ${entry.error ? "FAIL: " + entry.error.slice(0, 120) : `tok/s=${entry.tokens_per_sec?.toFixed(1)} ttft=${entry.ttft_ms}ms thinking=${entry.thinking_detected} dtype=${entry.dtype}`}`);
  }

  // Suite-level gates — the end-user truth of the matrix run.
  expect(results.length).toBe(MATRIX.length); // every candidate attempted
  const crowns = results.filter((r) => MATRIX.find((m) => m.bench_id === r.model)?.class === "crown");
  const validCrowns = crowns.filter((r) => !r.error && (r.tokens_per_sec ?? 0) > 0);
  expect(validCrowns.length).toBe(2); // both crown contenders measured valid
  const thinkers = results.filter((r) => MATRIX.find((m) => m.bench_id === r.model)?.thinking !== "never");
  expect(thinkers.some((r) => r.thinking_detected === true)).toBe(true);
  writeFileSync(`${RESULTS_DIR}/matrix-summary-${Date.now()}.json`, extJsonStringify(results, 2));
});
