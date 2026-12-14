/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/**
 * The bench matrix v4 — single source of truth for what gets measured.
 * Part U redesign (ai-plans/ai-definitiva-cerebellum.md, user directive
 * 2026-12-15): full factorial — 3 output-contract arms × thinking axis ×
 * IT/EN × 4 probes × 3 reps. Every row declares: bench_id (unique row label,
 * artifact-safe), hf_id (the HuggingFace model), batch (marathon pairing —
 * rows sharing hf_id pair in one batch for cache reuse), thinking mode,
 * arms list, output dialect, definition shape, vendor generation overrides
 * (verbatim from each repo's generation_config.json — never normalized,
 * never invented).
 *
 * Thinking semantics:
 *  - "on"/"off": toggle rows — same body measured both ways; enable_thinking
 *    kwarg verified render-probe per family. think rows run arms N,R only
 *    (constraint kills thinking structurally — npm engine applies from the
 *    first generated token); nothink rows run all three arms.
 *  - "intrinsic": thinking always-on, no switch exists — full arms.
 *  - "never": no thinking machinery exists — full arms.
 *
 * Row count: 20 rows / 10 batches. Cell math: think rows 2 arms × 24 = 48,
 * full rows 3 arms × 24 = 72. Marathon total 1296 cells.
 */
export const MATRIX = [
  // ── batch 1 — the controlled same-body experiment + harness burn-in ──
  {
    bench_id: "qwen3-4b-orig-think",
    hf_id: "onnx-community/Qwen3-4B-ONNX",
    batch: 1,
    thinking: "on",
    arms: ["N", "R"],
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true }, // vendor generation_config.json verbatim
    class: "experiment",
  },
  {
    bench_id: "qwen3-4b-orig-nothink",
    hf_id: "onnx-community/Qwen3-4B-ONNX",
    batch: 1,
    thinking: "off",
    arms: ["N", "R", "C"],
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: false },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true }, // vendor verbatim — the ONNX repo carries one config, never the docs' non-thinking suggestion
    class: "experiment",
  },
  // ── batch 2 — crown re-measurement, toggle ──
  {
    bench_id: "qwen35-4b-think",
    hf_id: "onnx-community/Qwen3.5-4B-ONNX",
    batch: 2,
    thinking: "on",
    arms: ["N", "R"],
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true },
    class: "crown",
  },
  {
    bench_id: "qwen35-4b-nothink",
    hf_id: "onnx-community/Qwen3.5-4B-ONNX",
    batch: 2,
    thinking: "off",
    arms: ["N", "R", "C"],
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: false },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true },
    class: "crown",
  },
  // ── batch 3 — gemma crown, toggle ──
  {
    bench_id: "gemma-4-e4b-think",
    hf_id: "onnx-community/gemma-4-E4B-it-ONNX",
    batch: 3,
    thinking: "on",
    arms: ["N", "R"],
    dialect: "gemma_tool_call",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 1, top_p: 0.95, top_k: 64, do_sample: true },
    class: "crown",
  },
  {
    bench_id: "gemma-4-e4b-nothink",
    hf_id: "onnx-community/gemma-4-E4B-it-ONNX",
    batch: 3,
    thinking: "off",
    arms: ["N", "R", "C"],
    dialect: "gemma_tool_call",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: false },
    gen_overrides: { temperature: 1, top_p: 0.95, top_k: 64, do_sample: true },
    class: "crown",
  },
  // ── batch 4 — the missing gemma sibling, toggle ──
  {
    bench_id: "gemma-4-e2b-think",
    hf_id: "onnx-community/gemma-4-E2B-it-ONNX",
    batch: 4,
    thinking: "on",
    arms: ["N", "R"],
    dialect: "gemma_tool_call",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 1, top_p: 0.95, top_k: 64, do_sample: true },
    class: "candidate",
  },
  {
    bench_id: "gemma-4-e2b-nothink",
    hf_id: "onnx-community/gemma-4-E2B-it-ONNX",
    batch: 4,
    thinking: "off",
    arms: ["N", "R", "C"],
    dialect: "gemma_tool_call",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: false },
    gen_overrides: { temperature: 1, top_p: 0.95, top_k: 64, do_sample: true },
    class: "candidate",
  },
  // ── batch 5 — qwen3.5 mid, toggle ──
  {
    bench_id: "qwen35-2b-think",
    hf_id: "onnx-community/Qwen3.5-2B-ONNX",
    batch: 5,
    thinking: "on",
    arms: ["N", "R"],
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true },
    class: "speed",
  },
  {
    bench_id: "qwen35-2b-nothink",
    hf_id: "onnx-community/Qwen3.5-2B-ONNX",
    batch: 5,
    thinking: "off",
    arms: ["N", "R", "C"],
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: false },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true },
    class: "speed",
  },
  // ── batch 6 — qwen3.5 floor, toggle ──
  {
    bench_id: "qwen35-0.8b-think",
    hf_id: "onnx-community/Qwen3.5-0.8B-ONNX",
    batch: 6,
    thinking: "on",
    arms: ["N", "R"],
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: true },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true },
    class: "floor",
  },
  {
    bench_id: "qwen35-0.8b-nothink",
    hf_id: "onnx-community/Qwen3.5-0.8B-ONNX",
    batch: 6,
    thinking: "off",
    arms: ["N", "R", "C"],
    dialect: "qwen35_xml",
    def_shape: "openai_wrapper",
    template_kwargs: { enable_thinking: false },
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true },
    class: "floor",
  },
  // ── batch 7 — the 2507 pair re-measurement (cross-body control, v4 arms) ──
  {
    bench_id: "qwen3-4b-instruct-2507",
    hf_id: "onnx-community/Qwen3-4B-Instruct-2507-ONNX",
    batch: 7,
    thinking: "never", // zero think refs in template — no thinking exists at all
    arms: ["N", "R", "C"],
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    gen_overrides: { temperature: 0.7, top_p: 0.8, top_k: 20, do_sample: true }, // vendor verbatim — differs from qwen3.5, never normalized
    class: "experiment",
  },
  {
    bench_id: "qwen3-4b-thinking-2507",
    hf_id: "onnx-community/Qwen3-4B-Thinking-2507-ONNX",
    batch: 7,
    thinking: "intrinsic", // template pre-opens <think> unconditionally — no switch exists
    arms: ["N", "R", "C"],
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    gen_overrides: { temperature: 0.6, top_p: 0.95, top_k: 20, do_sample: true },
    class: "experiment",
  },
  // ── batch 8 — fast families re-measurement ──
  {
    bench_id: "nanbeige41-3b",
    hf_id: "onnx-community/Nanbeige4.1-3B-ONNX",
    batch: 8,
    thinking: "intrinsic", // no enable_thinking kwarg exists — thinks or not by training
    arms: ["N", "R", "C"],
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    gen_overrides: {}, // generation_config.json EMPTY — no vendor guidance, base config applies
    class: "candidate",
  },
  {
    bench_id: "granite-4h-micro",
    hf_id: "onnx-community/granite-4.0-h-micro-ONNX",
    batch: 8,
    thinking: "never", // zero think refs in template
    arms: ["N", "R", "C"],
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    gen_overrides: {}, // generation_config.json EMPTY — same convention
    class: "speed",
  },
  // ── batch 9 — speed-record + the phi investment ──
  {
    bench_id: "llama-32-3b",
    hf_id: "onnx-community/Llama-3.2-3B-Instruct-ONNX",
    batch: 9,
    thinking: "never", // zero think refs in template
    arms: ["N", "R", "C"],
    dialect: "llama_json",
    def_shape: "openai_wrapper",
    gen_overrides: { temperature: 0.6, top_p: 0.9, do_sample: true }, // vendor verbatim — no top_k exists vendor-side
    class: "speed",
  },
  {
    bench_id: "phi-4-mini",
    hf_id: "onnx-community/Phi-4-mini-instruct-web-q4f16",
    batch: 9,
    thinking: "never", // zero think refs in template
    arms: ["N", "R", "C"],
    dialect: "phi_functools",
    def_shape: "phi_flat", // tools inject as a JSON string inside the system message — template ignores the tools kwarg entirely (render-probe verified 2026-12-15)
    gen_overrides: {}, // generation_config.json carries zero sampling guidance — base config applies
    class: "candidate",
  },
  // ── batch 10 — floor pair ──
  {
    bench_id: "qwen25-15b",
    hf_id: "onnx-community/Qwen2.5-1.5B-Instruct",
    batch: 10,
    thinking: "never", // pre-reasoning generation — no thinking machinery exists
    arms: ["N", "R", "C"],
    dialect: "hermes_json",
    def_shape: "openai_wrapper",
    gen_overrides: { repetition_penalty: 1.1, temperature: 0.7, top_p: 0.8, top_k: 20, do_sample: true }, // vendor verbatim — repetition_penalty is part of the vendor contract
    class: "candidate",
  },
  {
    bench_id: "functiongemma-270m",
    hf_id: "onnx-community/functiongemma-270m-it-ONNX",
    batch: 10,
    thinking: "never",
    arms: ["N", "R", "C"],
    dialect: "functiongemma_call",
    def_shape: "openai_wrapper",
    gen_overrides: { top_p: 0.95, top_k: 64, do_sample: true }, // vendor verbatim — NO temperature key exists, never invented
    class: "floor",
  },
];
