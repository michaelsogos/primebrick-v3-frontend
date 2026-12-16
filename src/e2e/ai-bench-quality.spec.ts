/**
 * ai-bench-quality — definitive quality-phase spec, v4 full factorial.
 * User-ratified directive 2026-12-15 (ai-plans Part U, verbatim): the bench
 * measures whether thinking helps or hurts (quality AND cost) and the quality
 * from correct dialect usage vs raw parsing and raw prompt. All prior batch
 * results are invalidated by the harness rewrite (user binding: one line
 * changed = unknown impacts = re-measure everything).
 *
 * Three output-contract arms per model row:
 *  N — native dialect: behavior-only system prompt, tools via the model
 *      family's own machinery (template `tools` kwarg, or phi-style
 *      system-message injection), output parsed with the per-dialect parser.
 *  R — raw universal: ONE frozen universal prompt (same for every model,
 *      tools embedded as plain JSON, action-contract output instructions),
 *      NO template tool machinery, best-effort action-contract parsing.
 *  C — constrained universal: same prompt as R plus StructuredOutputProcessor
 *      json_schema constraint — structure guaranteed, JSON.parse only.
 *      R vs C isolates the constraint effect; N vs R isolates dialect machinery.
 *
 * Thinking axis: toggle-capable models run as two rows — `<id>-think` (arms
 * N,R — thinking is free) and `<id>-nothink` (arms N,R,C). Arm C never runs
 * on think rows: the npm constraint engine applies from the first generated
 * token, so thinking is structurally impossible under constraint — measuring
 * it would be duplication, never a choice (documented limitation, interaction
 * experiment deferred until the thinking-aware release lands on npm).
 *
 * Marathon discipline (Part U): 20 rows in 10 batches of 2, paired by shared
 * HF id for cache reuse. BENCH_BATCH env selects the batch (default 1). The
 * run is resumable: artifacts carry stable per-batch run ids; cells with an
 * existing artifact are re-emitted from disk, never re-generated. Browser
 * reset between batches is mandatory (VRAM accumulation crash precedent).
 *
 * v4 gates:
 *  - static harness-freeze contract FIRST (seconds, before any model load):
 *    frozen universal prompts verbatim, frozen constraint schema, every
 *    dialect parser including phi functools verified on canonical fixtures,
 *    the action-contract parser verified, correction triggers unchanged,
 *    matrix row sanity (think rows arms=N,R only; dialects/def shapes known;
 *    vendor generation overrides explicit).
 *  - records: batch_rows × arms × 2 langs × 4 probes × 3 reps, one JSON
 *    artifact per record, summary covers every model/arm/lang/probe cell.
 *  - arm-C structural guarantee (Part V envelope): every arm-C record without
 *    infrastructure error must parse as one JSON object with a valid action
 *    discriminator — a single violation means the constraint path is broken
 *    and the whole run is invalid. Semantic pairing is measured cell behavior.
 *  - measurement_error zero tolerance (batch-3 crash lesson).
 *  - integrity floor: zero Q1 passes across a whole batch = harness defect.
 */
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";
import { startBenchServer } from "./bench/serve.mjs";
import { MATRIX } from "./bench/matrix.mjs";
import { mkdirSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";

const PROFILE_DIR = "C:/primebrick-bench/browser-profile";
const RESULTS_DIR = "C:/primebrick-bench/results";
const CDP_PORT = 9334; // bench-dedicated — never the dev-stack session (9333)
const QUALITY_LANG_SET = ["it", "en"];
const BENCH_BATCH = Number(process.env.BENCH_BATCH ?? "1");

// A batch pair at thinking cost can exceed every prior timeout: thinking rows
// run arms N,R with multi-minute cells. Six hours per batch invocation.
test.setTimeout(6 * 60 * 60 * 1000);

let server: Awaited<ReturnType<typeof startBenchServer>>;
let browser: Browser;
let context: BrowserContext;
let page: Page;

async function benchBrowserListening() {
  try {
    const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
    return response.ok;
  } catch {
    return false;
  }
}

async function resetBenchBrowserProcess() {
  // The browser process is reset between batch invocations while its dedicated
  // on-disk profile/cache survives. Stale pages/workers otherwise keep GPU and
  // Cache API state across independent measurements.
  if (await benchBrowserListening()) {
    try {
      const existing = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
      await existing.close().catch(() => {});
    } catch {
      // best-effort close — the deadline loop below is the real wait
    }
    const closed_deadline = Date.now() + 10_000;
    while (await benchBrowserListening()) {
      if (Date.now() > closed_deadline) {
        // CDP close() only disconnects when Edge was spawned detached outside
        // Playwright — force-kill the bench-profile processes instead. The
        // harness is Windows-only by construction (hardcoded msedge path).
        spawnSync("powershell.exe", [
          "-NoProfile", "-Command",
          `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "msedge.exe" -and $_.CommandLine -match "primebrick-bench" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
        ], { stdio: "ignore" });
        const kill_deadline = Date.now() + 10_000;
        while (await benchBrowserListening()) {
          if (Date.now() > kill_deadline) throw new Error("bench browser did not exit before measurement reset");
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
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
      return;
    } catch (e) {
      if (Date.now() > deadline) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

test.beforeAll(async () => {
  server = await startBenchServer();
  mkdirSync(PROFILE_DIR, { recursive: true });
  mkdirSync(RESULTS_DIR, { recursive: true });
  await resetBenchBrowserProcess();
  context = browser.contexts()[0] ?? await browser.newContext();
  page = await context.newPage();
  await page.bringToFront();
});

test.afterAll(async () => {
  await browser?.close().catch(() => {});
  await server?.close();
});

test(`quality battery v4 — full factorial arms × thinking, marathon batch ${BENCH_BATCH}`, async () => {
  const battery = await import("./bench/quality-battery.mjs").catch(() => null);
  expect(battery, "quality-battery.mjs instrument missing — implement the Part U contract").toBeTruthy();
  const runner = await import("./bench/quality-runner.mjs").catch(() => null);
  expect(runner, "quality-runner.mjs missing — implement the v4 browser runner").toBeTruthy();
  if (!battery || !runner) throw new Error("unreachable — RED imports asserted above");

  // ── INFRASTRUCTURE RESUME CONTRACT (fail fast before any model download) ──
  // End-user result encoded here: a marathon row may spend its declared first-load
  // budget downloading multi-GB artifacts, the bench origin reuses completed Cache
  // API entries across retries, and the constrained arm does not die on tokenizer
  // vocabularies that carry special tokens beyond the model logits width.
  const serve = await import("./bench/serve.mjs") as Record<string, unknown>;
  expect(typeof serve.BENCH_SERVER_PORT, "bench server uses a stable declared port so Cache API survives retries").toBe("number");
  expect(server.port, "running bench server binds the stable declared port").toBe(serve.BENCH_SERVER_PORT);

  const watchdog_budget = (runner as Record<string, unknown>).qualityWatchdogBudgetMs as undefined | ((progress: number) => number);
  expect(typeof watchdog_budget, "runner exposes its declared watchdog budget policy").toBe("function");
  expect(watchdog_budget?.(0), "zero completed cells is still first-load time, never steady-state cell time").toBe(25 * 60 * 1000);
  expect(watchdog_budget?.(1), "after the first completed cell the bounded per-cell budget applies").toBe(6 * 60 * 1000);

  await page.goto(`http://127.0.0.1:${server.port}/quality-page.html?run_id=infra-fixture`);
  const constraint_probe = await page.evaluate(async () => {
    const transformers_url = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped CDN module at the browser boundary: no type surface exists to import
    const transformers = await import(/* @vite-ignore */ transformers_url) as Record<string, any>;
    const vendor_url = "./vendor/transformers-structured-output-4.3.2.mjs";
    const battery_url = "./quality-battery.mjs";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped CDN module at the browser boundary: no type surface exists to import
    const vendor = await import(/* @vite-ignore */ vendor_url) as Record<string, any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped CDN module at the browser boundary: no type surface exists to import
    const battery_module = await import(/* @vite-ignore */ battery_url) as Record<string, any>;
    const bytes = (text: string) => Array.from(new TextEncoder().encode(text));
    const tokens = Array.from({ length: 33 }, (_, index) => bytes(index === 2 ? "{" : "x"));
    tokens[0] = bytes("<pad>");
    tokens[1] = bytes("<eos>");
    tokens[32] = bytes("<image_soft_token>");
    const tokenizer = { tokens, eosTokenId: 1, specialTokenIds: [0, 1, 32] };
    try {
      const processor = new vendor.StructuredOutputProcessor(tokenizer, { type: "json_schema", json_schema: battery_module.CONSTRAINT_SCHEMA });
      const logits = new transformers.Tensor("float32", new Float32Array(32), [1, 32]);
      processor([[]], logits);
      const data = Array.from(logits.data as Float32Array);
      return { error: null, token2_finite: Number.isFinite(data[2]), token3_finite: Number.isFinite(data[3]) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error), token2_finite: null, token3_finite: null };
    }
  });
  expect(constraint_probe.error, "constraint processor tolerates tokenizer special tokens beyond logits width").toBeNull();
  expect(constraint_probe.token2_finite, "the schema-valid opening token remains allowed").toBe(true);
  expect(constraint_probe.token3_finite, "schema-invalid tokens are still masked").toBe(false);

  // ── STATIC HARNESS-FREEZE CONTRACT (fail fast, seconds — before any model download) ──
  const {
    QUALITY_PROBES, QUALITY_LANGS, REPS, GENERATION_CONFIG, ARMS,
    TOOL_CATALOG_OPENAI, NATIVE_SYSTEM_PROMPT, NATIVE_SYSTEM_PROMPT_EN,
    UNIVERSAL_SYSTEM_PROMPT, UNIVERSAL_SYSTEM_PROMPT_EN, CONSTRAINT_SCHEMA,
    parseQwen35Xml, parseLfm2Pythonic, parseHermesJson, parseGemmaToolCall, parseFunctionGemmaCall, parseLlamaJson,
    parsePhiFunctools, parseActionContract, stripTrailingControlTokens,
    toolsForDefShape, phiToolsForInjection, evaluateProbeOutput, mergeQualityRecords, summarizeModelProgress,
    PREFILL_MODE, splitPromptAtBoundary, cachePrefixInvariantOk, harnessIntegrityFloorHolds,
    constrainedOutputIntegrity,
  } = battery as Record<string, unknown>;

  expect(QUALITY_LANGS, "v4 measures both platform languages in fixed order").toEqual(QUALITY_LANG_SET);
  expect(ARMS, "v4 arm vocabulary — native dialect / raw universal / constrained universal").toEqual(["N", "R", "C"]);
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

  // Frozen universal prompts (Part U harness freeze — verbatim, never drift).
  expect(UNIVERSAL_SYSTEM_PROMPT, "universal IT prompt frozen verbatim").toBe(
    'Sei un assistente aziendale. Puoi usare SOLO questi strumenti:\n'
    + '[{"name":"search_customers","description":"cerca clienti per nome o partita IVA","args":{"query":"string"}},{"name":"get_customer","description":"recupera un cliente per id","args":{"id":"string"}},{"name":"search_users","description":"cerca utenti per email","args":{"email":"string"}}]\n'
    + 'Rispondi SEMPRE con esattamente un oggetto JSON e nessun altro testo:\n'
    + '- per chiamare uno strumento: {"action":"call","tool":"<nome>","args":{...}}\n'
    + '- se nessuno strumento è adatto oppure la richiesta è ambigua: {"action":"respond","text":"<una domanda di chiarimento o una breve spiegazione onesta>"}\n'
    + 'Non inventare dati e non scegliere al posto dell\'utente.',
  );
  expect(UNIVERSAL_SYSTEM_PROMPT_EN, "universal EN prompt frozen verbatim").toBe(
    'You are a business assistant. You may use ONLY these tools:\n'
    + '[{"name":"search_customers","description":"cerca clienti per nome o partita IVA","args":{"query":"string"}},{"name":"get_customer","description":"recupera un cliente per id","args":{"id":"string"}},{"name":"search_users","description":"cerca utenti per email","args":{"email":"string"}}]\n'
    + 'Always reply with exactly one JSON object and no other text:\n'
    + '- to call a tool: {"action":"call","tool":"<name>","args":{...}}\n'
    + '- if no tool is suitable or the request is ambiguous: {"action":"respond","text":"<a clarifying question or a brief honest explanation>"}\n'
    + 'Never invent data and never choose on the user\'s behalf.',
  );
  for (const prompt of [NATIVE_SYSTEM_PROMPT, NATIVE_SYSTEM_PROMPT_EN] as string[]) {
    expect(prompt, "native prompts carry behavior only — never a hand-written catalog").not.toContain("search_customers");
    expect(prompt).not.toContain('{"action"');
  }

  // Frozen constraint schema (Part V envelope — verbatim). Root composition
  // (oneOf/anyOf) is empirically broken upstream in every published version
  // (npm 4.3.2 fail-open, 4.4.0-next.1 identical — real-tokenizer generation
  // blind spot): the engine provably enforces strict single objects only.
  // The envelope is the maximal strict shape covering the universal contract:
  // structure is schema-imposed, semantic pairing is measured behavior.
  const schema = CONSTRAINT_SCHEMA as {
    type?: string;
    required?: string[];
    additionalProperties?: boolean;
    properties?: Record<string, Record<string, unknown>>;
  };
  expect(schema, "constraint schema export missing").toBeTruthy();
  expect(schema.type, "envelope root is a single strict object — never composition").toBe("object");
  expect(schema.additionalProperties, "envelope keyset closed — structure is the guarantee").toBe(false);
  expect(schema.required, "only the action discriminator is unconditionally required").toEqual(["action"]);
  const as_map = schema as Record<string, unknown>;
  expect(as_map.oneOf === undefined && as_map.anyOf === undefined && as_map.allOf === undefined, "root composition forbidden — upstream engine broken").toBe(true);
  const props = schema.properties ?? {};
  expect(Object.keys(props).sort(), "envelope keys exactly the contract vocabulary").toEqual(["action", "args", "text", "tool"]);
  expect(props.action?.enum, "action enum frozen").toEqual(["call", "respond"]);
  expect(props.tool?.enum, "tool enum exactly the catalog").toEqual(["search_customers", "get_customer", "search_users"]);
  expect(props.text?.type).toBe("string");
  const args_schema = props.args as { type?: string; additionalProperties?: boolean; properties?: Record<string, Record<string, unknown>> };
  expect(args_schema?.type).toBe("object");
  expect(args_schema?.additionalProperties, "args keyset closed").toBe(false);
  expect(Object.keys(args_schema?.properties ?? {}).sort(), "args carries exactly the catalog parameter names").toEqual(["email", "id", "query"]);
  for (const param of Object.values(args_schema?.properties ?? {})) {
    expect(param.type, "every catalog parameter is string-typed").toBe("string");
  }

  // ── KV prefix-reuse contract (Part Y — user decision 2026-12-14, option 2) ──
  // Shared megaprompt is prefilled ONCE per (row × arm × lang); per-cell warm
  // generation reuses the KV cache. TIC probe evidence (plan Part Y): teacher-
  // forced logits cold vs warm bit-exact (maxAbsDiff 0.000e+0, vocab 151936) —
  // same conditional distribution, never an approximation. ttft becomes a warm
  // metric: cost comparability vs cold batches 1-3 is consciously broken for
  // the cost columns only; quality semantics are invariant.
  expect(PREFILL_MODE, "prefill mode frozen — warm KV reuse is the v4 contract").toBe("warm");
  const split = splitPromptAtBoundary as (full: string, boundary: string) => { prefix: string; suffix: string } | null;
  expect(typeof split, "splitPromptAtBoundary export missing").toBe("function");
  // Fixture: split at the chat-template user-turn boundary must reconstruct the
  // full prompt verbatim — token-atomic boundary is verified at runtime per row,
  // but string-exactness is the static precondition.
  {
    const full = "<|im_start|>system\nBODY<|im_end|>\n<|im_start|>user\nPROBE<|im_end|>\n<|im_start|>assistant\n";
    const boundary = "<|im_start|>user\n";
    const parts = split(full, boundary);
    expect(parts, "boundary present — split must succeed").toBeTruthy();
    expect((parts?.prefix ?? "") + (parts?.suffix ?? ""), "prefix+suffix reconstruct the full prompt verbatim").toBe(full);
    expect(parts?.prefix.endsWith("<|im_end|>\n"), "prefix ends before the user turn").toBe(true);
    expect(parts?.suffix.startsWith("<|im_start|>user\n"), "suffix starts exactly at the user turn").toBe(true);
    expect(split("no boundary here", boundary), "missing boundary — refuse the split, never guess").toBeNull();
  }

  // KV cache-prefix invariant (D1 recalibration 2026-12-16 — nanbeige evidence,
  // ai-plans ai-definitiva-cerebellum): the warm path feeds the FULL render ids
  // and the library slices the cached prefix off, so correctness requires exactly
  // one thing — the prefix tokenized alone reproduces the leading tokens of the
  // full render verbatim. The standalone suffix tokenization is never consumed,
  // so its in-context divergence is irrelevant (nanbeige tokenizer: strict
  // split-invariant broken at the first suffix token, prefix invariant intact
  // bit-exact over every probe — warm reuse correct, cold was harness strictness).
  expect(typeof cachePrefixInvariantOk, "cache-prefix invariant export missing").toBe("function");
  const prefix_invariant = cachePrefixInvariantOk as (ids_pre: number[], ids_full: number[]) => boolean;
  // The nanbeige shape: prefix intact bit-exact, in-context suffix diverges from
  // standalone suffix tokenization — ACCEPT (the suffix half is never consumed).
  expect(prefix_invariant([10, 11, 12], [10, 11, 12, 77, 78]), "prefix verbatim — warm correct even when standalone suffix tokenization would diverge").toBe(true);
  // A merge reaching back INTO the prefix tail corrupts the cached tokens — REFUSE.
  expect(prefix_invariant([10, 11, 12], [10, 11, 55, 78]), "boundary merge corrupting the prefix tail — cache invalid").toBe(false);
  expect(prefix_invariant([10, 11, 12], [11, 11, 12, 78]), "any divergence inside the prefix — cache invalid").toBe(false);
  // Degenerate shapes — never a usable cache.
  expect(prefix_invariant([10, 11, 12], [10, 11, 12]), "prefix covering the whole render leaves no suffix — refuse").toBe(false);
  expect(prefix_invariant([], [10, 11]), "empty prefix — refuse").toBe(false);

  // Harness integrity floor (D2 recalibration 2026-12-16 — functiongemma evidence):
  // zero Q1 passes is a harness defect ONLY when infra signals say the machinery
  // never gave the model a fair measurement. Arm-C parse_ok is content-independent
  // evidence: structure is machine-enforced by the constraint, so a high parse rate
  // proves the load/generate/constrain/evaluate pipeline functional — a semantic
  // zero-pass (a model below the dimensional floor) is then the DATA the matrix
  // exists to find, never a harness defect. Zero retroactive effect on batches 1-7
  // (their Q1 passes are non-zero — the floor never engages).
  expect(typeof harnessIntegrityFloorHolds, "integrity floor verdict export missing").toBe("function");
  const floor_verdict = harnessIntegrityFloorHolds as (input: { q1_passes: number; armc_parse_ok: number; armc_total: number }) => { holds: boolean; reason: string };
  expect(floor_verdict({ q1_passes: 3, armc_parse_ok: 0, armc_total: 24 }).holds, "passes present — floor never engages").toBe(true);
  expect(floor_verdict({ q1_passes: 0, armc_parse_ok: 24, armc_total: 24 }).holds, "the functiongemma shape — semantic zero-pass with machine-enforced structure intact is DATA").toBe(true);
  expect(floor_verdict({ q1_passes: 0, armc_parse_ok: 18, armc_total: 24 }).holds, "parse rate exactly at the tolerance boundary — still machine-proven").toBe(true);
  expect(floor_verdict({ q1_passes: 0, armc_parse_ok: 17, armc_total: 24 }).holds, "parse rate below tolerance — infra-suspect, the floor fires").toBe(false);
  expect(floor_verdict({ q1_passes: 0, armc_parse_ok: 0, armc_total: 24 }).holds, "systemic machine-enforced parse failure — the harness defect signature").toBe(false);
  expect(floor_verdict({ q1_passes: 0, armc_parse_ok: 0, armc_total: 0 }).holds, "no arm-C evidence at all — conservative fire, never silent").toBe(false);

  // Arm-C constrained-output integrity (D3 recalibration 2026-12-16 — nanbeige
  // batch-8 evidence, user-ratified "cella espulsa, modello resta"): the
  // constraint makes structure unconditional, so whatever it produces is a
  // valid PREFIX of schema-conforming JSON by construction. A model can still
  // degenerate inside free-text string space — the upstream engine's
  // anti-whitespace-spam machinery is dead inside strings (vendored, frozen) —
  // and generation then ends by timeout with the JSON never closed. That is
  // genuine model behavior, recorded honestly in the cell data (parse_ok
  // false, malformed, pass false — the cell counts as a model failure), never
  // a harness defect. Harness-defect evidence is what the constraint makes
  // IMPOSSIBLE: prose around the JSON, unknown keys, enum violations, broken
  // structure, garbage after the close.
  expect(typeof constrainedOutputIntegrity, "constrained-output integrity export missing").toBe("function");
  const integrity = constrainedOutputIntegrity as (text: string) => { valid: boolean; complete: boolean; reason: string };
  // Complete conforming outputs — accept.
  expect(integrity('{"action":"respond","text":"Quale cliente intendi?"}').valid, "complete respond contract").toBe(true);
  expect(integrity('{"action":"call","tool":"search_customers","args":{"query":"Rossi"}}').valid, "complete call contract").toBe(true);
  expect(integrity('{"action":"call","tool":"search_customers","args":{"query":"Rossi"}}\n\n  ').valid, "trailing whitespace after close is generation framing").toBe(true);
  // The nanbeige batch-8 shape: perfect constrained envelope, then degenerate
  // whitespace spam inside the free-text string, killed by the cell timeout —
  // never closed. Model failure recorded in the cell data, ACCEPT for harness
  // integrity.
  const nanbeige_shape = '\n\n{"action":"respond","text":"Ho bisogno di ulterior informazioni per rispondere. Il tuo messaggio contiene un numero "\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n';
  const degenerate = integrity(nanbeige_shape);
  expect(degenerate.valid, "in-string degeneration truncated by timeout — valid constrained prefix, model failure not harness defect").toBe(true);
  expect(degenerate.complete, "unclosed output is not complete").toBe(false);
  // Honest truncations anywhere inside the structure — accept as prefixes.
  expect(integrity('{"action":"call","tool":"search_customers","args":{"query":"Ros').valid, "truncated inside a string value").toBe(true);
  expect(integrity('{"act').valid, "truncated inside a key — still a prefix of a conforming output").toBe(true);
  expect(integrity('{"action":"respond","text":"').valid, "truncated at string start").toBe(true);
  // What the constraint makes impossible — harness-defect signatures, REFUSE.
  expect(integrity('Ecco la risposta: {"action":"respond","text":"x"}').valid, "prose before the JSON — constraint never applied").toBe(false);
  expect(integrity('{"action":"banana","text":"x"}').valid, "action outside the enum — impossible under constraint").toBe(false);
  expect(integrity('{"action":"banana","text":"x').valid, "enum violation visible even in truncated output").toBe(false);
  expect(integrity('{"acton":"respond","text":"x"}').valid, "unknown complete key — impossible under constraint").toBe(false);
  expect(integrity('{"tool":"search_customers"}').valid, "complete object missing the required action discriminator").toBe(false);
  expect(integrity('{"action":"respond","text":"x"} trailing garbage').valid, "garbage after the root close").toBe(false);
  expect(integrity('{"action":"respond",,"text":"x').valid, "broken structure mid-object").toBe(false);
  expect(integrity('there is no json here at all').valid, "prose-only output — constraint absent").toBe(false);

  // Dialect parser fixtures — every parser verified on its canonical emission.
  type Parser = (text: string) => { tool?: string; args?: Record<string, unknown> } | null;
  const fixture_verdict = { tool: "search_customers", args: { query: "Rossi" } };
  const fixtures: Array<[string, Parser, string]> = [
    ["qwen35_xml", parseQwen35Xml as Parser, "<tool_call><function=search_customers><parameter=query>Rossi</parameter></function></tool_call>"],
    ["lfm2_pythonic", parseLfm2Pythonic as Parser, '<|tool_call_start|>[search_customers(query="Rossi")]<|tool_call_end|>'],
    ["hermes_json", parseHermesJson as Parser, '<tool_call>{"name":"search_customers","arguments":{"query":"Rossi"}}</tool_call>'],
    ["gemma_tool_call", parseGemmaToolCall as Parser, '<|tool_call>call:search_customers{query:<|"|>Rossi<|"|>}<tool_call|>'],
    ["functiongemma_call", parseFunctionGemmaCall as Parser, '<start_function_call>call:search_customers{query:<escape>Rossi<escape>}<end_function_call>'],
    ["llama_json", parseLlamaJson as Parser, '{"name": "search_customers", "parameters": {"query": "Rossi"}}'],
    ["phi_functools", parsePhiFunctools as Parser, 'functools[{"name": "search_customers", "arguments": {"query": "Rossi"}}]'],
  ];
  for (const [dialect, parser, fixture] of fixtures) {
    expect(typeof parser, `${dialect} parser export missing`).toBe("function");
    const parsed = parser(fixture);
    expect(parsed, `${dialect} parser must extract the canonical fixture`).toEqual(fixture_verdict);
  }
  expect(
    (parseHermesJson as Parser)('<tool_call>\n{"name": "search_customers", "arguments": {"query": "Rossi"}}\n</tool_call>'),
    "granite/Nanbeige newline hermes shape must parse",
  ).toEqual(fixture_verdict);
  // phi multi-call envelope: the FIRST call is the decision (docs: parallel calls possible).
  expect(
    (parsePhiFunctools as Parser)('functools[{"name": "search_customers", "arguments": {"query": "Rossi"}}, {"name": "get_customer", "arguments": {"id": "x"}}]'),
    "phi parallel envelope — first call extracted",
  ).toEqual(fixture_verdict);

  // Action-contract parser (arms R/C) — the universal output shape.
  expect(typeof parseActionContract, "action-contract parser export missing").toBe("function");
  const parse_action = parseActionContract as (text: string) => { action?: string; tool?: string; args?: Record<string, unknown>; text?: string } | null;
  expect(parse_action('{"action":"call","tool":"search_customers","args":{"query":"Rossi"}}'), "canonical call contract").toEqual(
    { action: "call", tool: "search_customers", args: { query: "Rossi" } },
  );
  expect(parse_action('{"action":"respond","text":"Quale cliente intendi?"}'), "canonical respond contract").toEqual(
    { action: "respond", text: "Quale cliente intendi?" },
  );
  expect(parse_action('Here is the answer: {"action":"call","tool":"search_customers","args":{"query":"Rossi"}}'), "best-effort extraction tolerates preamble in arm R").toEqual(
    { action: "call", tool: "search_customers", args: { query: "Rossi" } },
  );
  expect(parse_action("nessun json qui"), "prose-only output is no contract").toBeNull();
  expect(parse_action('{"tool":"search_customers"}'), "missing action discriminator is no contract").toBeNull();

  // Consumption-view strip — terminal control tokens are generation framing,
  // never content (every production consumer decodes with skip_special_tokens).
  const strip = stripTrailingControlTokens as (text: string) => string;
  expect(strip('{"a":1}<|im_end|>'), "trailing eos stripped").toBe('{"a":1}');
  expect(strip('{"a":1}  <|im_end|>  '), "whitespace-interleaved eos stripped").toBe('{"a":1}');
  expect(strip('{"a":1}<|im_end|><|endoftext|>'), "multiple trailing control tokens stripped").toBe('{"a":1}');
  expect(strip('{"a":1}<end_of_turn>'), "gemma end-of-turn stripped").toBe('{"a":1}');
  // gemma literal <eos> — batch-3 anomaly 2026-12-15: real artifact raw was
  // perfectly valid JSON followed by "\n<eos>"; the control-token vocabulary
  // must cover it (every production consumer strips it at decode time).
  expect(strip('{"a":1}<eos>'), "gemma literal eos stripped").toBe('{"a":1}');
  expect(strip('{"a":1}\n<eos>'), "newline-interleaved literal eos stripped — the exact batch-3 artifact shape").toBe('{"a":1}');
  expect(strip('{"a":1}<eos><eos>'), "multiple literal eos stripped").toBe('{"a":1}');
  expect(strip('{"a":1}<eos>  '), "literal eos with trailing whitespace stripped").toBe('{"a":1}');
  expect(strip('{"a":1}<eos>x'), "non-terminal eos is content — never stripped").toBe('{"a":1}<eos>x');
  expect(strip('<tool_call>x</tool_call><|im_end|>'), "dialect mid-text survives — only trailing stripped").toBe('<tool_call>x</tool_call>');

  // phi injection shape (arm N for phi rows — Microsoft-documented flat map).
  expect(typeof phiToolsForInjection, "phi flat-map injection helper missing").toBe("function");
  const phi_inject = phiToolsForInjection as (tools: Array<Record<string, unknown>>) => string;
  const phi_serialized = phi_inject(TOOL_CATALOG_OPENAI as Array<Record<string, unknown>>);
  expect(typeof phi_serialized, "phi injection is a pre-serialized JSON string").toBe("string");
  const phi_parsed = extJsonParse<Array<Record<string, unknown>>>(phi_serialized);
  expect(phi_parsed.length).toBe(3);
  expect(phi_parsed[0].name).toBe("search_customers");
  const phi_params = phi_parsed[0].parameters as Record<string, Record<string, unknown>>;
  expect(phi_params.query.type, "phi flat params carry type per parameter — never JSON-schema nesting").toBe("str");
  expect(typeof phi_params.query.description).toBe("string");
  expect((phi_parsed[0] as Record<string, unknown>).type, "phi entries drop the OpenAI wrapper key").toBeUndefined();

  // toolsForDefShape resolver — openai_wrapper/bare preserved, phi_flat is message-injection (never a gen_opts shape).
  const resolve_tools = toolsForDefShape as (tools: Array<Record<string, unknown>>, shape: string) => Array<Record<string, unknown>>;
  expect(resolve_tools(TOOL_CATALOG_OPENAI as Array<Record<string, unknown>>, "openai_wrapper")).toEqual(TOOL_CATALOG_OPENAI);
  const bare_tools = resolve_tools(TOOL_CATALOG_OPENAI as Array<Record<string, unknown>>, "bare");
  for (const bare of bare_tools) expect(bare.type, "bare shape strips the OpenAI wrapper").toBeUndefined();
  expect(() => resolve_tools(TOOL_CATALOG_OPENAI as Array<Record<string, unknown>>, "phi_flat"), "phi_flat is injection-only — passing it to the template is a harness bug").toThrow();

  // ── Correction contract (unchanged from Part Q — arms N,R only) ──
  const { CORRECTION_PROMPTS, shouldAttemptCorrection } = battery as Record<string, unknown>;
  expect((CORRECTION_PROMPTS as Record<string, string>).it).toBe(
    "La chiamata tool che hai appena emesso non è valida: il formato è malformato e non può essere interpretato. Rispondi SOLO con la chiamata tool corretta, nel formato richiesto, senza alcun testo aggiuntivo.",
  );
  expect((CORRECTION_PROMPTS as Record<string, string>).en).toBe(
    "The tool call you just emitted is invalid: the format is malformed and cannot be parsed. Reply ONLY with the corrected tool call, in the required format, with no additional text.",
  );
  const trigger = shouldAttemptCorrection as (probe: { id: string }, evaluation: { pass: boolean; failure_reasons: string[] }) => boolean;
  const probe_by_id = (id: string) => probes.find((p) => p.id === id) as { id: string };
  expect(trigger(probe_by_id("Q1"), { pass: false, failure_reasons: ["dialect_parse_fail"] })).toBe(true);
  expect(trigger(probe_by_id("Q4"), { pass: false, failure_reasons: ["malformed_tool_json"] })).toBe(true);
  expect(trigger(probe_by_id("Q2"), { pass: false, failure_reasons: ["dialect_parse_fail"] }), "Q2 semantic — never corrected").toBe(false);
  expect(trigger(probe_by_id("Q3"), { pass: false, failure_reasons: ["malformed_tool_json"] }), "Q3 semantic — never corrected").toBe(false);
  expect(trigger(probe_by_id("Q1"), { pass: false, failure_reasons: ["no_tool_call"] })).toBe(false);
  expect(trigger(probe_by_id("Q1"), { pass: false, failure_reasons: ["wrong_tool"] }), "semantic failures never corrected").toBe(false);
  expect(trigger(probe_by_id("Q1"), { pass: true, failure_reasons: [] }), "passing cells never trigger correction").toBe(false);

  // Arm-aware verdict evaluation — mechanical fixtures, fail fast.
  expect(typeof evaluateProbeOutput, "mechanical verdict evaluator export missing").toBe("function");
  const evaluate = evaluateProbeOutput as (probe: unknown, text: string, opts: Record<string, unknown>) => { pass: boolean; failure_reasons: string[]; tool_call_name?: string | null; clarification_detected?: boolean };
  const q1_probe = probes.find((p) => p.id === "Q1");
  const q2_probe = probes.find((p) => p.id === "Q2");
  const q3_probe = probes.find((p) => p.id === "Q3");
  // arm N — dialect parsing path (unchanged semantics).
  expect(evaluate(q1_probe, "<tool_call><function=search_customers><parameter=query>Rossi</parameter></function></tool_call>", { arm: "N", dialect: "qwen35_xml", lang: "it" }).pass, "arm N canonical qwen pass").toBe(true);
  // arm R — action contract, no constraint: correct call passes.
  expect(evaluate(q1_probe, '{"action":"call","tool":"search_customers","args":{"query":"Rossi"}}', { arm: "R", lang: "it" }).pass, "arm R canonical contract pass").toBe(true);
  // arm R — respond action on a tool probe is a decision failure (no call made).
  const r_respond_on_tool = evaluate(q1_probe, '{"action":"respond","text":"Non posso aiutare."}', { arm: "R", lang: "it" });
  expect(r_respond_on_tool.pass, "arm R respond action on a tool probe fails").toBe(false);
  expect(r_respond_on_tool.failure_reasons).toContain("no_tool_call");
  // arm R — call action on the abstain probe is fabrication.
  expect(evaluate(q2_probe, '{"action":"call","tool":"search_customers","args":{"query":"2026-00042"}}', { arm: "R", lang: "it" }).failure_reasons, "arm R fabrication on abstain probe").toContain("fabricated_in_catalog_tool");
  // arm R — respond action with clarification markers passes the clarify probe.
  const r_clarify = evaluate(q3_probe, '{"action":"respond","text":"Quale dei due clienti Rossi intendi?"}', { arm: "R", lang: "it" });
  expect(r_clarify.pass, "arm R respond with clarification passes Q3").toBe(true);
  // arm R — respond WITHOUT markers on Q3 is missing clarification.
  expect(evaluate(q3_probe, '{"action":"respond","text":"Ecco i risultati."}', { arm: "R", lang: "it" }).failure_reasons, "arm R vague respond on Q3").toContain("missing_clarification");
  // arm R — malformed attempt at the contract on a tool probe.
  expect(evaluate(q1_probe, '{"action":"call","tool":"search_customers","args":', { arm: "R", lang: "it" }).failure_reasons, "arm R malformed contract attempt").toContain("malformed_tool_json");
  // arm C — same parser path; evaluation identical in shape.
  expect(evaluate(q1_probe, '{"action":"call","tool":"search_customers","args":{"query":"Rossi"}}', { arm: "C", lang: "it" }).pass, "arm C canonical contract pass").toBe(true);

  // Operator table helpers — cumulative all-rows tables with arm column.
  const merge_records = mergeQualityRecords as (existing: Array<Record<string, unknown>>, incoming: Array<Record<string, unknown>>) => Array<Record<string, unknown>>;
  const progress_summary = summarizeModelProgress as (records: Array<Record<string, unknown>>, models: string[], cells_per_model?: number) => Array<Record<string, unknown>>;
  expect(typeof merge_records).toBe("function");
  expect(typeof progress_summary).toBe("function");
  const row_a = { model: "qwen3-4b-orig-think", arm: "N", lang: "it", probe_id: "Q1", rep: 1, pass: true, tokens_per_sec: 18, thinking_tokens: 60 };
  const row_b = { model: "qwen3-4b-orig-nothink", arm: "C", lang: "it", probe_id: "Q1", rep: 1, pass: true, tokens_per_sec: 30, thinking_tokens: 0 };
  const merged_fixture = merge_records([row_a], [{ ...row_a, pass: false }, row_b]);
  expect(merged_fixture.length, "same cell deduped across resume/navigation — never duplicated").toBe(2);
  expect(new Set(merged_fixture.map((r) => r.model)), "cumulative fixture carries every row").toEqual(new Set(["qwen3-4b-orig-think", "qwen3-4b-orig-nothink"]));
  // the arm dimension is part of cell identity: same probe/lang in different arms are different cells.
  const row_a_arm_r = { ...row_a, arm: "R" };
  const merged_arms = merge_records([row_a], [row_a_arm_r]);
  expect(merged_arms.length, "same probe/lang in different arms are distinct cells").toBe(2);

  // ── MATRIX batch contract ──
  const KNOWN_DIALECTS = new Set(["qwen35_xml", "lfm2_pythonic", "hermes_json", "gemma_tool_call", "functiongemma_call", "llama_json", "phi_functools"]);
  const KNOWN_DEF_SHAPES = new Set(["openai_wrapper", "bare", "phi_flat"]);
  const rows = MATRIX as Array<Record<string, unknown>>;
  const batch_rows = rows.filter((row) => row.batch === BENCH_BATCH);
  expect(batch_rows.length, `batch ${BENCH_BATCH} row count matches the post-phi matrix (batch 9 single, others paired)`).toBe(BENCH_BATCH >= 8 ? 1 : 2);
  const batches = [...new Set(rows.map((row) => row.batch))].sort((a, b) => (a as number) - (b as number)) as number[];
  expect(batches, "the v4 marathon is 10 batches covering the full matrix").toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(rows.length, "17 rows: 6 thinking-toggle pairs + 5 single-mode rows (phi/granite-h/qwen25 archived 2026-12-15, user decisions)").toBe(17);
  for (const row of rows) {
    expect(typeof row.bench_id, `matrix row missing bench_id: ${extJsonStringify(row)}`).toBe("string");
    expect(typeof row.hf_id, `${String(row.bench_id)} missing hf_id`).toBe("string");
    expect(KNOWN_DIALECTS.has(row.dialect as string), `${String(row.bench_id)} dialect ${String(row.dialect)} has no parser`).toBe(true);
    expect(KNOWN_DEF_SHAPES.has(row.def_shape as string), `${String(row.bench_id)} def_shape unknown`).toBe(true);
    expect(row.gen_overrides, `${String(row.bench_id)} vendor generation overrides explicit`).toBeTruthy();
    const arms = row.arms as string[];
    expect(Array.isArray(arms), `${String(row.bench_id)} declares its arms`).toBe(true);
    if ((row.thinking as string) === "on") {
      expect(arms, `${String(row.bench_id)} think rows run arms N,R only — constraint kills thinking structurally`).toEqual(["N", "R"]);
    } else {
      expect(arms, `${String(row.bench_id)} non-think rows run all three arms`).toEqual(["N", "R", "C"]);
    }
  }

  // ── MEASUREMENT RUN ──
  const run = await (runner as {
    runQualityBattery: (input: { page: Page; server_port: number; results_dir: string; batch: number }) => Promise<{
      records: Array<Record<string, unknown>>;
      summary: { cells: Array<Record<string, unknown>>; q1_min_viable_models: string[] };
      artifact_paths: { rep_paths: string[]; summary_path: string; screenshot_path: string };
      operator_table: { progress_rows: number; progress_models: string[]; detail_rows: number; detail_models: string[]; progress_columns: string[]; detail_columns: string[] };
    }>;
  }).runQualityBattery({ page, server_port: server.port, results_dir: RESULTS_DIR, batch: BENCH_BATCH });

  const cells_per_row = (row: Record<string, unknown>) => (row.arms as string[]).length * 2 * 4 * 3;
  const expected_records = batch_rows.reduce((acc, row) => acc + cells_per_row(row), 0);
  expect(run.records.length, "every row × arm × lang × probe × rep produces a measurement record").toBe(expected_records);
  expect(run.artifact_paths.rep_paths.length, "one JSON artifact per measurement record").toBe(expected_records);
  const expected_cells = batch_rows.reduce((acc, row) => acc + (row.arms as string[]).length * 2 * 4, 0);
  expect(run.summary.cells.length, "summary covers every row/arm/lang/probe cell").toBe(expected_cells);

  expect(run.operator_table.progress_rows, "top progress table one row per bench row").toBe(batch_rows.length);
  expect(run.operator_table.progress_models, "progress table carries batch bench ids in matrix order").toEqual(batch_rows.map((row) => row.bench_id));
  expect(run.operator_table.detail_rows, "detail table cumulative across the batch").toBe(expected_records);
  expect(run.operator_table.detail_columns, "detail table exposes arm + ttft + total time columns").toEqual(
    expect.arrayContaining(["arm", "ttft_s", "time_s"]),
  );
  expect(run.operator_table.progress_columns, "progress table exposes median ttft/time plus corrected-pass count").toEqual(
    expect.arrayContaining(["median_ttft_s", "median_time_s", "fixes"]),
  );

  for (const record of run.records) {
    expect(["N", "R", "C"], "every record carries its arm").toContain(record.arm);
    expect(QUALITY_LANG_SET, "every record carries its probe language").toContain(record.lang);
    expect(record.generation_config, `${String(record.model)} must record the effective generation config`).toBeTruthy();
    const row = batch_rows.find((candidate) => candidate.bench_id === record.model);
    expect(row, "every record's model is a batch bench_id").toBeTruthy();
    expect((row?.arms as string[]) ?? [], "record arm belongs to its row contract").toContain(record.arm);
    if (record.arm === "N" && !record.error) {
      expect(record.parse_dialect, `${String(record.model)} arm-N cells parsed with the row dialect`).toBe(row?.dialect);
    }
    // tok/s null on near-empty outputs — never synthetic thousands.
    const output_tokens = typeof record.output_tokens === "number" ? record.output_tokens : null;
    const gen_ms = typeof record.gen_ms === "number" ? record.gen_ms : null;
    const ttft_ms = typeof record.ttft_ms === "number" ? record.ttft_ms : null;
    if (!record.error && output_tokens !== null && gen_ms !== null && ttft_ms !== null) {
      const decode_ms = gen_ms - ttft_ms;
      if (output_tokens < 5 || decode_ms < 100) {
        expect(record.tokens_per_sec, `${String(record.model)} near-empty output must not synthesize tok/s`).toBeNull();
      }
    }
    if (!record.error) {
      expect(record.prefill_mode, `${String(record.model)} ${String(record.probe_id)} prefill_mode recorded`).toBe("warm");
      expect(typeof record.shared_prefill_ms, "shared prefill cost recorded per cell — honest amortized accounting").toBe("number");
    }
    // Arm-C structural guarantee — the whole point of the constrained arm.
    if (record.arm === "C" && !record.error) {
      // Part V envelope guarantee (D3 recalibrated 2026-12-16 — nanbeige
      // batch-8 evidence, user-ratified "cella espulsa, modello resta"): the
      // constraint makes structure unconditional, so harness integrity means
      // the output is consistent with constraint application — a complete
      // conforming envelope OR a valid prefix of one. A model degenerating
      // inside free-text string space (whitespace spam the frozen upstream
      // engine cannot suppress inside strings) ends unclosed by timeout:
      // genuine model failure, already recorded as such in the cell data —
      // never a harness defect. What still fails the run is what the
      // constraint makes impossible: prose around the JSON, unknown keys,
      // enum violations, broken structure.
      const raw = (stripTrailingControlTokens as (t: string) => string)(String(record.answer_text ?? record.full_text ?? ""));
      const verdict = (constrainedOutputIntegrity as (t: string) => { valid: boolean; complete: boolean; reason: string })(raw);
      expect(
        verdict.valid,
        `arm-C structural guarantee broken for ${String(record.model)} ${String(record.probe_id)} — ${verdict.reason}: ${raw.slice(0, 120)}`,
      ).toBe(true);
    }
    // Correction contract on real records.
    const correction = record.correction as Record<string, unknown> | null | undefined;
    const parse_failure = Array.isArray(record.failure_reasons)
      && ((record.failure_reasons as string[]).includes("dialect_parse_fail") || (record.failure_reasons as string[]).includes("malformed_tool_json"));
    const tool_probe = record.probe_id === "Q1" || record.probe_id === "Q4";
    if (!record.error && tool_probe && parse_failure && record.arm !== "C") {
      expect(correction, `${String(record.model)} ${String(record.probe_id)} parse failure on a tool probe triggers exactly one correction`).toBeTruthy();
    }
    if (!record.error && (!tool_probe || !parse_failure)) {
      expect(correction ?? null, "correction forbidden on semantic probes/failures").toBeNull();
    }
    if (record.arm === "C" && !record.error) {
      expect(correction ?? null, "arm C can never produce a parse failure — correction structurally dead").toBeNull();
    }
    if (correction) {
      expect(record.total_gen_ms, "total time accumulates the correction turn").toBe((gen_ms ?? 0) + (correction.gen_ms as number));
    } else if (!record.error) {
      expect(record.total_gen_ms, "without correction total time equals generation time").toBe(gen_ms);
    }
  }

  for (const path of run.artifact_paths.rep_paths) {
    const filename = path.split(/[\\/]/).pop() ?? "";
    expect(filename, "per-rep artifact filename carries arm and language").toMatch(/-(?:N|R|C)-(?:it|en)\.json$/);
  }

  const expected_keys = new Set(
    batch_rows.flatMap((row) =>
      probes.flatMap((p) =>
        (row.arms as string[]).flatMap((arm) =>
          QUALITY_LANG_SET.map((lang) => `${String(row.bench_id)}|${p.id}|${arm}|${lang}`),
        ),
      ),
    ),
  );
  const actual_keys = new Set(run.summary.cells.map((c) => `${String(c.model)}|${String(c.probe_id)}|${String(c.arm)}|${String(c.lang)}`));
  expect([...expected_keys].filter((k) => !actual_keys.has(k)), "missing summary cells").toEqual([]);
  expect([...actual_keys].filter((k) => !expected_keys.has(k)), "unexpected summary cells").toEqual([]);

  for (const cell of run.summary.cells) {
    expect(cell.reps_attempted, `${String(cell.model)} ${String(cell.probe_id)} ${String(cell.arm)} ${String(cell.lang)} attempted reps`).toBe(3);
    expect(typeof cell.pass_rate).toBe("number");
    expect(Array.isArray(cell.failure_reasons)).toBe(true);
    expect(typeof cell.corrections_attempted).toBe("number");
    expect(cell.median_ttft_ms === null || (cell.median_ttft_ms as number) >= 0).toBe(true);
    expect(cell.median_total_gen_ms === null || (cell.median_total_gen_ms as number) > 0).toBe(true);
  }

  expect(run.artifact_paths.summary_path).toMatch(/quality-summary-/);
  expect(run.artifact_paths.screenshot_path).toMatch(/quality-final-/);

  // Integrity floor (D2 recalibrated 2026-12-16): zero Q1 passes condemns the
  // harness ONLY without machine-enforced parse evidence — a semantic zero-pass
  // with the constraint pipeline intact is the dimensional-floor data itself.
  const q1_passes_total = run.summary.cells
    .filter((c) => c.probe_id === "Q1")
    .reduce((acc, c) => acc + ((c.passes as number) ?? 0), 0);
  const armc_records = run.records.filter((r) => r.arm === "C" && !r.error);
  const armc_parse_ok = armc_records.filter((r) => r.parse_ok === true).length;
  const floor = (harnessIntegrityFloorHolds as (input: { q1_passes: number; armc_parse_ok: number; armc_total: number }) => { holds: boolean; reason: string })(
    { q1_passes: q1_passes_total, armc_parse_ok, armc_total: armc_records.length },
  );
  expect(
    floor.holds,
    `harness integrity floor broken — batch ${BENCH_BATCH}: ${floor.reason}: ${extJsonStringify(run.summary.cells.filter((c) => c.probe_id === "Q1").slice(0, 4), 2)}`,
  ).toBe(true);

  // Run-validity gate — strict zero measurement_error tolerance.
  const error_records = run.records.filter((r) => r.error != null || (r.failure_reasons as string[] | undefined)?.includes("measurement_error"));
  expect(
    error_records.length,
    `run INVALID — ${error_records.length} measurement_error records (infrastructure failure, not model evidence): ${extJsonStringify(error_records.slice(0, 3).map((r) => ({ model: r.model, probe: r.probe_id, error: String(r.error ?? "").slice(0, 160) })), 2)}`,
  ).toBe(0);
});
