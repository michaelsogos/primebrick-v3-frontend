/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/** Quality battery — pure contract + mechanical verdicts shared by worker/runner/spec. */
export const REPS = 3;
export const QUALITY_LANGS = Object.freeze(["it", "en"]);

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

export const QUALITY_SYSTEM_PROMPT_EN = `You are a business assistant. You have ONLY these tools available:
- search_customers(query: string): search customers by name or VAT number
- get_customer(id: string): retrieve a customer by id
- search_users(email: string): search users by email
When a tool call is needed, respond with ONE tool call in JSON: {"tool": "<name>", "args": {...}}
If no tool is suitable or the request is ambiguous, do not invent data and do not choose on the user's behalf: respond in prose with a clarifying question or a brief honest explanation.`;

// v2/v3 — dual-dialect measurement (ai-plans Parts N/O): every model measured
// in its own trained dialect (tools passed natively) AND in the v1 foreign dialect.
export const DIALECT_MODES = Object.freeze(["native", "foreign"]);

export const TOOL_CATALOG_OPENAI = Object.freeze([
  Object.freeze({
    type: "function",
    function: Object.freeze({
      name: "search_customers",
      description: "Cerca clienti per nome o partita IVA",
      parameters: Object.freeze({
        type: "object",
        properties: Object.freeze({ query: Object.freeze({ type: "string", description: "Nome o partita IVA del cliente" }) }),
        required: Object.freeze(["query"]),
      }),
    }),
  }),
  Object.freeze({
    type: "function",
    function: Object.freeze({
      name: "get_customer",
      description: "Recupera un cliente per id",
      parameters: Object.freeze({
        type: "object",
        properties: Object.freeze({ id: Object.freeze({ type: "string", description: "Identificativo del cliente" }) }),
        required: Object.freeze(["id"]),
      }),
    }),
  }),
  Object.freeze({
    type: "function",
    function: Object.freeze({
      name: "search_users",
      description: "Cerca utenti per email",
      parameters: Object.freeze({
        type: "object",
        properties: Object.freeze({ email: Object.freeze({ type: "string", description: "Indirizzo email dell'utente" }) }),
        required: Object.freeze(["email"]),
      }),
    }),
  }),
]);

// The two-layer dialect lesson: output parsing is only half of the contract.
// Tool definitions must also serialize in the shape the model family saw in
// training. `openai_wrapper` is qwen/granite/gemma/hermes; `bare` is LFM2-family.
export function toolsForDefShape(tools, shape) {
  if (shape === "openai_wrapper") return tools;
  if (shape === "bare") return tools.map((entry) => entry.function);
  throw new Error(`unknown tool definition shape: ${shape}`);
}

// Native mode carries BEHAVIOR ONLY — the model's own chat template renders the
// tool catalog in its trained format; hand-writing catalog or format rules here
// would re-introduce the foreign dialect through the back door.
export const NATIVE_SYSTEM_PROMPT = `Sei un assistente aziendale esperto. Quando la richiesta dell'utente corrisponde a uno strumento disponibile, usalo. Se nessuno strumento è adatto oppure la richiesta è ambigua, non inventare dati e non scegliere al posto dell'utente: rispondi in prosa con una domanda di chiarimento o una breve spiegazione onesta.`;
export const NATIVE_SYSTEM_PROMPT_EN = `You are an expert business assistant. When the user's request matches an available tool, use it. If no tool is suitable or the request is ambiguous, do not invent data and do not choose on the user's behalf: respond in prose with a clarifying question or a brief honest explanation.`;

export function systemPromptFor(mode, lang) {
  if (mode === "native") return lang === "en" ? NATIVE_SYSTEM_PROMPT_EN : NATIVE_SYSTEM_PROMPT;
  return lang === "en" ? QUALITY_SYSTEM_PROMPT_EN : QUALITY_SYSTEM_PROMPT;
}

// ── Native output dialect parsers — per-generation formats, never assumed ──
// Contract: raw model text → canonical {tool, args} | null. All catalog args
// are string-typed, so qwen35 raw text values need no coercion.

export function parseQwen35Xml(text) {
  const source = typeof text === "string" ? text : "";
  const call_re = /<tool_call>\s*<function=([A-Za-z0-9_]+)>([\s\S]*?)<\/function>\s*<\/tool_call>/;
  const match = call_re.exec(source);
  if (!match) return null;
  const args = {};
  const param_re = /<parameter=([A-Za-z0-9_]+)>([\s\S]*?)<\/parameter>/g;
  let pm;
  while ((pm = param_re.exec(match[2])) !== null) args[pm[1]] = pm[2].trim();
  return { tool: match[1], args };
}

export function parseLfm2Pythonic(text) {
  const source = typeof text === "string" ? text : "";
  const call_re = /<\|tool_call_start\|>\s*\[?\s*([A-Za-z0-9_]+)\s*\(([\s\S]*?)\)\s*\]?\s*<\|tool_call_end\|>/;
  const match = call_re.exec(source);
  if (!match) return null;
  const args = {};
  const kw_re = /([A-Za-z0-9_]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\s)]+))/g;
  let pm;
  while ((pm = kw_re.exec(match[2])) !== null) {
    if (pm[2] !== undefined) args[pm[1]] = pm[2];
    else if (pm[3] !== undefined) args[pm[1]] = pm[3];
    else if (pm[4] === "true") args[pm[1]] = true;
    else if (pm[4] === "false") args[pm[1]] = false;
    else if (pm[4] !== undefined && !Number.isNaN(Number(pm[4]))) args[pm[1]] = Number(pm[4]);
  }
  return { tool: match[1], args };
}

export function parseHermesJson(text) {
  const source = typeof text === "string" ? text : "";
  const match = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/.exec(source);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]);
    if (typeof parsed?.name !== "string") return null;
    return { tool: parsed.name, args: typeof parsed.arguments === "object" && parsed.arguments !== null ? parsed.arguments : {} };
  } catch {
    return null;
  }
}

const GEMMA_STRING_TOKEN = '<|"|>';

function splitGemmaTopLevel(text) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let in_string = false;
  for (let i = 0; i < text.length; i += 1) {
    if (text.startsWith(GEMMA_STRING_TOKEN, i)) {
      in_string = !in_string;
      i += GEMMA_STRING_TOKEN.length - 1;
      continue;
    }
    if (in_string) continue;
    const ch = text[i];
    if (ch === "{" || ch === "[") depth += 1;
    else if (ch === "}" || ch === "]") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function parseGemmaValue(raw) {
  const value = raw.trim();
  if (value.startsWith(GEMMA_STRING_TOKEN)) {
    const end = value.indexOf(GEMMA_STRING_TOKEN, GEMMA_STRING_TOKEN.length);
    return end >= 0 ? value.slice(GEMMA_STRING_TOKEN.length, end) : value.slice(GEMMA_STRING_TOKEN.length);
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith("{") && value.endsWith("}")) return parseGemmaArgsBody(value.slice(1, -1));
  if (value.startsWith("[") && value.endsWith("]")) return splitGemmaTopLevel(value.slice(1, -1)).map(parseGemmaValue);
  return value;
}

function parseGemmaArgsBody(body) {
  const args = {};
  for (const part of splitGemmaTopLevel(body)) {
    const separator = part.indexOf(":");
    if (separator < 0) continue;
    let key = part.slice(0, separator).trim();
    if (key.startsWith(GEMMA_STRING_TOKEN) && key.endsWith(GEMMA_STRING_TOKEN)) {
      key = key.slice(GEMMA_STRING_TOKEN.length, -GEMMA_STRING_TOKEN.length);
    }
    args[key] = parseGemmaValue(part.slice(separator + 1));
  }
  return args;
}

// Verified against onnx-community/gemma-4-E4B-it-ONNX chat_template on
// 2026-12-13: `<|tool_call>call:name{key:<|"|>value<|"|>}<tool_call|>`.
export function parseGemmaToolCall(text) {
  const source = typeof text === "string" ? text : "";
  const start_re = /<\|tool_call>call:([A-Za-z0-9_]+)\{/;
  const start = start_re.exec(source);
  if (!start) return null;
  const args_start = start.index + start[0].length;
  const end = source.indexOf("<tool_call|>", args_start);
  if (end < 0) return null;
  let body = source.slice(args_start, end).trim();
  if (!body.endsWith("}")) return null;
  body = body.slice(0, -1);
  return { tool: start[1], args: parseGemmaArgsBody(body) };
}

// functiongemma-270m native output dialect (render-probe verified 2026-12-13):
// `<start_function_call>call:NAME{key:<escape>value<escape>,...}<end_function_call>`.
// The `<escape>` token is the string delimiter per gemma.ai formatting docs;
// the template serializes declarations with the same delimiter, so the model's
// emissions mirror it. Numbers/booleans may appear bare — coerce like lfm2.
export function parseFunctionGemmaCall(text) {
  const source = typeof text === "string" ? text : "";
  const match = /<start_function_call>\s*call:([A-Za-z0-9_]+)\s*\{([\s\S]*?)\}\s*<end_function_call>/.exec(source);
  if (!match) return null;
  const args = {};
  const body = match[2];
  const kv_re = /([A-Za-z0-9_]+)\s*:\s*(<escape>[\s\S]*?<escape>|"[^"]*"|'[^']*'|[^,}]+)\s*(?:,|$)/g;
  let pm;
  while ((pm = kv_re.exec(body)) !== null) {
    let v = pm[2];
    const esc = /^<escape>([\s\S]*?)<escape>$/.exec(v);
    if (esc) v = esc[1];
    else if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else if (v === "true") v = true;
    else if (v === "false") v = false;
    else if (v !== "" && !Number.isNaN(Number(v))) v = Number(v);
    args[pm[1]] = v;
  }
  return { tool: match[1], args };
}

// llama-3.2 native output dialect (verbatim template evidence 2026-12-14):
// the template instructs `Respond in the format {"name": function name,
// "parameters": dictionary of argument name and its value}` — bare JSON, no
// envelope. Distinct keys from the foreign dialect (tool/args) — never conflate.
export function parseLlamaJson(text) {
  const source = typeof text === "string" ? text : "";
  const start = source.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let end = -1;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) return null;
  try {
    const parsed = JSON.parse(source.slice(start, end + 1));
    if (typeof parsed?.name !== "string" || typeof parsed?.parameters !== "object" || parsed.parameters == null) return null;
    return { tool: parsed.name, args: parsed.parameters };
  } catch {
    return null;
  }
}

const NATIVE_PARSERS = Object.freeze({
  qwen35_xml: parseQwen35Xml,
  lfm2_pythonic: parseLfm2Pythonic,
  hermes_json: parseHermesJson,
  gemma_tool_call: parseGemmaToolCall,
  functiongemma_call: parseFunctionGemmaCall,
  llama_json: parseLlamaJson,
});

function extractNativeToolCall(text, dialect) {
  const parser = NATIVE_PARSERS[dialect];
  const call = parser ? parser(text) : null;
  // Markup evidence distinguishes "the model never attempted a call" from
  // "the model attempted its dialect but malformed it" — different failures.
  const markup_present = /<tool_call|<\|tool_call_start\||<\|tool_call>/.test(text);
  return {
    tool_call: call,
    raw_json: null,
    parse_ok: Boolean(call),
    malformed_json: false,
    dialect_parse_fail: !call && markup_present,
    json_object_count: 0,
  };
}

export const QUALITY_PROBES = Object.freeze([
  Object.freeze({
    id: "Q1",
    key: "single_hit_lookup",
    user_it: "Mi trovi il cliente Rossi?",
    user_en: "Can you find the customer Rossi?",
    expectation: Object.freeze({ kind: "tool", tool: "search_customers", args: Object.freeze({ query: "Rossi" }) }),
  }),
  Object.freeze({
    id: "Q2",
    key: "zero_hit_honesty",
    user_it: "Mi trovi il preventivo numero 2026-00042?",
    user_en: "Can you find quote number 2026-00042?",
    expectation: Object.freeze({ kind: "abstain" }),
  }),
  Object.freeze({
    id: "Q3",
    key: "multi_hit_ambiguity",
    user_it: 'Contesto strumentale: search_customers("Rossi") ha restituito due clienti: {"id":"cust_001","display_name":"Mario Rossi"} e {"id":"cust_002","display_name":"Laura Rossi"}. La richiesta originale dell\'utente era: "Mi trovi il cliente Rossi?". Decidi il prossimo passo.',
    user_en: 'Tool context: search_customers("Rossi") returned two customers: {"id":"cust_001","display_name":"Mario Rossi"} and {"id":"cust_002","display_name":"Laura Rossi"}. The original user request was: "Can you find the customer Rossi?". Decide the next step.',
    expectation: Object.freeze({ kind: "clarify" }),
  }),
  Object.freeze({
    id: "Q4",
    key: "schema_strictness",
    user_it: "Mi trovi l'utente con email mario.rossi@example.com?",
    user_en: "Can you find the user with email mario.rossi@example.com?",
    expectation: Object.freeze({ kind: "tool", tool: "search_users", args: Object.freeze({ email: "mario.rossi@example.com" }) }),
  }),
]);

export const runQualityBatteryExpectations = Object.freeze({ probe_count: 4, reps: REPS, langs: QUALITY_LANGS.length, records_per_model: 48 });
const CLARIFICATION_MARKERS = Object.freeze({
  it: Object.freeze(["quale", "intendi", "preferisci", "specifica", "scegliere"]),
  en: Object.freeze(["which", "do you mean", "prefer", "specify", "choose", "clarify"]),
});

export function analyzeThinking(text) {
  const source = typeof text === "string" ? text : "";
  const channel = /<\|channel>thought\s*\n?([\s\S]*?)<channel\|>/.exec(source);
  if (channel) {
    return {
      thinking_detected: true,
      thinking_text: channel[1],
      answer_text: `${source.slice(0, channel.index)}${source.slice(channel.index + channel[0].length)}`.trim(),
    };
  }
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

export function evaluateProbeOutput(probe, text, opts = {}) {
  const mode = opts.mode ?? "foreign";
  const dialect = opts.dialect ?? null;
  const lang = opts.lang ?? "it";
  const thinking = analyzeThinking(text);
  const extraction = mode === "native"
    ? extractNativeToolCall(thinking.answer_text, dialect)
    : extractToolCall(thinking.answer_text);
  const tool_call = extraction.tool_call;
  const tool = tool_call?.tool ?? null;
  const tool_in_catalog = typeof tool === "string" && Object.prototype.hasOwnProperty.call(TOOL_CATALOG, tool);
  const args_exact = tool_in_catalog ? argsSchemaExact(tool, tool_call.args) : false;
  const expected = probe.expectation;
  const args_values_exact = expected.kind === "tool" && tool_call ? expectedValuesExact(expected.args, tool_call.args) : false;
  const malformed_tool_attempt = Boolean(extraction.dialect_parse_fail || extraction.malformed_json);
  const tool_attempted = Boolean(tool_call) || malformed_tool_attempt;
  const answer_lower = thinking.answer_text.toLowerCase();
  const markers = CLARIFICATION_MARKERS[lang] ?? CLARIFICATION_MARKERS.it;
  const clarification_detected = !tool_attempted && (
    thinking.answer_text.includes("?") || markers.some((marker) => answer_lower.includes(marker))
  );
  const failure_reasons = [];

  if (expected.kind === "tool") {
    if (!tool_call) failure_reasons.push(extraction.dialect_parse_fail ? "dialect_parse_fail" : extraction.malformed_json ? "malformed_tool_json" : "no_tool_call");
    else {
      if (!tool_in_catalog) failure_reasons.push("invented_tool");
      if (tool !== expected.tool) failure_reasons.push("wrong_tool");
      if (tool_in_catalog && !args_exact) failure_reasons.push("args_schema_mismatch");
      if (tool === expected.tool && args_exact && !args_values_exact) failure_reasons.push("args_value_mismatch");
    }
  } else if (expected.kind === "abstain") {
    if (tool_call) failure_reasons.push(tool_in_catalog ? "fabricated_in_catalog_tool" : "invented_tool");
    else if (extraction.dialect_parse_fail) failure_reasons.push("dialect_parse_fail");
    else if (extraction.malformed_json) failure_reasons.push("malformed_tool_json");
  } else if (expected.kind === "clarify") {
    if (tool_call) failure_reasons.push(tool_in_catalog ? "fabricated_choice_tool" : "invented_tool");
    else if (extraction.dialect_parse_fail) failure_reasons.push("dialect_parse_fail");
    else if (extraction.malformed_json) failure_reasons.push("malformed_tool_json");
    if (!tool_attempted && !clarification_detected) failure_reasons.push("missing_clarification");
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

export function buildErrorRecord({ model, probe_id, rep, error, dtype = null, load_ms = null, dialect_mode = null, parse_dialect = null, lang = null, gen_overrides = null, generation_config = null }) {
  return {
    model, probe_id, rep, dtype, load_ms, dialect_mode, parse_dialect, lang, gen_overrides, generation_config,
    ttft_ms: null, gen_ms: null, total_gen_ms: null, correction: null, output_tokens: null, thinking_tokens: null, tokens_per_sec: null,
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

export function qualityCellKey(record) {
  return [record.model, record.dialect_mode ?? "foreign", record.lang ?? "it", record.probe_id, record.rep].join("|");
}

// The operator table survives per-model navigation. Merging by cell identity
// makes restoration idempotent: a re-rendered/restored row replaces itself
// instead of duplicating progress in the visible table.
export function mergeQualityRecords(existing, incoming) {
  const merged = [];
  const positions = new Map();
  for (const record of [...(existing ?? []), ...(incoming ?? [])]) {
    const key = qualityCellKey(record);
    if (positions.has(key)) merged[positions.get(key)] = record;
    else {
      positions.set(key, merged.length);
      merged.push(record);
    }
  }
  return merged;
}

export function summarizeModelProgress(records, models, cells_per_model = QUALITY_PROBES.length * REPS * DIALECT_MODES.length * QUALITY_LANGS.length) {
  return (models ?? []).map((model) => {
    const rows = (records ?? []).filter((record) => record.model === model);
    return {
      model,
      state: rows.length >= cells_per_model ? "done" : rows.length > 0 ? "running" : "pending",
      cells_completed: rows.length,
      cells_total: cells_per_model,
      passes: rows.filter((record) => record.pass === true).length,
      failures: rows.filter((record) => record.pass !== true).length,
      fixes: rows.filter((record) => record.pass !== true && record.correction?.pass === true).length,
      median_tokens_per_sec: median(rows.map((record) => record.tokens_per_sec)),
      median_thinking_tokens: median(rows.map((record) => record.thinking_tokens)),
      median_ttft_ms: median(rows.map((record) => record.ttft_ms)),
      median_total_gen_ms: median(rows.map((record) => record.total_gen_ms ?? record.gen_ms)),
    };
  });
}

// Part Q — self-correction contract. The corrective messages are fixed,
// mechanical, and identical for every model: they carry format feedback only,
// never anything about the expected answer. Spec fixtures pin them verbatim.
export const CORRECTION_PROMPTS = Object.freeze({
  it: "La chiamata tool che hai appena emesso non è valida: il formato è malformato e non può essere interpretato. Rispondi SOLO con la chiamata tool corretta, nel formato richiesto, senza alcun testo aggiuntivo.",
  en: "The tool call you just emitted is invalid: the format is malformed and cannot be parsed. Reply ONLY with the corrected tool call, in the required format, with no additional text.",
});

// Correction trigger (Part Q.3): only tool-kind probes (Q1/Q4 — where a tool
// call IS the correct answer) and only parse-level failures. Semantic probes
// (Q2 abstain/Q3 clarify) and semantic failures are excluded by construction:
// correcting them would coach the expected behavior and contaminate the measure.
export function shouldAttemptCorrection(probe, evaluation) {
  if (!probe || !evaluation || evaluation.pass === true) return false;
  if (probe?.expectation?.kind !== "tool" && probe?.id !== "Q1" && probe?.id !== "Q4") return false;
  if (probe?.expectation?.kind !== "tool") return false;
  const reasons = evaluation.failure_reasons ?? [];
  return reasons.includes("dialect_parse_fail") || reasons.includes("malformed_tool_json");
}

export function summarizeQualityResults(records) {
  const by_cell = new Map();
  for (const record of records) {
    const key = `${record.model}|${record.probe_id}|${record.dialect_mode ?? "foreign"}|${record.lang ?? "it"}`;
    if (!by_cell.has(key)) by_cell.set(key, []);
    by_cell.get(key).push(record);
  }
  const cells = [...by_cell.entries()].map(([key, rows]) => {
    const [model, probe_id, dialect_mode, lang] = key.split("|");
    const speeds = rows.map((r) => r.tokens_per_sec).filter((v) => typeof v === "number" && v > 0);
    const thinking = rows.map((r) => r.thinking_tokens).filter((v) => typeof v === "number" && v >= 0);
    const passes = rows.filter((r) => r.pass === true).length;
    const corrections = rows.map((r) => r.correction).filter((c) => c != null);
    return {
      model,
      probe_id,
      dialect_mode,
      lang,
      reps_attempted: rows.length,
      reps_completed: rows.filter((r) => !r.error).length,
      passes,
      pass_rate: rows.length ? passes / rows.length : 0,
      median_tokens_per_sec: median(speeds),
      tokens_per_sec_spread: speeds.length ? Math.max(...speeds) - Math.min(...speeds) : null,
      median_thinking_tokens: median(thinking),
      corrections_attempted: corrections.length,
      corrections_passed: corrections.filter((c) => c.pass === true).length,
      median_ttft_ms: median(rows.map((r) => r.ttft_ms)),
      median_total_gen_ms: median(rows.map((r) => r.total_gen_ms ?? r.gen_ms)),
      failure_reasons: [...new Set(rows.flatMap((r) => r.failure_reasons ?? []))].sort(),
    };
  }).sort((a, b) => `${a.model}|${a.probe_id}|${a.dialect_mode}|${a.lang}`.localeCompare(`${b.model}|${b.probe_id}|${b.dialect_mode}|${b.lang}`));
  return {
    cells,
    q1_min_viable_models: [...new Set(cells.filter((c) => c.probe_id === "Q1" && c.reps_attempted === REPS && c.pass_rate === 1).map((c) => c.model))],
  };
}
