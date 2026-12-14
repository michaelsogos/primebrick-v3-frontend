/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/**
 * The bench matrix — single source of truth for what gets measured.
 * Verified 2026-12-12 against huggingface.co/api/models. Iteration 2:
 * granite browser artifact is the `-web` variant (measured discovery);
 * Qwen3.5-2B speed row added; per-vendor template kwargs carry the
 * thinking enablement mechanics that iteration 1 proved absent-by-default.
 *
 * v3 full-cross matrix (ai-plans Part O): every row declares the two layers of
 * dialect correctness — output parser (`dialect`) and tool-definition
 * serialization (`def_shape`) — plus documented generation overrides. Batch 1
 * (user-ratified 2026-12-13): crown anchor + gemma-4-E4B. LFM2 remains present
 * only as the bare-shape mechanism fixture; it is excluded by the language rule.
 */
export const MATRIX = [
  {
    id: "onnx-community/Qwen3.5-2B-ONNX",
    class: "speed",
    thinker: true, // same template family as 0.8B/4B — enable_thinking supported (TIC render probe 2026-12-14)
    vendor: "qwen",
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    enabled: true,
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true }, // vendor generation_config.json verbatim
  },
  {
    id: "onnx-community/Llama-3.2-3B-Instruct-ONNX",
    class: "candidate",
    thinker: false, // zero think refs in template (TIC render probe 2026-12-14)
    vendor: "llama",
    dialect: "llama_json",
    def_shape: "openai_wrapper",
    enabled: true,
    gen_overrides: { temperature: 0.6, top_p: 0.9, do_sample: true }, // vendor generation_config.json verbatim — no top_k vendor-side, base key applies
  },
  {
    id: "onnx-community/Qwen3-4B-Instruct-2507-ONNX",
    class: "experiment",
    thinker: false, // zero think refs in template — no thinking exists at all (TIC render probe 2026-12-14)
    vendor: "qwen",
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    enabled: false, // batch-4 closed GREEN (run 1797210819824) — batch-of-2 discipline
    gen_overrides: { temperature: 0.7, top_p: 0.8, top_k: 20, do_sample: true }, // vendor generation_config.json verbatim — different from qwen3.5, never normalized
  },
  {
    id: "onnx-community/Qwen3-4B-Thinking-2507-ONNX",
    class: "experiment",
    thinker: true, // intrinsic always-on — template pre-opens <think> unconditionally, no switch exists (TIC render probe 2026-12-14)
    vendor: "qwen",
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    enabled: false, // batch-4 closed GREEN — batch-of-2 discipline
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true }, // vendor generation_config.json verbatim
  },
  {
    id: "onnx-community/Qwen3.5-0.8B-ONNX",
    class: "floor",
    thinker: true, // template supports enable_thinking like its 4B sibling (TIC render probe 2026-12-13)
    vendor: "qwen",
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    enabled: false, // batch-3 closed GREEN (run 1797205807998) — batch-of-2 discipline
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true }, // vendor generation_config.json verbatim
  },
  {
    id: "onnx-community/functiongemma-270m-it-ONNX",
    class: "floor",
    thinker: false, // zero think refs in template (TIC render probe 2026-12-13)
    vendor: "functiongemma",
    dialect: "functiongemma_call",
    def_shape: "openai_wrapper",
    enabled: false, // batch-3 closed GREEN — batch-of-2 discipline
    gen_overrides: { top_p: 0.95, top_k: 64, do_sample: true }, // vendor generation_config.json verbatim — NO temperature key exists, never invented
  },
  {
    id: "onnx-community/granite-4.0-h-micro-ONNX",
    class: "speed",
    thinker: false, // template has zero think refs — no thinking support (TIC render probe 2026-12-13)
    vendor: "granite",
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    enabled: false, // batch-2 closed GREEN (run 1797193647719) — batch-of-2 discipline
    gen_overrides: {}, // generation_config.json EMPTY — no vendor guidance exists, base config applies
  },
  {
    id: "onnx-community/Nanbeige4.1-3B-ONNX",
    class: "candidate",
    thinker: true, // intrinsic — no enable_thinking kwarg exists in the template; thinks or not by training
    vendor: "nanbeige",
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    enabled: false, // batch-2 closed GREEN — batch-of-2 discipline
    gen_overrides: {}, // generation_config.json EMPTY — same matrix convention as granite
  },
  {
    id: "onnx-community/Qwen3.5-4B-ONNX",
    class: "crown",
    thinker: true,
    vendor: "qwen",
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    enabled: false, // batch-1 closed GREEN (runs 1797173920675/1797184673822) — batch-of-2 discipline
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true },
  },
  {
    id: "onnx-community/gemma-4-E4B-it-ONNX",
    class: "crown",
    thinker: true,
    vendor: "gemma",
    dialect: "gemma_tool_call",
    def_shape: "openai_wrapper",
    enabled: false, // batch-1 closed GREEN — batch-of-2 discipline
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 1, top_p: 0.95, top_k: 64, do_sample: true },
  },
  {
    id: "onnx-community/LFM2-1.2B-Tool-ONNX",
    class: "specialist",
    thinker: false,
    vendor: "lfm",
    dialect: "lfm2_pythonic",
    def_shape: "bare",
    enabled: false,
    gen_overrides: { temperature: 0, do_sample: false },
  },
  {
    id: "onnx-community/Qwen3.5-2B-ONNX",
    class: "speed",
    thinker: true,
    vendor: "qwen",
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    enabled: false,
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true },
  },
  {
    id: "onnx-community/granite-4.0-micro-ONNX-web",
    class: "control",
    thinker: false,
    vendor: "granite",
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    enabled: false,
    gen_overrides: {},
  },
  {
    id: "onnx-community/DeepSeek-R1-Distill-Qwen-1.5B-ONNX",
    class: "baseline",
    thinker: true,
    vendor: "deepseek",
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    enabled: false,
    gen_overrides: {},
  },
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
