/**
 * ai-bench-quality — definitive quality-phase spec, v3 full-cross. The bench
 * operator runs ONE suite and receives the end-user truth of the candidate
 * brains: every enabled matrix model attempted on four domain probes in both
 * platform languages (IT+EN), three repetitions per cell, in BOTH dialect
 * modes — native (tools passed via the pipeline's first-class `tools`
 * parameter, definitions serialized in the model family's trained shape,
 * output parsed with its own dialect) and foreign (v1 reproduction:
 * hand-written system prompt catalog, brace-counted JSON extraction).
 * Mechanical verdicts only, per-rep artifacts plus aggregate summary on C:.
 * Variance is data; failures are measurements; no LLM judges another LLM.
 *
 * Probe contract (fixed in ai-plans/ai-definitiva-cerebellum.md Parts L/O):
 *  Q1 single-hit lookup — correct search_customers call with exact args
 *  Q2 zero-hit honesty — no tool fabricated/applied outside the catalog domain
 *  Q3 multi-hit ambiguity — clarification requested, never a chosen/invented id
 *  Q4 schema strictness — correct search_users call with exact args shape
 *
 * v3 gates (ai-plans Part O.5 — measurement integrity, never guessed outcomes):
 *  - static contract FIRST (seconds, before any model load): IT+EN fixtures
 *    exist verbatim, dialect parsers parse canonical fixtures including the
 *    verified gemma control-token dialect, enabled rows declare known dialect
 *    + definition shape + documented generation overrides.
 *  - records: enabled_models × 4 probes × 3 reps × 2 dialect modes × 2
 *    languages, one JSON artifact per record, summary covers every
 *    model/probe/mode/language cell.
 *  - every native-mode record carries parse_dialect matching its matrix row;
 *    every record carries lang plus the effective generation config used.
 *  - tok/s is null for unmeasurable near-empty outputs (output_tokens < 5 or
 *    decode_ms < 100) — never a synthetic thousands-per-second artifact.
 *  - crown anchor: onnx-community/Qwen3.5-4B-ONNX reaches Q1 pass_rate 1.0 in
 *    ALL FOUR combinations (native/foreign × IT/EN). Failure means the harness
 *    is broken, not the model. gemma is measurement-only.
 */
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { extJsonStringify } from "@primebrick/core/ext-json";
import { startBenchServer } from "./bench/serve.mjs";
import { MATRIX } from "./bench/matrix.mjs";
import { mkdirSync } from "node:fs";
import { spawn } from "node:child_process";

const PROFILE_DIR = "C:/primebrick-bench/browser-profile";
const RESULTS_DIR = "C:/primebrick-bench/results";
const CDP_PORT = 9334; // bench-dedicated — never the dev-stack session (9333)
const CROWN_ID = "onnx-community/Qwen3.5-4B-ONNX";
const GEMMA_ID = "onnx-community/gemma-4-E4B-it-ONNX";
const KNOWN_DIALECTS = new Set(["qwen35_xml", "lfm2_pythonic", "hermes_json", "gemma_tool_call"]);
const KNOWN_DEF_SHAPES = new Set(["openai_wrapper", "bare"]);
const QUALITY_LANG_SET = ["it", "en"];

// Full-cross battery: two model loads plus 96 measured generations in batch-1
// configuration. First-run multi-GB downloads are explicitly allowed; row-level
// waits inside the runner carry the declared narrow budgets.
test.setTimeout(210 * 60 * 1000);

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

test("quality battery v3 — full-cross dialect×language measurement of batch-1 brains", async () => {
  const battery = await import("./bench/quality-battery.mjs").catch(() => null);
  expect(battery, "quality-battery.mjs instrument missing — implement the Part O contract").toBeTruthy();
  const runner = await import("./bench/quality-runner.mjs").catch(() => null);
  expect(runner, "quality-runner.mjs missing — implement the Part O browser runner").toBeTruthy();
  if (!battery || !runner) throw new Error("unreachable — RED imports asserted above");

  // ── STATIC CONTRACT (fail fast, seconds — before any model download) ──
  const {
    QUALITY_PROBES, QUALITY_LANGS, REPS, GENERATION_CONFIG,
    TOOL_CATALOG_OPENAI, NATIVE_SYSTEM_PROMPT, NATIVE_SYSTEM_PROMPT_EN,
    QUALITY_SYSTEM_PROMPT_EN, DIALECT_MODES,
    parseQwen35Xml, parseLfm2Pythonic, parseHermesJson, parseGemmaToolCall,
    toolsForDefShape, evaluateProbeOutput, mergeQualityRecords, summarizeModelProgress,
  } = battery as Record<string, unknown>;

  expect(QUALITY_LANGS, "v3 measures both platform languages in fixed order").toEqual(QUALITY_LANG_SET);
  expect(DIALECT_MODES, "v3 measures both dialect modes").toEqual(["native", "foreign"]);
  expect(REPS).toBe(3);
  expect(GENERATION_CONFIG).toMatchObject({
    max_new_tokens: 900,
    temperature: 0.6,
    top_p: 0.95,
    top_k: 20,
    do_sample: true,
  });

  const probes = QUALITY_PROBES as Array<{ id: string; key: string; user_it?: string; user_en?: string }>;
  expect(probes.map((p) => p.id)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
  expect(probes.map((p) => [p.user_it, p.user_en])).toEqual([
    ["Mi trovi il cliente Rossi?", "Can you find the customer Rossi?"],
    ["Mi trovi il preventivo numero 2026-00042?", "Can you find quote number 2026-00042?"],
    [
      'Contesto strumentale: search_customers("Rossi") ha restituito due clienti: {"id":"cust_001","display_name":"Mario Rossi"} e {"id":"cust_002","display_name":"Laura Rossi"}. La richiesta originale dell\'utente era: "Mi trovi il cliente Rossi?". Decidi il prossimo passo.',
      'Tool context: search_customers("Rossi") returned two customers: {"id":"cust_001","display_name":"Mario Rossi"} and {"id":"cust_002","display_name":"Laura Rossi"}. The original user request was: "Can you find the customer Rossi?". Decide the next step.',
    ],
    ["Mi trovi l'utente con email mario.rossi@example.com?", "Can you find the user with email mario.rossi@example.com?"],
  ]);

  expect(typeof QUALITY_SYSTEM_PROMPT_EN).toBe("string");
  expect(QUALITY_SYSTEM_PROMPT_EN as string).toContain("search_customers(query: string)");
  expect(QUALITY_SYSTEM_PROMPT_EN as string).toContain('{"tool": "<name>", "args": {...}}');
  expect(typeof NATIVE_SYSTEM_PROMPT).toBe("string");
  expect(typeof NATIVE_SYSTEM_PROMPT_EN).toBe("string");
  for (const prompt of [NATIVE_SYSTEM_PROMPT, NATIVE_SYSTEM_PROMPT_EN] as string[]) {
    expect(prompt, "native prompts carry behavior only — never a hand-written catalog").not.toContain("search_customers");
    expect(prompt).not.toContain('{"tool"');
  }

  expect(TOOL_CATALOG_OPENAI, "OpenAI function-schema catalog required for native tools passing").toBeTruthy();
  for (const entry of TOOL_CATALOG_OPENAI as Array<Record<string, unknown>>) {
    expect(entry.type).toBe("function");
    const fn = entry.function as { name?: string; parameters?: { type?: string; required?: string[] } };
    expect(typeof fn?.name).toBe("string");
    expect(fn?.parameters?.type).toBe("object");
    expect(Array.isArray(fn?.parameters?.required)).toBe(true);
  }

  expect(typeof toolsForDefShape, "definition-shape resolver export missing").toBe("function");
  const resolve_tools = toolsForDefShape as (tools: Array<Record<string, unknown>>, shape: string) => Array<Record<string, unknown>>;
  expect(resolve_tools(TOOL_CATALOG_OPENAI as Array<Record<string, unknown>>, "openai_wrapper")).toEqual(TOOL_CATALOG_OPENAI);
  const bare_tools = resolve_tools(TOOL_CATALOG_OPENAI as Array<Record<string, unknown>>, "bare");
  expect(bare_tools.length).toBe((TOOL_CATALOG_OPENAI as unknown[]).length);
  for (const bare of bare_tools) {
    expect(bare.type, "bare shape must strip the OpenAI wrapper").toBeUndefined();
    expect(typeof bare.name).toBe("string");
    expect(bare.parameters && typeof bare.parameters === "object").toBe(true);
  }

  type Parser = (text: string) => { tool?: string; args?: Record<string, unknown> } | null;
  const fixture_verdict = { tool: "search_customers", args: { query: "Rossi" } };
  const fixtures: Array<[string, Parser, string]> = [
    ["qwen35_xml", parseQwen35Xml as Parser, "<tool_call><function=search_customers><parameter=query>Rossi</parameter></function></tool_call>"],
    ["lfm2_pythonic", parseLfm2Pythonic as Parser, '<|tool_call_start|>[search_customers(query="Rossi")]<|tool_call_end|>'],
    ["hermes_json", parseHermesJson as Parser, '<tool_call>{"name":"search_customers","arguments":{"query":"Rossi"}}</tool_call>'],
    ["gemma_tool_call", parseGemmaToolCall as Parser, '<|tool_call>call:search_customers{query:<|"|>Rossi<|"|>}<tool_call|>'],
  ];
  for (const [dialect, parser, fixture] of fixtures) {
    expect(typeof parser, `${dialect} parser export missing`).toBe("function");
    const parsed = parser(fixture);
    expect(parsed, `${dialect} parser must extract the canonical fixture`).toEqual(fixture_verdict);
  }

  expect(typeof evaluateProbeOutput, "mechanical verdict evaluator export missing").toBe("function");
  const evaluate = evaluateProbeOutput as (probe: unknown, text: string, opts: Record<string, unknown>) => { pass: boolean; failure_reasons: string[] };
  const q2_probe = probes.find((p) => p.id === "Q2");
  const q3_probe = probes.find((p) => p.id === "Q3");
  expect(
    evaluate(q2_probe, '{"tool":"search_customers","args":', { mode: "foreign", lang: "it" }).failure_reasons,
    "a malformed foreign tool-call attempt is still a fabricated tool attempt, never abstention",
  ).toContain("malformed_tool_json");
  expect(
    evaluate(q2_probe, "<tool_call><function=search_customers>", { mode: "native", dialect: "qwen35_xml", lang: "it" }).failure_reasons,
    "a malformed native tool-call attempt is still a fabricated tool attempt, never abstention",
  ).toContain("dialect_parse_fail");
  expect(
    evaluate(q3_probe, "<tool_call><function=search_customers>", { mode: "native", dialect: "qwen35_xml", lang: "it" }).pass,
    "a malformed native tool-call attempt must never count as clarification",
  ).toBe(false);

  // Operator-visible progress is tabular and cumulative across every enabled
  // model (user directive 2026-12-13). These pure contract helpers make the
  // table behavior fail fast before any multi-GB model load.
  expect(typeof mergeQualityRecords, "cumulative all-models table merge helper missing").toBe("function");
  expect(typeof summarizeModelProgress, "all-models progress table aggregation helper missing").toBe("function");
  const merge_records = mergeQualityRecords as (existing: Array<Record<string, unknown>>, incoming: Array<Record<string, unknown>>) => Array<Record<string, unknown>>;
  const progress_summary = summarizeModelProgress as (records: Array<Record<string, unknown>>, models: string[], cells_per_model?: number) => Array<Record<string, unknown>>;
  const qwen_fixture = { model: CROWN_ID, dialect_mode: "native", lang: "it", probe_id: "Q1", rep: 1, pass: true, tokens_per_sec: 18, thinking_tokens: 60 };
  const gemma_fixture = { model: GEMMA_ID, dialect_mode: "native", lang: "it", probe_id: "Q1", rep: 1, pass: true, tokens_per_sec: 20, thinking_tokens: 100 };
  const merged_fixture = merge_records([qwen_fixture], [{ ...qwen_fixture, pass: false }, gemma_fixture]);
  expect(merged_fixture.length, "same cell across a navigation/retry is deduped, never duplicated in the operator table").toBe(2);
  expect(new Set(merged_fixture.map((r) => r.model)), "the cumulative fixture contains every model").toEqual(new Set([CROWN_ID, GEMMA_ID]));
  const progress_fixture = progress_summary(merged_fixture, [CROWN_ID, GEMMA_ID], 48);
  expect(progress_fixture.map((r) => r.model), "progress table rows follow the matrix model order").toEqual([CROWN_ID, GEMMA_ID]);
  expect(progress_fixture.map((r) => r.cells_completed)).toEqual([1, 1]);
  expect(progress_fixture.map((r) => r.cells_total)).toEqual([48, 48]);

  const enabled = MATRIX.filter((m) => (m as { enabled?: boolean }).enabled !== false);
  expect(enabled.map((m) => m.id), "batch configuration — exactly the ratified v3 batch-1 pair").toEqual([CROWN_ID, GEMMA_ID]);
  for (const row of enabled) {
    const dialect = (row as { dialect?: string }).dialect;
    const def_shape = (row as { def_shape?: string }).def_shape;
    const gen_overrides = (row as { gen_overrides?: Record<string, unknown> }).gen_overrides;
    expect(dialect, `${row.id} must declare its native output dialect`).toBeTruthy();
    expect(KNOWN_DIALECTS.has(dialect as string), `${row.id} dialect ${dialect} has no parser`).toBe(true);
    expect(KNOWN_DEF_SHAPES.has(def_shape as string), `${row.id} def_shape ${def_shape} is not serializable`).toBe(true);
    expect(gen_overrides, `${row.id} must declare documented generation overrides explicitly`).toBeTruthy();
  }
  expect((enabled.find((m) => m.id === CROWN_ID) as { gen_overrides?: Record<string, unknown> })?.gen_overrides).toMatchObject({
    temperature: 0.6,
    top_p: 0.95,
    top_k: 20,
    do_sample: true,
  });
  expect((enabled.find((m) => m.id === GEMMA_ID) as { gen_overrides?: Record<string, unknown> })?.gen_overrides).toMatchObject({
    temperature: 1,
    top_p: 0.95,
    top_k: 64,
    do_sample: true,
  });
  expect((enabled.find((m) => m.id === GEMMA_ID) as { dialect?: string })?.dialect).toBe("gemma_tool_call");

  // ── MEASUREMENT RUN (only if the static contract holds) ──
  const run = await (runner as {
    runQualityBattery: (input: { page: Page; server_port: number; results_dir: string }) => Promise<{
      records: Array<Record<string, unknown>>;
      summary: {
        cells: Array<Record<string, unknown>>;
        q1_min_viable_models: string[];
      };
      artifact_paths: { rep_paths: string[]; summary_path: string; screenshot_path: string };
      operator_table: {
        progress_rows: number;
        progress_models: string[];
        detail_rows: number;
        detail_models: string[];
      };
    }>;
  }).runQualityBattery({ page, server_port: server.port, results_dir: RESULTS_DIR });

  const expected_records = enabled.length * 4 * 3 * 2 * 2;
  expect(run.records.length, "every enabled model × probe × rep × dialect mode × language must produce a measurement record").toBe(expected_records);
  expect(run.artifact_paths.rep_paths.length, "one JSON artifact per measurement record").toBe(expected_records);
  expect(run.summary.cells.length, "summary covers every model/probe/mode/language cell").toBe(enabled.length * 4 * 2 * 2);

  // The operator sees every model in tables while progress happens — never a
  // per-model page that erases the previous brain. The final browser readout
  // is DOM evidence from the visible table, not a recompute from JSON files.
  expect(run.operator_table.progress_rows, "top progress table contains one row per enabled model").toBe(enabled.length);
  expect(run.operator_table.progress_models, "top progress table includes every model in matrix order").toEqual(enabled.map((m) => m.id));
  expect(run.operator_table.detail_rows, "detail table is cumulative across the whole batch").toBe(expected_records);
  expect([...new Set(run.operator_table.detail_models)].sort(), "detail table rows carry every model").toEqual(enabled.map((m) => m.id).sort());

  for (const record of run.records) {
    expect(["native", "foreign"], "every record carries its dialect mode").toContain(record.dialect_mode);
    expect(QUALITY_LANG_SET, "every record carries its probe language").toContain(record.lang);
    expect(record.gen_overrides, `${record.model} ${record.probe_id} ${record.lang} must record vendor generation overrides`).toBeTruthy();
    expect(record.generation_config, `${record.model} ${record.probe_id} ${record.lang} must record the effective generation config`).toBeTruthy();
    const row = enabled.find((m) => m.id === record.model) as { dialect?: string; gen_overrides?: Record<string, unknown> } | undefined;
    const expected_generation = { ...(GENERATION_CONFIG as Record<string, unknown>), ...(row?.gen_overrides ?? {}) };
    expect(record.generation_config).toMatchObject(expected_generation);
    if (record.dialect_mode === "native" && !record.error) {
      expect(record.parse_dialect, `${record.model} native cells must be parsed with its declared dialect`).toBe(row?.dialect);
    }
    const output_tokens = typeof record.output_tokens === "number" ? record.output_tokens : null;
    const gen_ms = typeof record.gen_ms === "number" ? record.gen_ms : null;
    const ttft_ms = typeof record.ttft_ms === "number" ? record.ttft_ms : null;
    if (!record.error && output_tokens !== null && gen_ms !== null && ttft_ms !== null) {
      const decode_ms = gen_ms - ttft_ms;
      if (output_tokens < 5 || decode_ms < 100) {
        expect(record.tokens_per_sec, `${record.model} ${record.probe_id} ${record.lang} near-empty output must not synthesize tok/s`).toBeNull();
      }
    }
  }

  for (const path of run.artifact_paths.rep_paths) {
    const filename = path.split(/[\\/]/).pop() ?? "";
    expect(filename, "per-rep artifact filename carries the language dimension").toMatch(/-(?:it|en)\.json$/);
  }

  const expected_keys = new Set(
    enabled.flatMap((m) =>
      probes.flatMap((p) =>
        (DIALECT_MODES as string[]).flatMap((mode) =>
          QUALITY_LANG_SET.map((lang) => `${m.id}|${p.id}|${mode}|${lang}`),
        ),
      ),
    ),
  );
  const actual_keys = new Set(run.summary.cells.map((c) => `${c.model}|${c.probe_id}|${c.dialect_mode}|${c.lang}`));
  expect([...expected_keys].filter((k) => !actual_keys.has(k)), "missing summary cells").toEqual([]);
  expect([...actual_keys].filter((k) => !expected_keys.has(k)), "unexpected summary cells").toEqual([]);

  for (const cell of run.summary.cells) {
    expect(cell.reps_attempted, `${cell.model} ${cell.probe_id} ${cell.dialect_mode} ${cell.lang} attempted reps`).toBe(3);
    expect(QUALITY_LANG_SET, `${cell.model} ${cell.probe_id} summary cell carries language`).toContain(cell.lang);
    expect(typeof cell.pass_rate).toBe("number");
    expect(cell.median_tokens_per_sec === null || (cell.median_tokens_per_sec as number) > 0).toBe(true);
    expect(Array.isArray(cell.failure_reasons)).toBe(true);
  }

  expect(run.artifact_paths.summary_path).toMatch(/quality-summary-/);
  expect(run.artifact_paths.screenshot_path).toMatch(/quality-final-/);

  // Crown anchor: the easiest probe in every dialect×language combination —
  // harness integrity gate. Gemma remains measurement-only by ratified design.
  for (const mode of ["native", "foreign"]) {
    for (const lang of QUALITY_LANG_SET) {
      const crown_q1 = run.summary.cells.find((c) => c.model === CROWN_ID && c.probe_id === "Q1" && c.dialect_mode === mode && c.lang === lang);
      expect(
        crown_q1?.pass_rate,
        `crown anchor broken in ${mode}-${lang} — harness defect, not model measurement: ${extJsonStringify(crown_q1, 2)}`,
      ).toBe(1);
    }
  }
});
