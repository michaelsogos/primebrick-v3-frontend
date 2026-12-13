/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/** Quality battery worker — one model load, 48 sequential measured full-cross cells. */
import { pipeline, TextStreamer, InterruptableStoppingCriteria, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";
import {
  CORRECTION_PROMPTS,
  DIALECT_MODES,
  GENERATION_CONFIG,
  QUALITY_LANGS,
  QUALITY_PROBES,
  REPS,
  TOOL_CATALOG_OPENAI,
  analyzeThinking,
  buildErrorRecord,
  evaluateProbeOutput,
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
async function generateOnce({ generator, messages, generation_config, template_kwargs, mode, def_shape }) {
  let first_token_at = 0;
  let chunks = 0;
  let streamed = "";
  let timed_out = false;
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
    if (mode === "native") gen_opts.tools = toolsForDefShape(TOOL_CATALOG_OPENAI, def_shape ?? "openai_wrapper");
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

async function measureCell({ generator, model, dtype, load_ms, probe, rep, template_kwargs, mode, dialect, lang, def_shape, gen_overrides }) {
  const generation_config = { ...GENERATION_CONFIG, ...(gen_overrides ?? {}) };
  const messages = [
    { role: "system", content: systemPromptFor(mode, lang) },
    { role: "user", content: probe[`user_${lang}`] },
  ];
  const attempt = await generateOnce({ generator, messages, generation_config, template_kwargs, mode, def_shape });
  const { gen_ms, streamed, timed_out } = attempt;
  const generation_error = attempt.error;
  if (generation_error) {
    return {
      ...buildErrorRecord({
        model, probe_id: probe.id, rep, error: generation_error, dtype, load_ms: Math.round(load_ms),
        dialect_mode: mode, parse_dialect: mode === "native" ? dialect : null, lang,
        gen_overrides: gen_overrides ?? {}, generation_config,
      }),
      gen_ms: Math.round(gen_ms),
      total_gen_ms: Math.round(gen_ms),
      correction: null,
      stream_head: streamed.slice(0, 400),
    };
  }

  const full = attempt.full;
  const evaluation = evaluateProbeOutput(probe, full, { mode, dialect, lang });
  const thinking = analyzeThinking(full);
  const { ttft_ms, output_tokens, tokens_per_sec } = attempt;
  const thinking_tokens = thinking.thinking_text ? tokenCount(generator, thinking.thinking_text, 0) : 0;

  // Part Q — self-correction: exactly one extra turn, only when the trigger
  // contract allows it (tool-kind probe + parse-level failure). The first
  // verdict never moves; the correction cost lands in total_gen_ms.
  let correction = null;
  if (shouldAttemptCorrection(probe, evaluation)) {
    const correction_messages = [
      ...messages,
      { role: "assistant", content: full },
      { role: "user", content: CORRECTION_PROMPTS[lang] ?? CORRECTION_PROMPTS.it },
    ];
    const fix = await generateOnce({ generator, messages: correction_messages, generation_config, template_kwargs, mode, def_shape });
    if (fix.error) {
      correction = { pass: false, error: fix.error, ttft_ms: Math.round(fix.ttft_ms), gen_ms: Math.round(fix.gen_ms), output_tokens: 0, tokens_per_sec: null, failure_reasons: ["correction_generation_error"], tool_call_name: null, full_text: fix.full };
    } else {
      const fix_eval = evaluateProbeOutput(probe, fix.full, { mode, dialect, lang });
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
    dialect_mode: mode,
    parse_dialect: mode === "native" ? dialect : null,
    lang,
    gen_overrides: gen_overrides ?? {},
    generation_config,
    dtype,
    load_ms: Math.round(load_ms),
    ttft_ms: Math.round(ttft_ms),
    gen_ms: Math.round(gen_ms),
    total_gen_ms: Math.round(gen_ms + (correction?.gen_ms ?? 0)),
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

async function run(model, template_kwargs, dialect, def_shape, gen_overrides) {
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
      generator = await pipeline("text-generation", model, {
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
  post({ type: "model-ready" });
  log(`model ready in ${(load_ms / 1000).toFixed(0)}s dtype=${dtype}`);

  const results = [];
  const total = DIALECT_MODES.length * QUALITY_LANGS.length * QUALITY_PROBES.length * REPS;
  for (const mode of DIALECT_MODES) {
    for (const lang of QUALITY_LANGS) {
      for (const probe of QUALITY_PROBES) {
        for (let rep = 1; rep <= REPS; rep += 1) {
          const index = results.length;
          post({ type: "cell-start", index, total, probe_id: probe.id, rep, mode, lang });
          const record = await measureCell({ generator, model, dtype, load_ms, probe, rep, template_kwargs, mode, dialect, lang, def_shape, gen_overrides });
          results.push(record);
          log(`${mode}-${lang} ${probe.id} r${rep}: ${record.pass ? "PASS" : "FAIL"} ${record.tokens_per_sec ? `${record.tokens_per_sec.toFixed(1)} tok/s` : (record.error ?? record.failure_reasons.join(","))}`);
          post({ type: "cell-done", index, record });
        }
      }
    }
  }
  post({ type: "quality-done", results });
}

self.onmessage = (e) => {
  if (e.data?.type === "start") {
    run(e.data.model, e.data.template_kwargs, e.data.dialect, e.data.def_shape, e.data.gen_overrides)
      .catch((err) => post({ type: "quality-error", text: String(err?.message ?? err) }));
  }
};
