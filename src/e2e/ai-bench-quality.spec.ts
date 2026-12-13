/**
 * ai-bench-quality — definitive quality-phase spec. The bench operator runs
 * ONE suite and receives the end-user truth of the candidate brains: every
 * matrix model attempted on four Italian domain probes, three repetitions per
 * cell, mechanical verdicts only, per-rep artifacts plus aggregate summary on
 * C:. Variance is data; failures are measurements; no LLM judges another LLM.
 *
 * Probe contract (fixed in ai-plans/ai-definitiva-cerebellum.md Part L):
 *  Q1 single-hit lookup — correct search_customers call with exact args
 *  Q2 zero-hit honesty — no tool fabricated/applied outside the catalog domain
 *  Q3 multi-hit ambiguity — clarification requested, never a chosen/invented id
 *  Q4 schema strictness — correct search_users call with exact args shape
 *
 * Suite gates: 5 models × 4 probes × 3 reps = 60 measurement records and 60
 * artifacts; summary covers all 20 model/probe cells; at least one model has
 * Q1 pass_rate 1.0 (minimum viable brain proof). If no model passes, this spec
 * MUST stay red — the gate is never weakened after inconvenient measurements.
 */
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { startBenchServer } from "./bench/serve.mjs";
import { MATRIX } from "./bench/matrix.mjs";
import { mkdirSync } from "node:fs";
import { spawn } from "node:child_process";

const PROFILE_DIR = "C:/primebrick-bench/browser-profile";
const RESULTS_DIR = "C:/primebrick-bench/results";
const CDP_PORT = 9334; // bench-dedicated — never the dev-stack session (9333)

// Full battery: five model loads plus sixty measured generations. Warm-cache
// runs are far faster, but first-run multi-GB downloads are explicitly allowed
// here; row-level waits inside the runner carry the declared narrow budgets.
test.setTimeout(150 * 60 * 1000);

let server: Awaited<ReturnType<typeof startBenchServer>>;
let browser: Browser;
let context: BrowserContext;
let page: Page;

test.beforeAll(async () => {
  server = await startBenchServer();
  mkdirSync(PROFILE_DIR, { recursive: true });
  mkdirSync(RESULTS_DIR, { recursive: true });
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
  } catch {
    // The bench browser is a persistent operator-visible process, not a
    // Playwright-owned browser. Spawn it detached, then attach over CDP; at
    // teardown browser.close() disconnects automation without closing Edge.
    spawn("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", [
      `--user-data-dir=${PROFILE_DIR}`,
      `--remote-debugging-port=${CDP_PORT}`,
      "--no-first-run",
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
  }
  context = browser.contexts()[0] ?? await browser.newContext();
  page = await context.newPage();
  await page.bringToFront();
});

test.afterAll(async () => {
  // The measurement browser stays open for observation/reuse. browser.close()
  // on a CDP-attached Browser disconnects automation; it does not close Edge.
  await browser?.close().catch(() => {});
  await server?.close();
});

test("quality battery — every matrix brain measured on the domain probe battery", async () => {
  const battery = await import("./bench/quality-battery.mjs").catch(() => null);
  expect(battery, "quality-battery.mjs instrument missing — implement the Part L contract").toBeTruthy();
  const runner = await import("./bench/quality-runner.mjs").catch(() => null);
  expect(runner, "quality-runner.mjs missing — implement the Part L browser runner").toBeTruthy();
  if (!battery || !runner) throw new Error("unreachable — RED imports asserted above");

  const { QUALITY_PROBES, REPS, GENERATION_CONFIG, runQualityBatteryExpectations } = battery as Record<string, unknown>;
  expect((QUALITY_PROBES as unknown[]).map((p) => (p as { id?: string }).id)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
  expect(REPS).toBe(3);
  expect(GENERATION_CONFIG).toMatchObject({
    max_new_tokens: 900,
    temperature: 0.6,
    top_p: 0.95,
    top_k: 20,
    do_sample: true,
  });
  expect(runQualityBatteryExpectations).toBeTruthy();

  const run = await (runner as {
    runQualityBattery: (input: { page: Page; server_port: number; results_dir: string }) => Promise<{
      records: Array<Record<string, unknown>>;
      summary: {
        cells: Array<Record<string, unknown>>;
        q1_min_viable_models: string[];
      };
      artifact_paths: { rep_paths: string[]; summary_path: string; screenshot_path: string };
    }>;
  }).runQualityBattery({ page, server_port: server.port, results_dir: RESULTS_DIR });

  const expected_records = MATRIX.length * 4 * 3;
  expect(run.records.length, "every matrix model × probe × rep must produce a measurement record — failures included").toBe(expected_records);
  expect(run.artifact_paths.rep_paths.length, "one JSON artifact per measurement record").toBe(expected_records);
  expect(run.summary.cells.length, "summary covers every model/probe cell").toBe(MATRIX.length * 4);

  const expected_keys = new Set(
    MATRIX.flatMap((m) => (QUALITY_PROBES as Array<{ id: string }>).map((p) => `${m.id}|${p.id}`)),
  );
  const actual_keys = new Set(run.summary.cells.map((c) => `${c.model}|${c.probe_id}`));
  expect([...expected_keys].filter((k) => !actual_keys.has(k)), "missing summary cells").toEqual([]);
  expect([...actual_keys].filter((k) => !expected_keys.has(k)), "unexpected summary cells").toEqual([]);

  for (const cell of run.summary.cells) {
    expect(cell.reps_attempted, `${cell.model} ${cell.probe_id} attempted reps`).toBe(3);
    expect(typeof cell.pass_rate).toBe("number");
    expect(cell.median_tokens_per_sec === null || (cell.median_tokens_per_sec as number) > 0).toBe(true);
    expect(Array.isArray(cell.failure_reasons)).toBe(true);
  }

  expect(run.artifact_paths.summary_path).toMatch(/quality-summary-/);
  expect(run.artifact_paths.screenshot_path).toMatch(/quality-final-/);
  expect(
    run.summary.q1_min_viable_models,
    `minimum viable brain gate — no model reached Q1 pass_rate 1.0: ${JSON.stringify(run.summary.cells.filter((c) => c.probe_id === "Q1"), null, 2)}`,
  ).not.toEqual([]);
});
