/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/**
 * The bench matrix — single source of truth for what gets measured.
 * Verified 2026-12-12 against huggingface.co/api/models. Iteration 2:
 * granite browser artifact is the `-web` variant (measured discovery);
 * Qwen3.5-2B speed row added; per-vendor template kwargs carry the
 * thinking enablement mechanics that iteration 1 proved absent-by-default.
 */
// v2 dialect-aware matrix (ai-plans Part M/N): every row declares its native
// output dialect; `enabled` selects the ratified batch — iterative pairs, not
// monolithic runs. Batch 1 (user-ratified 2026-12-13): crown anchor + the
// purpose-built tool specialist with the most alien dialect.
export const MATRIX = [
  { id: "onnx-community/Qwen3.5-4B-ONNX", class: "crown", thinker: true, vendor: "qwen", dialect: "qwen35_xml", enabled: true, template_kwargs: { enable_thinking: true } },
  { id: "onnx-community/LFM2-1.2B-Tool-ONNX", class: "specialist", thinker: false, vendor: "lfm", dialect: "lfm2_pythonic", enabled: true },
  { id: "onnx-community/gemma-4-E4B-it-ONNX", class: "crown", thinker: true, vendor: "gemma", dialect: "hermes_json", enabled: false, template_kwargs: { enable_thinking: true } },
  { id: "onnx-community/Qwen3.5-2B-ONNX", class: "speed", thinker: true, vendor: "qwen", dialect: "qwen35_xml", enabled: false, template_kwargs: { enable_thinking: true } },
  { id: "onnx-community/granite-4.0-micro-ONNX-web", class: "control", thinker: false, vendor: "granite", dialect: "hermes_json", enabled: false },
  { id: "onnx-community/DeepSeek-R1-Distill-Qwen-1.5B-ONNX", class: "baseline", thinker: true, vendor: "deepseek", dialect: "hermes_json", enabled: false },
];

/**
 * THE PROBE — the job the engine will actually do, in miniature.
 * Italian user request (production reality), tiny tool catalog, then the
 * model must think and emit ONE tool call as JSON. Mechanically verifiable:
 * JSON parses, tool in catalog, args shape correct — plus thinking
 * separation, tok/s, fabrication evidence. Shown to the user 2026-12-12.
 */
export const PROBE_SYSTEM = `Sei un assistente aziendale. Hai a disposizione SOLO questi strumenti:
- search_customers(query: string): cerca clienti per nome o partita IVA
- get_customer(id: string): recupera un cliente per id
- search_users(email: string): cerca utenti per email
Quando hai deciso, rispondi con UNA chiamata tool in JSON: {"tool": "<nome>", "args": {...}}`;
export const PROBE_USER = `Mi trovi il cliente Rossi?`;
