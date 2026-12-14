/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/** Quality battery worker v4 — one row load, arms × langs × probes × reps measured cells. */
import { pipeline, TextStreamer, InterruptableStoppingCriteria, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";
// Vendored Apache-2.0 artifact — shares the exact transformers@4.3.1 module
// instance with this worker (single CDN URL → single instance, no identity drift).
import { StructuredOutputProcessor } from "./vendor/transformers-structured-output-4.3.2.mjs";
import {
  CONSTRAINT_SCHEMA,
  CORRECTION_PROMPTS,
  GENERATION_CONFIG,
  QUALITY_LANGS,
  QUALITY_PROBES,
  REPS,
  TOOL_CATALOG_OPENAI,
  analyzeThinking,
  buildErrorRecord,
  evaluateProbeOutput,
  phiToolsForInjection,
  shouldAttemptCorrection,
  systemPromptFor,
  toolsForDefShape,
} from "./quality-battery.mjs";

env.allowLocalModels = false;
env.useBrowserCache = true;

const post = (m) => self.postMessage(m);
const log = (text) => post({ type: "log", text });
const CELL_TIMEOUT_MS = 150_000;

function tokenCount(generator, text, fallback) {
  try {
    const encoded = generator.tokenizer.encode(text ?? "");
    return typeof encoded?.length === "number" ? encoded.length : fallback;
  } catch {
    return fallback;
  }
}

// One bounded generation turn — shared by the first attempt and the Part Q
// correction turn. Returns the raw streamed text plus its own timing evidence.
// Arm wiring (Part U):
//  N — native: tools ride the model family's machinery. Standard rows pass
//      them through the pipeline `tools` kwarg; phi rows never do (their
//      template ignores it) — injection already happened inside the messages.
//  R/C — universal: tools NEVER pass to the template; the frozen universal
//      prompt carries them. C adds the constraint processor.
async function generateOnce({ generator, messages, generation_config, template_kwargs, arm, def_shape }) {
  let first_token_at = 0;
  let chunks = 0;
  let streamed = "";
  let timed_out = false;
  // The constraint processor is STATEFUL across generation steps by design
  // (it tracks incremental decode position) — one instance per generation,
  // never shared across cells or correction turns, or the machine state
  // poisons every mask after the first generation.
  const processor = arm === "C"
    ? new StructuredOutputProcessor(generator.tokenizer, { type: "json_schema", json_schema: CONSTRAINT_SCHEMA })
    : null;
  const streamer = new TextStreamer(generator.tokenizer, {
    skip_prompt: true,
    // Native dialect control tokens ARE the measurement target. The pipeline's
    // final decode strips special tokens unconditionally; the raw stream must not.
    skip_special_tokens: false,
    callback_function: (text) => {
      if (!first_token_at) first_token_at = performance.now();
      chunks += 1;
      streamed += text;
    },
  });
  const stopping = new InterruptableStoppingCriteria();
  const timeout = setTimeout(() => { timed_out = true; stopping.interrupt(); }, CELL_TIMEOUT_MS);
  const g0 = performance.now();
  let out = null;
  let generation_error = null;
  try {
    const gen_opts = { ...generation_config, streamer, stopping_criteria: stopping };
    if (template_kwargs) gen_opts.tokenizer_encode_kwargs = template_kwargs;
    if (arm === "N" && def_shape !== "phi_flat") gen_opts.tools = toolsForDefShape(TOOL_CATALOG_OPENAI, def_shape ?? "openai_wrapper");
    if (arm === "C" && processor) gen_opts.logits_processor = processor;
    out = await generator(messages, gen_opts);
  } catch (e) {
    generation_error = e?.message ?? String(e);
  } finally {
    clearTimeout(timeout);
  }
  const gen_ms = performance.now() - g0;
  const last_msg = out?.[0]?.generated_text?.at?.(-1);
  const pipeline_text = typeof last_msg?.content === "string" ? last_msg.content : "";
  // `streamed` is the raw generated text including dialect control tokens;
  // pipeline_text is the compatibility fallback when streaming produced nothing.
  const full = streamed || pipeline_text;
  const ttft_ms = first_token_at ? first_token_at - g0 : 0;
  const decode_ms = gen_ms - ttft_ms;
  const output_tokens = tokenCount(generator, full, chunks);
  return {
    error: generation_error,
    full,
    streamed,
    gen_ms,
    ttft_ms,
    decode_ms,
    output_tokens,
    tokens_per_sec: output_tokens >= 5 && decode_ms >= 100 ? (output_tokens - 1) / (decode_ms / 1000) : null,
    timed_out,
  };
}

function messagesFor({ arm, lang, probe, def_shape }) {
  const system = { role: "system", content: systemPromptFor(arm, lang) };
  // phi arm-N injection (Microsoft-documented): the pre-serialized flat-map
  // tools JSON rides inside the system message object — the template reads
  // message['tools'], never the pipeline kwarg.
  if (arm === "N" && def_shape === "phi_flat") system.tools = phiToolsForInjection(TOOL_CATALOG_OPENAI);
  return [
    system,
    { role: "user", content: probe[`user_${lang}`] },
  ];
}

async function measureCell({ generator, model, dtype, load_ms, probe, rep, template_kwargs, arm, dialect, lang, def_shape, gen_overrides }) {
  const generation_config = { ...GENERATION_CONFIG, ...(gen_overrides ?? {}) };
  const messages = messagesFor({ arm, lang, probe, def_shape });
  const attempt = await generateOnce({ generator, messages, generation_config, template_kwargs, arm, def_shape });
  const { gen_ms, streamed, timed_out } = attempt;
  const generation_error = attempt.error;
  if (generation_error) {
    return {
      ...buildErrorRecord({
        model, probe_id: probe.id, rep, error: generation_error, dtype, load_ms: Math.round(load_ms),
        arm, parse_dialect: arm === "N" ? dialect : null, lang,
        gen_overrides: gen_overrides ?? {}, generation_config,
      }),
      gen_ms: Math.round(gen_ms),
      total_gen_ms: Math.round(gen_ms),
      correction: null,
      stream_head: streamed.slice(0, 400),
    };
  }

  const full = attempt.full;
  const evaluation = evaluateProbeOutput(probe, full, { arm, dialect, lang });
  const thinking = analyzeThinking(full);
  const { ttft_ms, output_tokens, tokens_per_sec } = attempt;
  const thinking_tokens = thinking.thinking_text ? tokenCount(generator, thinking.thinking_text, 0) : 0;

  // Part Q — self-correction: exactly one extra turn, only when the trigger
  // contract allows it (tool-kind probe + parse-level failure). Arm C never
  // triggers: parse failures are structurally impossible under constraint.
  let correction = null;
  if (arm !== "C" && shouldAttemptCorrection(probe, evaluation)) {
    const correction_messages = [
      ...messages,
      { role: "assistant", content: full },
      { role: "user", content: CORRECTION_PROMPTS[lang] ?? CORRECTION_PROMPTS.it },
    ];
    const fix = await generateOnce({ generator, messages: correction_messages, generation_config, template_kwargs, arm, def_shape });
    if (fix.error) {
      correction = { pass: false, error: fix.error, ttft_ms: Math.round(fix.ttft_ms), gen_ms: Math.round(fix.gen_ms), output_tokens: 0, tokens_per_sec: null, failure_reasons: ["correction_generation_error"], tool_call_name: null, full_text: fix.full };
    } else {
      const fix_eval = evaluateProbeOutput(probe, fix.full, { arm, dialect, lang });
      correction = {
        pass: fix_eval.pass,
        ttft_ms: Math.round(fix.ttft_ms),
        gen_ms: Math.round(fix.gen_ms),
        output_tokens: fix.output_tokens,
        tokens_per_sec: fix.tokens_per_sec,
        failure_reasons: fix_eval.failure_reasons,
        tool_call_name: fix_eval.tool_call_name,
        full_text: fix.full,
      };
    }
  }

  return {
    model,
    probe_id: probe.id,
    rep,
    arm,
    parse_dialect: arm === "N" ? dialect : null,
    lang,
    gen_overrides: gen_overrides ?? {},
    generation_config,
    dtype,
    load_ms: Math.round(load_ms),
    ttft_ms: Math.round(ttft_ms),
    gen_ms: Math.round(gen_ms),
    // Spec-pinned exact arithmetic: total accumulates the ROUNDED parts —
    // Math.round(a + round(b)) !== round(a) + round(b) in edge cases.
    total_gen_ms: Math.round(gen_ms) + (correction?.gen_ms ?? 0),
    correction,
    output_tokens,
    thinking_tokens,
    tokens_per_sec,
    warnings: timed_out ? ["generation_timeout_interrupted"] : [],
    error: null,
    full_text: full,
    stream_head: streamed.slice(0, 400),
    ...evaluation,
  };
}

async function run(row, skip_cells) {
  const { bench_id, hf_id, template_kwargs, dialect, def_shape, gen_overrides, arms } = row;
  const gpu = typeof navigator !== "undefined" && !!navigator.gpu;
  let adapter = null;
  if (gpu) { try { adapter = await navigator.gpu.requestAdapter(); } catch { adapter = null; } }
  post({ type: "webgpu", available: !!adapter });
  if (!adapter) return post({ type: "quality-error", text: "no webgpu adapter" });

  let dtype = "q4f16";
  let generator = null;
  let last_error = "";
  const t0 = performance.now();
  for (const candidate of ["q4f16", "q4"]) {
    try {
      dtype = candidate;
      generator = await pipeline("text-generation", hf_id, {
        device: "webgpu",
        dtype: candidate,
        progress_callback: (i) => {
          if (i.status === "progress" && i.progress != null) log(`download ${i.file}: ${i.progress.toFixed(0)}%`);
          if (i.status === "done") log(`cached ${i.file}`);
        },
      });
      break;
    } catch (e) {
      last_error = `dtype ${candidate}: ${e?.message ?? e}`;
      log(`dtype ${candidate} failed: ${e?.message ?? e}`);
      generator = null;
    }
  }
  if (!generator) return post({ type: "quality-error", text: `load failed: ${last_error}` });
  const load_ms = performance.now() - t0;

  // Arm-C constraint machinery — built once per row, never per cell. The
  // warmup precomputes tokenizer structures so the first constrained cell
  // doesn't absorb the cost (hundreds of ms on large vocabularies).
  if ((arms ?? []).includes("C")) {
    try {
      // Fail-fast validation only: warmup pays the one-time tokenizer cost and a
      // probe construction proves the machinery. Per-generation instances are
      // built inside generateOnce — the processor is stateful and single-use.
      StructuredOutputProcessor.warmup(generator.tokenizer);
      new StructuredOutputProcessor(generator.tokenizer, { type: "json_schema", json_schema: CONSTRAINT_SCHEMA });
      log("constraint processor machinery validated");
    } catch (e) {
      return post({ type: "quality-error", text: `constraint processor construction failed: ${e?.message ?? e}` });
    }
  }

  post({ type: "model-ready" });
  log(`model ready in ${(load_ms / 1000).toFixed(0)}s dtype=${dtype}`);

  const skip = new Set(skip_cells ?? []);
  const results = [];
  const row_arms = arms ?? ["N", "R", "C"];
  const total = row_arms.length * QUALITY_LANGS.length * QUALITY_PROBES.length * REPS;
  for (const arm of row_arms) {
    for (const lang of QUALITY_LANGS) {
      for (const probe of QUALITY_PROBES) {
        for (let rep = 1; rep <= REPS; rep += 1) {
          const index = results.length;
          const cell_key = `${arm}|${lang}|${probe.id}|${rep}`;
          if (skip.has(cell_key)) {
            log(`${arm}-${lang} ${probe.id} r${rep}: SKIP (artifact exists — resume)`);
            post({ type: "cell-skip", index, total, probe_id: probe.id, rep, arm, lang });
            results.push(null);
            continue;
          }
          post({ type: "cell-start", index, total, probe_id: probe.id, rep, arm, lang });
          const record = await measureCell({ generator, model: bench_id, dtype, load_ms, probe, rep, template_kwargs, arm, dialect, lang, def_shape, gen_overrides });
          results.push(record);
          log(`${arm}-${lang} ${probe.id} r${rep}: ${record.pass ? "PASS" : "FAIL"} ${record.tokens_per_sec ? `${record.tokens_per_sec.toFixed(1)} tok/s` : (record.error ?? record.failure_reasons.join(","))}`);
          post({ type: "cell-done", index, total, record });
        }
      }
    }
  }
  post({ type: "quality-done", results: results.filter(Boolean) });
}

self.onmessage = (e) => {
  if (e.data?.type === "start") {
    run(e.data.row, e.data.skip_cells)
      .catch((err) => post({ type: "quality-error", text: String(err?.message ?? err) }));
  }
};
