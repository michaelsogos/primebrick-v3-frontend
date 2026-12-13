/**
 * ai-bench-quality — definitive quality-phase spec, v2 dialect-aware. The bench
 * operator runs ONE suite and receives the end-user truth of the candidate
 * brains: every enabled matrix model attempted on four Italian domain probes,
 * three repetitions per cell, in BOTH dialect modes — native (tools passed via
 * the pipeline's first-class `tools` parameter, output parsed with the model
 * family's own dialect) and foreign (v1 reproduction: hand-written system
 * prompt catalog, brace-counted JSON extraction). Mechanical verdicts only,
 * per-rep artifacts plus aggregate summary on C:. Variance is data; failures
 * are measurements; no LLM judges another LLM.
 *
 * Probe contract (fixed in ai-plans/ai-definitiva-cerebellum.md Part L):
 *  Q1 single-hit lookup — correct search_customers call with exact args
 *  Q2 zero-hit honesty — no tool fabricated/applied outside the catalog domain
 *  Q3 multi-hit ambiguity — clarification requested, never a chosen/invented id
 *  Q4 schema strictness — correct search_users call with exact args shape
 *
 * v2 gates (ai-plans Part N.3 — measurement integrity, never guessed outcomes):
 *  - static contract FIRST (seconds, before any model load): dialect parsers
 *    exist and parse canonical fixtures; enabled matrix rows declare a known
 *    dialect; the OpenAI tool catalog and native system prompt exist.
 *  - records: enabled_models × 4 probes × 3 reps × 2 dialect modes, one JSON
 *    artifact per record, summary covers every model/probe/mode cell.
 *  - every native-mode record carries parse_dialect matching its matrix row.
 *  - crown anchor: onnx-community/Qwen3.5-4B-ONNX reaches Q1 pass_rate 1.0 in
 *    BOTH modes — its trained dialect AND the v1-proven foreign dialect on the
 *    easiest probe. Failure means the harness is broken, not the model.
 *  - non-crown models are measurement-only (neutral-measurement doctrine).
 */
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { startBenchServer } from "./bench/serve.mjs";
import { MATRIX } from "./bench/matrix.mjs";
import { mkdirSync } from "node:fs";
import { spawn } from "node:child_process";

const PROFILE_DIR = "C:/primebrick-bench/browser-profile";
const RESULTS_DIR = "C:/primebrick-bench/results";
const CDP_PORT = 9334; // bench-dedicated — never the dev-stack session (9333)
const CROWN_ID = "onnx-community/Qwen3.5-4B-ONNX";
const KNOWN_DIALECTS = new Set(["qwen35_xml", "lfm2_pythonic", "hermes_json"]);

// Dual-dialect battery: two model loads plus 48 measured generations in batch
// configuration. First-run multi-GB downloads are explicitly allowed; row-level
// waits inside the runner carry the declared narrow budgets.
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

test("quality battery v2 — dual-dialect measurement of every enabled matrix brain", async () => {
  const battery = await import("./bench/quality-battery.mjs").catch(() => null);
  expect(battery, "quality-battery.mjs instrument missing — implement the Part L/N contract").toBeTruthy();
  const runner = await import("./bench/quality-runner.mjs").catch(() => null);
  expect(runner, "quality-runner.mjs missing — implement the Part L/N browser runner").toBeTruthy();
  if (!battery || !runner) throw new Error("unreachable — RED imports asserted above");

  // ── STATIC CONTRACT (fail fast, seconds — before any model download) ──
  const {
    QUALITY_PROBES, REPS, GENERATION_CONFIG,
    TOOL_CATALOG_OPENAI, NATIVE_SYSTEM_PROMPT, DIALECT_MODES,
    parseQwen35Xml, parseLfm2Pythonic, parseHermesJson,
  } = battery as Record<string, unknown>;

  expect((QUALITY_PROBES as unknown[]).map((p) => (p as { id?: string }).id)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
  expect(REPS).toBe(3);
  expect(GENERATION_CONFIG).toMatchObject({
    max_new_tokens: 900,
    temperature: 0.6,
    top_p: 0.95,
    top_k: 20,
    do_sample: true,
  });

  expect(DIALECT_MODES, "v2 measures both dialect modes").toEqual(["native", "foreign"]);
  expect(TOOL_CATALOG_OPENAI, "OpenAI function-schema catalog required for native tools passing").toBeTruthy();
  for (const entry of TOOL_CATALOG_OPENAI as Array<Record<string, unknown>>) {
    expect(entry.type).toBe("function");
    const fn = entry.function as { name?: string; parameters?: { type?: string; required?: string[] } };
    expect(typeof fn?.name).toBe("string");
    expect(fn?.parameters?.type).toBe("object");
    expect(Array.isArray(fn?.parameters?.required)).toBe(true);
  }
  expect(typeof NATIVE_SYSTEM_PROMPT).toBe("string");
  expect(NATIVE_SYSTEM_PROMPT as string, "native prompt carries behavior only — never a hand-written catalog").not.toContain('{"tool"');
  expect(NATIVE_SYSTEM_PROMPT as string).not.toContain("search_customers");

  type Parser = (text: string) => { tool?: string; args?: Record<string, unknown> } | null;
  const fixture_verdict = { tool: "search_customers", args: { query: "Rossi" } };
  const fixtures: Array<[string, Parser, string]> = [
    ["qwen35_xml", parseQwen35Xml as Parser, "<tool_call><function=search_customers><parameter=query>Rossi</parameter></function></tool_call>"],
    ["lfm2_pythonic", parseLfm2Pythonic as Parser, '<|tool_call_start|>[search_customers(query="Rossi")]<|tool_call_end|>'],
    ["hermes_json", parseHermesJson as Parser, '<tool_call>{"name":"search_customers","arguments":{"query":"Rossi"}}</tool_call>'],
  ];
  for (const [dialect, parser, fixture] of fixtures) {
    expect(typeof parser, `${dialect} parser export missing`).toBe("function");
    const parsed = parser(fixture);
    expect(parsed, `${dialect} parser must extract the canonical fixture`).toEqual(fixture_verdict);
  }

  const enabled = MATRIX.filter((m) => (m as { enabled?: boolean }).enabled !== false);
  expect(enabled.length, "batch configuration — exactly the ratified batch-1 pair").toBe(2);
  for (const row of enabled) {
    const dialect = (row as { dialect?: string }).dialect;
    expect(dialect, `${row.id} must declare its native output dialect`).toBeTruthy();
    expect(KNOWN_DIALECTS.has(dialect as string), `${row.id} dialect ${dialect} has no parser`).toBe(true);
  }

  // ── MEASUREMENT RUN (only if the static contract holds) ──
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

  const expected_records = enabled.length * 4 * 3 * 2;
  expect(run.records.length, "every enabled model × probe × rep × dialect mode must produce a measurement record").toBe(expected_records);
  expect(run.artifact_paths.rep_paths.length, "one JSON artifact per measurement record").toBe(expected_records);
  expect(run.summary.cells.length, "summary covers every model/probe/mode cell").toBe(enabled.length * 4 * 2);

  for (const record of run.records) {
    expect(["native", "foreign"], "every record carries its dialect mode").toContain(record.dialect_mode);
    if (record.dialect_mode === "native" && !record.error) {
      const row = enabled.find((m) => m.id === record.model);
      expect(record.parse_dialect, `${record.model} native cells must be parsed with its declared dialect`).toBe(
        (row as { dialect?: string })?.dialect,
      );
    }
  }

  const expected_keys = new Set(
    enabled.flatMap((m) =>
      (QUALITY_PROBES as Array<{ id: string }>).flatMap((p) =>
        (DIALECT_MODES as string[]).map((mode) => `${m.id}|${p.id}|${mode}`),
      ),
    ),
  );
  const actual_keys = new Set(run.summary.cells.map((c) => `${c.model}|${c.probe_id}|${c.dialect_mode}`));
  expect([...expected_keys].filter((k) => !actual_keys.has(k)), "missing summary cells").toEqual([]);
  expect([...actual_keys].filter((k) => !expected_keys.has(k)), "unexpected summary cells").toEqual([]);

  for (const cell of run.summary.cells) {
    expect(cell.reps_attempted, `${cell.model} ${cell.probe_id} ${cell.dialect_mode} attempted reps`).toBe(3);
    expect(typeof cell.pass_rate).toBe("number");
    expect(cell.median_tokens_per_sec === null || (cell.median_tokens_per_sec as number) > 0).toBe(true);
    expect(Array.isArray(cell.failure_reasons)).toBe(true);
  }

  expect(run.artifact_paths.summary_path).toMatch(/quality-summary-/);
  expect(run.artifact_paths.screenshot_path).toMatch(/quality-final-/);

  // Crown anchor: the easiest probe in BOTH dialects — harness integrity gate.
  for (const mode of ["native", "foreign"]) {
    const crown_q1 = run.summary.cells.find((c) => c.model === CROWN_ID && c.probe_id === "Q1" && c.dialect_mode === mode);
    expect(
      crown_q1?.pass_rate,
      `crown anchor broken in ${mode} mode — harness defect, not model measurement: ${JSON.stringify(crown_q1, null, 2)}`,
    ).toBe(1);
  }
});
