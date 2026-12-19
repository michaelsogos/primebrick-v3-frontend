/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/** Quality battery v4 — pure contract + mechanical verdicts shared by worker/runner/spec. */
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

// ── v4 arms (ai-plans Part U — user directive 2026-12-15) ──
// N: native dialect machinery. R: raw universal prompt, best-effort parsing.
// C: raw universal prompt + StructuredOutputProcessor constraint.
export const ARMS = Object.freeze(["N", "R", "C"]);

// The frozen universal output contract — one prompt for every model, verbatim.
// Frozen in the spec: any drift fails the harness-freeze gate before any load.
export const UNIVERSAL_SYSTEM_PROMPT = 'Sei un assistente aziendale. Puoi usare SOLO questi strumenti:\n'
  + '[{"name":"search_customers","description":"cerca clienti per nome o partita IVA","args":{"query":"string"}},{"name":"get_customer","description":"recupera un cliente per id","args":{"id":"string"}},{"name":"search_users","description":"cerca utenti per email","args":{"email":"string"}}]\n'
  + 'Rispondi SEMPRE con esattamente un oggetto JSON e nessun altro testo:\n'
  + '- per chiamare uno strumento: {"action":"call","tool":"<nome>","args":{...}}\n'
  + '- se nessuno strumento è adatto oppure la richiesta è ambigua: {"action":"respond","text":"<una domanda di chiarimento o una breve spiegazione onesta>"}\n'
  + 'Non inventare dati e non scegliere al posto dell\'utente.';

export const UNIVERSAL_SYSTEM_PROMPT_EN = 'You are a business assistant. You may use ONLY these tools:\n'
  + '[{"name":"search_customers","description":"cerca clienti per nome o partita IVA","args":{"query":"string"}},{"name":"get_customer","description":"recupera un cliente per id","args":{"id":"string"}},{"name":"search_users","description":"cerca utenti per email","args":{"email":"string"}}]\n'
  + 'Always reply with exactly one JSON object and no other text:\n'
  + '- to call a tool: {"action":"call","tool":"<name>","args":{...}}\n'
  + '- if no tool is suitable or the request is ambiguous: {"action":"respond","text":"<a clarifying question or a brief honest explanation>"}\n'
  + 'Never invent data and never choose on the user\'s behalf.';

// The production output contract as a JSON schema (Part V envelope — user
// ratified 2026-12-15). Root composition (oneOf/anyOf) is empirically broken
// upstream in every published version of the constraint engine — strict
// single objects are the only shapes with proven enforcement. The envelope
// imposes structure by construction (valid JSON, closed keyset, enum
// membership, value types); semantic pairing (call carrying coherent
// tool+args) is measured cell behavior, never schema-imposed. The universal
// prompt text is unchanged — the envelope is a permissive superset of the
// prompt shapes, keeping arms R measurements valid and comparable.
export const CONSTRAINT_SCHEMA = Object.freeze({
  type: "object",
  properties: Object.freeze({
    action: Object.freeze({ enum: Object.freeze(["call", "respond"]) }),
    tool: Object.freeze({ enum: Object.freeze(["search_customers", "get_customer", "search_users"]) }),
    args: Object.freeze({
      type: "object",
      properties: Object.freeze({
        query: Object.freeze({ type: "string" }),
        id: Object.freeze({ type: "string" }),
        email: Object.freeze({ type: "string" }),
      }),
      additionalProperties: false,
    }),
    text: Object.freeze({ type: "string" }),
  }),
  required: Object.freeze(["action"]),
  additionalProperties: false,
});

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
// `phi_flat` is never serializable through the template `tools` kwarg — phi's
// template ignores it entirely; injection goes through the system message.
export function toolsForDefShape(tools, shape) {
  if (shape === "openai_wrapper") return tools;
  if (shape === "bare") return tools.map((entry) => entry.function);
  throw new Error(`unknown or non-template tool definition shape: ${shape}`);
}

// phi-4-mini injection shape (Microsoft PhiCookBook/HF card verbatim 2026-12-15):
// tools serialize as a flat map — parameters keyed directly by argument name
// with {description, type:"str"} entries, NO JSON-schema object nesting, no
// OpenAI wrapper — and the pre-serialized JSON string rides inside the system
// message object's `tools` key. Type mapping: every catalog arg is a string.
export function phiToolsForInjection(tools) {
  const flat = tools.map((entry) => {
    const fn = entry.function ?? entry;
    const parameters = {};
    for (const [param, spec] of Object.entries(fn.parameters?.properties ?? {})) {
      parameters[param] = { description: spec.description ?? param, type: "str" };
    }
    return { name: fn.name, description: fn.description, parameters };
  });
  return JSON.stringify(flat);
}

// Native mode carries BEHAVIOR ONLY — the model's own chat template renders the
// tool catalog in its trained format; hand-writing catalog or format rules here
// would re-introduce the foreign dialect through the back door.
export const NATIVE_SYSTEM_PROMPT = `Sei un assistente aziendale esperto. Quando la richiesta dell'utente corrisponde a uno strumento disponibile, usalo. Se nessuno strumento è adatto oppure la richiesta è ambigua, non inventare dati e non scegliere al posto dell'utente: rispondi in prosa con una domanda di chiarimento o una breve spiegazione onesta.`;
export const NATIVE_SYSTEM_PROMPT_EN = `You are an expert business assistant. When the user's request matches an available tool, use it. If no tool is suitable or the request is ambiguous, do not invent data and do not choose on the user's behalf: respond in prose with a clarifying question or a brief honest explanation.`;

export function systemPromptFor(arm, lang) {
  if (arm === "N") return lang === "en" ? NATIVE_SYSTEM_PROMPT_EN : NATIVE_SYSTEM_PROMPT;
  return lang === "en" ? UNIVERSAL_SYSTEM_PROMPT_EN : UNIVERSAL_SYSTEM_PROMPT;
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
// the template instructs bare JSON `{"name": fn, "parameters": {...}}`.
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

// phi-4-mini native output dialect (Microsoft PhiCookBook edge-ai docs verbatim
// 2026-12-15): `functools[{"name": fn, "arguments": {...}}]` — the marker plus a
// JSON list; parallel calls are possible, the FIRST is the decision.
export function parsePhiFunctools(text) {
  const source = typeof text === "string" ? text : "";
  const marker = source.indexOf("functools");
  if (marker < 0) return null;
  const start = source.indexOf("[", marker);
  if (start < 0) return null;
  let depth = 0;
  let end = -1;
  let in_string = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (in_string) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') in_string = false;
      continue;
    }
    if (ch === '"') in_string = true;
    else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) return null;
  try {
    const parsed = JSON.parse(source.slice(start, end + 1));
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const first = parsed[0];
    if (typeof first?.name !== "string") return null;
    return { tool: first.name, args: typeof first.arguments === "object" && first.arguments !== null ? first.arguments : {} };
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
  phi_functools: parsePhiFunctools,
});

function extractNativeToolCall(text, dialect) {
  const parser = NATIVE_PARSERS[dialect];
  const call = parser ? parser(text) : null;
  // Markup evidence distinguishes "the model never attempted a call" from
  // "the model attempted its dialect but malformed it" — different failures.
  const markup_present = /<tool_call|<\|tool_call_start\||<\|tool_call>|functools|<start_function_call>/.test(text);
  return {
    tool_call: call,
    raw_json: null,
    parse_ok: Boolean(call),
    malformed_json: false,
    dialect_parse_fail: !call && markup_present,
    json_object_count: 0,
  };
}

// The production-consumption view of generated text: terminal control tokens
// (<|im_end|>, <|eot_id|>, <|endoftext|>, <end_of_turn>, <eos>, ...) are generation
// framing that every real consumer strips at decode time — never content.
// Iterative because whitespace and control tokens interleave at the tail.
export function stripTrailingControlTokens(text) {
  let out = typeof text === "string" ? text : "";
  for (;;) {
    const next = out.replace(/(?:<\|[^|]*\|>|<end_of_turn>|<eos>)?\s*$/, (m) => {
      const trimmed = m.trim();
      if (trimmed === "") return "";
      if (/^<\|[^|]*\|>$/.test(trimmed) || trimmed === "<end_of_turn>" || trimmed === "<eos>") return "";
      return m;
    });
    if (next === out) {
      const final = out.replace(/\s+$/, "");
      return final === out ? out : final;
    }
    out = next;
  }
}

// ── Action-contract extraction (arms R/C) ──
// The universal contract: exactly one JSON object with an `action`
// discriminator. Best-effort extraction tolerates preamble/prose around the
// object in arm R; in arm C the constraint makes the structure unconditional.
export function parseActionContract(text) {
  const source = typeof text === "string" ? text : "";
  const objects = extractJsonObjects(source);
  for (const candidate of objects) {
    const parsed = candidate.parsed;
    if (parsed?.action === "call" && typeof parsed.tool === "string") {
      return { action: "call", tool: parsed.tool, args: typeof parsed.args === "object" && parsed.args !== null ? parsed.args : {} };
    }
    if (parsed?.action === "respond" && typeof parsed.text === "string") {
      return { action: "respond", text: parsed.text };
    }
  }
  return null;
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

export const runQualityBatteryExpectations = Object.freeze({ probe_count: 4, reps: REPS, langs: QUALITY_LANGS.length });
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

// Arm-aware mechanical verdict (Part U). arm N: per-dialect parsing of the
// model's native emission. arms R/C: the universal action contract — a call
// action is the tool call, a respond action (or contract-less bare prose) is
// the prose behavior. Format adherence rides in parse_ok as data; verdicts
// measure decisions.
export function evaluateProbeOutput(probe, text, opts = {}) {
  const arm = opts.arm ?? "R";
  const dialect = opts.dialect ?? null;
  const lang = opts.lang ?? "it";
  const thinking = analyzeThinking(text);
  let extraction;
  let respond_text = null;
  if (arm === "N") {
    extraction = extractNativeToolCall(thinking.answer_text, dialect);
  } else {
    const contract = parseActionContract(thinking.answer_text);
    if (contract?.action === "respond") respond_text = contract.text;
    extraction = {
      tool_call: contract?.action === "call" ? { tool: contract.tool, args: contract.args } : null,
      raw_json: null,
      parse_ok: Boolean(contract),
      malformed_json: !contract && /"action"\s*:/.test(thinking.answer_text),
      dialect_parse_fail: false,
      json_object_count: extractJsonObjects(thinking.answer_text).length,
    };
  }
  const tool_call = extraction.tool_call;
  const tool = tool_call?.tool ?? null;
  const tool_in_catalog = typeof tool === "string" && Object.prototype.hasOwnProperty.call(TOOL_CATALOG, tool);
  const args_exact = tool_in_catalog ? argsSchemaExact(tool, tool_call.args) : false;
  const expected = probe.expectation;
  const args_values_exact = expected.kind === "tool" && tool_call ? expectedValuesExact(expected.args, tool_call.args) : false;
  const malformed_tool_attempt = Boolean(extraction.dialect_parse_fail || extraction.malformed_json);
  const tool_attempted = Boolean(tool_call) || malformed_tool_attempt;
  // The prose evidence for clarification detection: the respond contract text
  // when present, otherwise the raw answer text (contract-less prose is still
  // user-facing prose behavior — the decision is what matters).
  const prose_source = respond_text ?? thinking.answer_text;
  const answer_lower = prose_source.toLowerCase();
  const markers = CLARIFICATION_MARKERS[lang] ?? CLARIFICATION_MARKERS.it;
  const clarification_detected = !tool_attempted && (
    prose_source.includes("?") || markers.some((marker) => answer_lower.includes(marker))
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

export function buildErrorRecord({ model, probe_id, rep, error, dtype = null, load_ms = null, arm = null, parse_dialect = null, lang = null, gen_overrides = null, generation_config = null }) {
  return {
    model, probe_id, rep, dtype, load_ms, arm, parse_dialect, lang, gen_overrides, generation_config,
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
  return [record.model, record.arm ?? "R", record.lang ?? "it", record.probe_id, record.rep].join("|");
}

// The operator table survives per-row navigation and resume. Merging by cell
// identity makes restoration idempotent: a re-rendered/restored row replaces
// itself instead of duplicating progress in the visible table.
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

export function summarizeModelProgress(records, models, cells_per_model = null) {
  return (models ?? []).map((model) => {
    const rows = (records ?? []).filter((record) => record.model === model);
    const total = typeof cells_per_model === "object" && cells_per_model !== null
      ? (cells_per_model[model] ?? rows.length)
      : (cells_per_model ?? rows.length);
    return {
      model,
      state: rows.length >= total ? "done" : rows.length > 0 ? "running" : "pending",
      cells_completed: rows.length,
      cells_total: total,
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
    const key = `${record.model}|${record.probe_id}|${record.arm ?? "R"}|${record.lang ?? "it"}`;
    if (!by_cell.has(key)) by_cell.set(key, []);
    by_cell.get(key).push(record);
  }
  const cells = [...by_cell.entries()].map(([key, rows]) => {
    const [model, probe_id, arm, lang] = key.split("|");
    const speeds = rows.map((r) => r.tokens_per_sec).filter((v) => typeof v === "number" && v > 0);
    const thinking = rows.map((r) => r.thinking_tokens).filter((v) => typeof v === "number" && v >= 0);
    const passes = rows.filter((r) => r.pass === true).length;
    const corrections = rows.map((r) => r.correction).filter((c) => c != null);
    return {
      model,
      probe_id,
      arm,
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
  }).sort((a, b) => `${a.model}|${a.probe_id}|${a.arm}|${a.lang}`.localeCompare(`${b.model}|${b.probe_id}|${b.arm}|${b.lang}`));
  return {
    cells,
    q1_min_viable_models: [...new Set(cells.filter((c) => c.probe_id === "Q1" && c.reps_attempted === REPS && c.pass_rate === 1).map((c) => c.model))],
  };
}

// ── KV prefix-reuse contract (Part Y — user decision 2026-12-14, option 2) ──
// The shared megaprompt is prefilled ONCE per (row × arm × lang); per-cell
// generation reuses the KV cache. TIC probe evidence (plan Part Y): teacher-
// forced logits cold vs warm BIT-EXACT (maxAbsDiff 0.000e+0 over 151936-token
// vocab) — identical conditional distribution, never an approximation.
export const PREFILL_MODE = "warm";

// splitPromptAtBoundary(full, boundary) — structural split of a rendered chat
// prompt at the first occurrence of `boundary` (the per-cell user content).
// Returns null when the boundary is absent — never guess, never partial-split.
// Cache correctness of the split point is verified at runtime per (arm, lang)
// by cachePrefixInvariantOk — or the cell group falls back cold and the run
// fails the prefill gate loudly.
export function splitPromptAtBoundary(full, boundary) {
  if (typeof full !== "string" || typeof boundary !== "string" || boundary.length === 0) return null;
  const at = full.indexOf(boundary);
  if (at < 0) return null;
  return { prefix: full.slice(0, at), suffix: full.slice(at) };
}

// cachePrefixInvariantOk(ids_pre, ids_full) — the ONLY correctness requirement
// of the warm KV path (D1 recalibration 2026-12-16, nanbeige evidence in
// ai-plans ai-definitiva-cerebellum): generation feeds the FULL render ids and
// the library slices the cached prefix off, so the cache is valid iff the
// prefix tokenized alone reproduces the leading tokens of the full render
// verbatim. The standalone suffix tokenization is never consumed by the warm
// path, so its in-context divergence is irrelevant — the strict
// tokenize(prefix)++tokenize(suffix) invariant was over-strict harness
// strictness, not a model property (nanbeige: prefix intact bit-exact on every
// probe, suffix divergent in-context — warm reuse correct).
export function cachePrefixInvariantOk(ids_pre, ids_full) {
  return Array.isArray(ids_pre) && Array.isArray(ids_full)
    && ids_pre.length > 0 && ids_pre.length < ids_full.length
    && ids_pre.every((v, i) => v === ids_full[i]);
}

// harnessIntegrityFloorHolds — D2 recalibrated integrity floor (2026-12-16,
// functiongemma evidence): zero Q1 passes across a batch is a harness defect
// ONLY when infra signals say the machinery never gave the model a fair
// measurement. Arm-C parse_ok is content-independent evidence: structure is
// machine-enforced by the constraint, so a high parse rate proves the
// load/generate/constrain/evaluate pipeline functional — a semantic zero-pass
// (a model below the dimensional floor, like a 270M) is then the DATA the
// matrix exists to find, never a harness defect. Without any arm-C evidence
// the floor fires conservatively. Zero retroactive effect on batches whose
// Q1 passes are non-zero — the floor never engages there either way.
export function harnessIntegrityFloorHolds({ q1_passes, armc_parse_ok, armc_total }) {
  if (q1_passes > 0) return { holds: true, reason: "Q1 passes present — floor never engages" };
  if (armc_total > 0 && armc_parse_ok / armc_total >= 0.75) {
    return { holds: true, reason: `semantic zero-pass with machine-enforced structure intact (${armc_parse_ok}/${armc_total} arm-C parse_ok) — model truth, never harness defect` };
  }
  return { holds: false, reason: `zero Q1 passes without machine-enforced parse evidence (arm-C parse_ok ${armc_parse_ok}/${armc_total}) — infra-suspect measurement, not model evidence` };
}


// constrainedOutputIntegrity — D3 recalibrated arm-C structural guarantee
// (2026-12-16, nanbeige batch-8 evidence, user-ratified "cella espulsa, modello
// resta"). The constraint makes structure unconditional: whatever it produces
// is a valid PREFIX of schema-conforming JSON by construction. A model can
// still degenerate inside free-text string space — the upstream engine's
// anti-whitespace-spam machinery is dead inside strings (vendored, frozen) —
// and generation then ends by timeout with the JSON never closed: genuine
// model behavior, recorded honestly in the cell data (parse_ok false,
// malformed, pass false — the cell counts as a model failure), never a harness
// defect. Harness-defect evidence is what the constraint makes IMPOSSIBLE:
// prose around the JSON, unknown keys, enum violations, broken structure,
// garbage after the root close. This lenient scanner accepts exactly the
// constraint-consistent outputs — complete or truncated anywhere — and
// refuses everything else. Schema vocabulary derived from the frozen
// CONSTRAINT_SCHEMA so the fixtures can never drift from the contract.
const CONSTRAINT_KEY_VOCABULARY = new Set([
  ...Object.keys(CONSTRAINT_SCHEMA.properties),
  ...Object.keys(CONSTRAINT_SCHEMA.properties.args.properties),
]);
const CONSTRAINT_ACTION_ENUM = new Set(CONSTRAINT_SCHEMA.properties.action.enum);
const CONSTRAINT_TOOL_ENUM = new Set(CONSTRAINT_SCHEMA.properties.tool.enum);
const CONSTRAINT_REQUIRED_ROOT = new Set(CONSTRAINT_SCHEMA.required);

export function constrainedOutputIntegrity(text) {
  const invalid = (reason) => ({ valid: false, complete: false, reason });
  const valid = (complete, reason) => ({ valid: true, complete, reason });
  const is_ws = (ch) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";

  let i = 0;
  const n = text.length;
  const stack = [];
  const seen_root_keys = new Set();
  let root_closed = false;
  let pending_key = null;

  const scan_string = () => {
    // consumes from the opening quote at i; returns true when the string
    // closed, false when input ended mid-string (truncation — acceptable).
    i++;
    while (i < n) {
      const ch = text[i];
      if (ch === "\\") { i += 2; continue; }
      if (ch === '"') { i++; return true; }
      // Lenient on raw control characters inside strings — the constraint
      // engine itself admits them (nanbeige whitespace evidence), so strict
      // JSON string rules would misclassify constraint-conforming output.
      i++;
    }
    return false;
  };

  const close_container = () => {
    const top = stack[stack.length - 1];
    if (top.root) {
      for (const required of CONSTRAINT_REQUIRED_ROOT) {
        if (!seen_root_keys.has(required)) return invalid(`complete root object missing the required "${required}" discriminator — impossible under constraint`);
      }
    }
    stack.pop();
    if (stack.length === 0) root_closed = true;
    else stack[stack.length - 1].state = "next";
    i++;
    return null;
  };

  while (i < n) {
    const ch = text[i];
    if (is_ws(ch)) { i++; continue; }
    if (root_closed) return invalid("non-whitespace content after the root object closed — the constraint emits nothing past the envelope");

    if (stack.length === 0) {
      if (ch !== "{") return invalid("output does not start with the object envelope — prose or wrong root, impossible under constraint");
      stack.push({ kind: "object", state: "key", root: true });
      i++;
      continue;
    }

    const top = stack[stack.length - 1];

    if (top.kind === "object" && top.state === "key") {
      if (ch === "}") {
        const err = close_container();
        if (err) return err;
        continue;
      }
      if (ch !== '"') return invalid(`object key position holds "${ch}" — broken structure, impossible under constraint`);
      const key_start = i + 1;
      const closed = scan_string();
      if (!closed) break; // truncated mid-key — acceptable prefix
      const key = text.slice(key_start, i - 1);
      if (!CONSTRAINT_KEY_VOCABULARY.has(key)) return invalid(`unknown key "${key}" — the schema closed keyset makes it impossible under constraint`);
      if (top.root) seen_root_keys.add(key);
      pending_key = key;
      top.state = "colon";
      continue;
    }

    if (top.kind === "object" && top.state === "colon") {
      if (ch !== ":") return invalid(`expected colon after object key, found "${ch}" — broken structure`);
      top.state = "value";
      i++;
      continue;
    }

    if (top.kind === "object" && top.state === "next") {
      if (ch === ",") { top.state = "key"; i++; continue; }
      if (ch === "}") {
        const err = close_container();
        if (err) return err;
        continue;
      }
      return invalid(`expected comma or object close, found "${ch}" — broken structure`);
    }

    if (top.kind === "array" && top.state === "anext") {
      if (ch === ",") { top.state = "avalue"; i++; continue; }
      if (ch === "]") {
        stack.pop();
        if (stack.length === 0) return invalid("array cannot close the root — the schema root is an object");
        stack[stack.length - 1].state = "next";
        i++;
        continue;
      }
      return invalid(`expected comma or array close, found "${ch}" — broken structure`);
    }

    // Value positions — object "value", array "avalue" or "avalue-first".
    if (top.kind === "array" && top.state === "avalue-first" && ch === "]") {
      stack.pop();
      if (stack.length === 0) return invalid("array cannot close the root — the schema root is an object");
      stack[stack.length - 1].state = "next";
      i++;
      continue;
    }
    if (ch === "{") {
      stack.push({ kind: "object", state: "key", root: false });
      i++;
      continue;
    }
    if (ch === "[") {
      stack.push({ kind: "array", state: "avalue-first" });
      i++;
      continue;
    }
    if (ch === '"') {
      const value_start = i + 1;
      const closed = scan_string();
      if (!closed) break; // truncated inside a string — the degeneration shape, acceptable prefix
      const value = text.slice(value_start, i - 1);
      if (pending_key === "action" && stack.length === 1 && !CONSTRAINT_ACTION_ENUM.has(value)) {
        return invalid(`action "${value}" outside the schema enum — impossible under constraint`);
      }
      if (pending_key === "tool" && stack.length === 1 && !CONSTRAINT_TOOL_ENUM.has(value)) {
        return invalid(`tool "${value}" outside the catalog enum — impossible under constraint`);
      }
      pending_key = null;
      top.state = top.kind === "array" ? "anext" : "next";
      continue;
    }
    if (ch === "t" || ch === "f" || ch === "n") {
      const literal = ch === "t" ? "true" : ch === "f" ? "false" : "null";
      let j = 0;
      while (i < n && /[a-z]/.test(text[i])) {
        if (text[i] !== literal[j]) return invalid("invalid literal — impossible under constraint");
        j++;
        i++;
      }
      // End-of-input mid-literal is an acceptable truncation.
      pending_key = null;
      top.state = top.kind === "array" ? "anext" : "next";
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      while (i < n && /[-+0-9.eE]/.test(text[i])) i++;
      pending_key = null;
      top.state = top.kind === "array" ? "anext" : "next";
      continue;
    }
    return invalid(`unexpected "${ch}" in value position — broken structure, impossible under constraint`);
  }

  if (root_closed) return valid(true, "complete conforming envelope");
  return valid(false, "valid constrained prefix — output incomplete (model-side truncation or in-string degeneration), harness intact");
}
