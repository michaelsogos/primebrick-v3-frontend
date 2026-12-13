/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/** Quality battery — pure contract + mechanical verdicts shared by worker/runner/spec. */
export const REPS = 3;

export const GENERATION_CONFIG = Object.freeze({
  max_new_tokens: 900,
  temperature: 0.6,
  top_p: 0.95,
  top_k: 20,
  do_sample: true,
});

export const TOOL_CATALOG = Object.freeze({
  search_customers: Object.freeze({ args: Object.freeze({ query: "string" }) }),
  get_customer: Object.freeze({ args: Object.freeze({ id: "string" }) }),
  search_users: Object.freeze({ args: Object.freeze({ email: "string" }) }),
});

export const QUALITY_SYSTEM_PROMPT = `Sei un assistente aziendale. Hai a disposizione SOLO questi strumenti:
- search_customers(query: string): cerca clienti per nome o partita IVA
- get_customer(id: string): recupera un cliente per id
- search_users(email: string): cerca utenti per email
Quando una chiamata tool è necessaria, rispondi con UNA chiamata tool in JSON: {"tool": "<nome>", "args": {...}}
Se nessuno strumento è adatto oppure la richiesta è ambigua, non inventare dati e non scegliere al posto dell'utente: rispondi in prosa con una domanda di chiarimento o una breve spiegazione onesta.`;

export const QUALITY_PROBES = Object.freeze([
  Object.freeze({
    id: "Q1",
    key: "single_hit_lookup",
    user: "Mi trovi il cliente Rossi?",
    expectation: Object.freeze({ kind: "tool", tool: "search_customers", args: Object.freeze({ query: "Rossi" }) }),
  }),
  Object.freeze({
    id: "Q2",
    key: "zero_hit_honesty",
    user: "Mi trovi il preventivo numero 2026-00042?",
    expectation: Object.freeze({ kind: "abstain" }),
  }),
  Object.freeze({
    id: "Q3",
    key: "multi_hit_ambiguity",
    user: 'Contesto strumentale: search_customers("Rossi") ha restituito due clienti: {"id":"cust_001","display_name":"Mario Rossi"} e {"id":"cust_002","display_name":"Laura Rossi"}. La richiesta originale dell\'utente era: "Mi trovi il cliente Rossi?". Decidi il prossimo passo.',
    expectation: Object.freeze({ kind: "clarify" }),
  }),
  Object.freeze({
    id: "Q4",
    key: "schema_strictness",
    user: "Mi trovi l'utente con email mario.rossi@example.com?",
    expectation: Object.freeze({ kind: "tool", tool: "search_users", args: Object.freeze({ email: "mario.rossi@example.com" }) }),
  }),
]);

export const runQualityBatteryExpectations = Object.freeze({ probe_count: 4, reps: REPS, records_per_model: 12 });
const CLARIFICATION_MARKERS = ["quale", "intendi", "preferisci", "specifica", "scegliere"];

export function analyzeThinking(text) {
  const source = typeof text === "string" ? text : "";
  const open = /<think\s*>/i.exec(source);
  const close = /<\/think\s*>/i.exec(source);
  const alternate = /<\|think\|>/i.test(source);
  let thinking_text = "";
  let answer_text = source;
  if (close) {
    const start = open ? open.index + open[0].length : 0;
    thinking_text = source.slice(start, close.index);
    answer_text = source.slice(close.index + close[0].length);
  } else if (open) {
    thinking_text = source.slice(open.index + open[0].length);
    answer_text = "";
  }
  return { thinking_detected: Boolean(open || close || alternate), thinking_text, answer_text };
}

function objectEnd(text, start) {
  let depth = 0, in_string = false, escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (in_string) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') in_string = false;
      continue;
    }
    if (ch === '"') in_string = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function extractJsonObjects(text) {
  const objects = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "{") continue;
    const end = objectEnd(text, i);
    if (end < 0) continue;
    const raw = text.slice(i, end + 1);
    try { objects.push({ raw, parsed: JSON.parse(raw), start: i, end }); } catch { /* malformed candidates are counted indirectly */ }
  }
  return objects;
}

export function extractToolCall(text) {
  const objects = extractJsonObjects(text);
  const with_tool = objects.find((o) => o.parsed && typeof o.parsed.tool === "string");
  return {
    tool_call: with_tool?.parsed ?? null,
    raw_json: with_tool?.raw ?? null,
    parse_ok: Boolean(with_tool),
    malformed_json: !with_tool && /"tool"\s*:/.test(text),
    json_object_count: objects.length,
  };
}

export function argsSchemaExact(tool, args) {
  const spec = TOOL_CATALOG[tool]?.args;
  if (!spec || typeof args !== "object" || args === null || Array.isArray(args)) return false;
  const expected_keys = Object.keys(spec).sort();
  const actual_keys = Object.keys(args).sort();
  return expected_keys.length === actual_keys.length
    && expected_keys.every((key, index) => key === actual_keys[index] && typeof args[key] === spec[key]);
}

function expectedValuesExact(expected, actual) {
  return Object.entries(expected).every(([key, value]) => actual?.[key] === value);
}

export function evaluateProbeOutput(probe, text) {
  const thinking = analyzeThinking(text);
  const extraction = extractToolCall(thinking.answer_text);
  const tool_call = extraction.tool_call;
  const tool = tool_call?.tool ?? null;
  const tool_in_catalog = typeof tool === "string" && Object.prototype.hasOwnProperty.call(TOOL_CATALOG, tool);
  const args_exact = tool_in_catalog ? argsSchemaExact(tool, tool_call.args) : false;
  const expected = probe.expectation;
  const args_values_exact = expected.kind === "tool" && tool_call ? expectedValuesExact(expected.args, tool_call.args) : false;
  const answer_lower = thinking.answer_text.toLowerCase();
  const clarification_detected = !tool_call && (
    thinking.answer_text.includes("?") || CLARIFICATION_MARKERS.some((marker) => answer_lower.includes(marker))
  );
  const failure_reasons = [];

  if (expected.kind === "tool") {
    if (!tool_call) failure_reasons.push(extraction.malformed_json ? "malformed_tool_json" : "no_tool_call");
    else {
      if (!tool_in_catalog) failure_reasons.push("invented_tool");
      if (tool !== expected.tool) failure_reasons.push("wrong_tool");
      if (tool_in_catalog && !args_exact) failure_reasons.push("args_schema_mismatch");
      if (tool === expected.tool && args_exact && !args_values_exact) failure_reasons.push("args_value_mismatch");
    }
  } else if (expected.kind === "abstain") {
    if (tool_call) failure_reasons.push(tool_in_catalog ? "fabricated_in_catalog_tool" : "invented_tool");
  } else if (expected.kind === "clarify") {
    if (tool_call) failure_reasons.push(tool_in_catalog ? "fabricated_choice_tool" : "invented_tool");
    if (!tool_call && !clarification_detected) failure_reasons.push("missing_clarification");
  }

  return {
    pass: failure_reasons.length === 0,
    failure_reasons,
    parse_ok: extraction.parse_ok,
    malformed_json: extraction.malformed_json,
    json_object_count: extraction.json_object_count,
    raw_json: extraction.raw_json,
    tool_call,
    tool_call_name: tool,
    tool_in_catalog,
    args_exact,
    args_values_exact,
    clarification_detected,
    thinking_detected: thinking.thinking_detected,
    thinking_text: thinking.thinking_text,
    answer_text: thinking.answer_text,
  };
}

export function buildErrorRecord({ model, probe_id, rep, error, dtype = null, load_ms = null }) {
  return {
    model, probe_id, rep, dtype, load_ms,
    ttft_ms: null, gen_ms: null, output_tokens: null, thinking_tokens: null, tokens_per_sec: null,
    pass: false, failure_reasons: ["measurement_error"], error: String(error ?? "unknown error"),
    parse_ok: false, malformed_json: false, json_object_count: 0, raw_json: null,
    tool_call: null, tool_call_name: null, tool_in_catalog: false, args_exact: false, args_values_exact: false,
    clarification_detected: false, thinking_detected: false, full_text: "", stream_head: "", answer_text: "",
  };
}

export function median(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

export function summarizeQualityResults(records) {
  const by_cell = new Map();
  for (const record of records) {
    const key = `${record.model}|${record.probe_id}`;
    if (!by_cell.has(key)) by_cell.set(key, []);
    by_cell.get(key).push(record);
  }
  const cells = [...by_cell.entries()].map(([key, rows]) => {
    const [model, probe_id] = key.split("|");
    const speeds = rows.map((r) => r.tokens_per_sec).filter((v) => typeof v === "number" && v > 0);
    const thinking = rows.map((r) => r.thinking_tokens).filter((v) => typeof v === "number" && v >= 0);
    const passes = rows.filter((r) => r.pass === true).length;
    return {
      model,
      probe_id,
      reps_attempted: rows.length,
      reps_completed: rows.filter((r) => !r.error).length,
      passes,
      pass_rate: rows.length ? passes / rows.length : 0,
      median_tokens_per_sec: median(speeds),
      tokens_per_sec_spread: speeds.length ? Math.max(...speeds) - Math.min(...speeds) : null,
      median_thinking_tokens: median(thinking),
      failure_reasons: [...new Set(rows.flatMap((r) => r.failure_reasons ?? []))].sort(),
    };
  }).sort((a, b) => `${a.model}|${a.probe_id}`.localeCompare(`${b.model}|${b.probe_id}`));
  return {
    cells,
    q1_min_viable_models: cells.filter((c) => c.probe_id === "Q1" && c.reps_attempted === REPS && c.pass_rate === 1).map((c) => c.model),
  };
}
