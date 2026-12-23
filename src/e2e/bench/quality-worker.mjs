/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/** Quality battery worker v4 — one row load, arms × langs × probes × reps measured cells. */
import { pipeline, TextStreamer, InterruptableStoppingCriteria, env, DynamicCache, Tensor } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";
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
  cachePrefixInvariantOk,
  evaluateProbeOutput,
  phiToolsForInjection,
  shouldAttemptCorrection,
  splitPromptAtBoundary,
  systemPromptFor,
  toolsForDefShape,
} from "./quality-battery.mjs";

env.allowLocalModels = false;
env.useBrowserCache = true;

const post = (m) => self.postMessage(m);
const log = (text) => post({ type: "log", text });
const CELL_TIMEOUT_MS = 150_000;

const DTYPE_SUFFIX = { q4: "_q4", q4f16: "_q4f16", fp16: "_fp16" };

// Verbatim port of the production loader's repo inspection
// (src/lib/ai/ai-worker.ts inspectRepoFiles) — the live assistant loads
// multi-chunk external-data models by counting the shards per onnx file
// from the HF repo file list and passing explicit per-file chunk counts.
async function inspectRepoFiles(repo_id, dtype) {
  const empty = { external_data: null, model_file_name: null };
  try {
    const res = await fetch(`https://huggingface.co/api/models/${repo_id}`);
    if (!res.ok) return empty;
    const { siblings } = await res.json();
    const names = new Set((siblings ?? []).map((f) => f.rfilename));
    const map = {};
    for (const name of names) {
      const m = /^onnx\/(.+\.onnx)_data(?:_\d+)?$/.exec(name);
      if (m) map[m[1]] = (map[m[1]] ?? 0) + 1;
    }
    const suffix = DTYPE_SUFFIX[dtype] ?? "";
    let model_file_name = null;
    if (!names.has(`onnx/model${suffix}.onnx`)) {
      for (const base of ["decoder_model_merged", "decoder_model"]) {
        if (names.has(`onnx/${base}${suffix}.onnx`)) { model_file_name = base; break; }
      }
    }
    return { external_data: Object.keys(map).length > 0 ? map : null, model_file_name };
  } catch {
    return empty;
  }
}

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
// Low-level generation on explicit token ids — the single path used by warm
// cells (KV-reuse) and cold turns (corrections, cache-invariant fallback).
// ttft is measured on the first streamed token; when a cache rides, ttft is
// the warm metric by construction (Part Y contract).
async function generateTokens({ model, tokenizer, input_ids, attention_mask, past, generation_config, arm }) {
  let first_token_at = 0;
  let chunks = 0;
  let streamed = "";
  let timed_out = false;
  // The constraint processor is STATEFUL and single-use — one per generation.
  const processor = arm === "C"
    ? new StructuredOutputProcessor(tokenizer, { type: "json_schema", json_schema: CONSTRAINT_SCHEMA })
    : null;
  const streamer = new TextStreamer(tokenizer, {
    skip_prompt: true,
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
  let generation_error = null;
  let sequences = null;
  try {
    sequences = await model.generate({
      inputs: input_ids,
      attention_mask,
      ...(past ? { past_key_values: past } : {}),
      ...generation_config,
      streamer,
      stopping_criteria: stopping,
      ...(processor ? { logits_processor: processor } : {}),
    });
  } catch (e) {
    generation_error = e?.message ?? String(e);
  } finally {
    clearTimeout(timeout);
  }
  const gen_ms = performance.now() - g0;
  // Fallback when streaming produced nothing: decode the generated suffix of
  // the returned sequences (they echo the input ids).
  let full = streamed;
  if (!full && sequences) {
    try {
      const raw = sequences.tolist();
      const seq = (Array.isArray(raw[0]) ? raw[0] : raw).map(Number);
      full = tokenizer.decode(seq.slice(input_ids.dims.at(-1)), { skip_special_tokens: false });
    } catch { full = ""; }
  }
  const ttft_ms = first_token_at ? first_token_at - g0 : 0;
  const decode_ms = gen_ms - ttft_ms;
  const output_tokens = tokenCount({ tokenizer }, full, chunks);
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

function toI64(ids) {
  return new Tensor("int64", BigInt64Array.from(ids.map((x) => BigInt(x))), [1, ids.length]);
}
function onesMask(n) {
  return new Tensor("int64", BigInt64Array.from({ length: n }, () => 1n), [1, n]);
}
function encode(tokenizer, text) {
  const encoded = tokenizer.encode(text, { add_special_tokens: false });
  const flat = Array.isArray(encoded?.[0]) ? encoded[0] : encoded;
  return Array.from(flat, Number);
}

// Render the exact prompt text through the model family's own chat template —
// the same canonical machinery the pipeline applies internally. Tools/template
// kwargs ride the template exactly as the dialect requires (arm-dependent).
function renderPrompt(tokenizer, messages, template_kwargs, arm, def_shape) {
  const opts = {
    tokenize: false,
    add_generation_prompt: true,
    ...(template_kwargs ?? {}),
  };
  if (arm === "N" && def_shape !== "phi_flat") opts.tools = toolsForDefShape(TOOL_CATALOG_OPENAI, def_shape ?? "openai_wrapper");
  return tokenizer.apply_chat_template(messages, opts);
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

async function measureCell({ generator, model, dtype, load_ms, probe, rep, template_kwargs, arm, dialect, lang, def_shape, gen_overrides, cache }) {
  const generation_config = { ...GENERATION_CONFIG, ...(gen_overrides ?? {}) };
  const tokenizer = generator.tokenizer;
  const messages = messagesFor({ arm, lang, probe, def_shape });
  const user_content = probe[`user_${lang}`];
  const rendered = renderPrompt(tokenizer, messages, template_kwargs, arm, def_shape);
  const parts = splitPromptAtBoundary(rendered, user_content);

  let attempt;
  let prefill_mode = "cold";
  const ids = encode(tokenizer, rendered);
  if (cache && parts && parts.prefix === cache.prefix_text) {
    // Warm path — full input ids over the shared CPU cache snapshot. The
    // library's own prepare_inputs_for_generation slices the cached prefix
    // off per model class (plain decoders and qwen-VL hybrids slice
    // differently — node-probed 2026-12-15: warm==cold token-for-token on
    // Qwen3.5 hybrid). Fresh DynamicCache wrapper per generation: decode-step
    // concatenation only replaces keys inside the wrapper, the shared CPU
    // entries are immutable.
    attempt = await generateTokens({
      model: generator.model, tokenizer, input_ids: toI64(ids),
      attention_mask: onesMask(ids.length),
      past: new DynamicCache({ ...cache.entries }),
      generation_config, arm,
    });
    prefill_mode = "warm";
  } else {
    // Cold fallback — full-prompt generation. Surfaced loudly in artifacts:
    // the spec gate fails the run if a non-error record is not warm.
    attempt = await generateTokens({
      model: generator.model, tokenizer, input_ids: toI64(ids),
      attention_mask: onesMask(ids.length),
      past: null, generation_config, arm,
    });
  }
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
      prefill_mode,
      shared_prefill_ms: Math.round(cache?.prefill_ms ?? 0),
    };
  }

  const full = attempt.full;
  const evaluation = evaluateProbeOutput(probe, full, { arm, dialect, lang });
  const thinking = analyzeThinking(full);
  const { ttft_ms, output_tokens, tokens_per_sec } = attempt;
  const thinking_tokens = thinking.thinking_text ? tokenCount(generator, thinking.thinking_text, 0) : 0;

  // Part Q — self-correction: exactly one extra turn, cold by construction
  // (the conversation grew past the shared prefix — never cached).
  let correction = null;
  if (arm !== "C" && shouldAttemptCorrection(probe, evaluation)) {
    const correction_messages = [
      ...messages,
      { role: "assistant", content: full },
      { role: "user", content: CORRECTION_PROMPTS[lang] ?? CORRECTION_PROMPTS.it },
    ];
    const corr_rendered = renderPrompt(tokenizer, correction_messages, template_kwargs, arm, def_shape);
    const corr_ids = encode(tokenizer, corr_rendered);
    const fix = await generateTokens({
      model: generator.model, tokenizer, input_ids: toI64(corr_ids),
      attention_mask: onesMask(corr_ids.length),
      past: null, generation_config, arm,
    });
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
    prefill_mode,
    shared_prefill_ms: Math.round(cache?.prefill_ms ?? 0),
    ...evaluation,
  };
}

// Build the shared KV cache for one (arm, lang) group: render the canonical
// prompt of the first probe, split at the user content, verify the tokenize-
// split invariant bit-exactly, prefill once, capture the flat KV entries
// renamed past_key_values.N.* — the exact input naming the ONNX graph expects.
async function buildSharedCache({ generator, template_kwargs, arm, lang, def_shape, probe }) {
  const tokenizer = generator.tokenizer;
  const messages = messagesFor({ arm, lang, probe, def_shape });
  const user_content = probe[`user_${lang}`];
  const rendered = renderPrompt(tokenizer, messages, template_kwargs, arm, def_shape);
  const parts = splitPromptAtBoundary(rendered, user_content);
  if (!parts) return { error: "split boundary missing — chat template does not embed the user content verbatim" };
  const ids_pre = encode(tokenizer, parts.prefix);
  // D1 recalibrated invariant (2026-12-16 — nanbeige diagnosis): the warm path
  // feeds full render ids and the library slices the cached prefix, so the ONLY
  // correctness requirement is ids_pre being a verbatim token prefix of each
  // probe's full render. Verified PER PROBE — user contents differ and the
  // pre-tokenizer's right-context effects could vary across them. The strict
  // suffix half of the old invariant guarded a tokenization the warm path never
  // consumes (nanbeige: correct warm reuse refused for 72 cells — harness
  // strictness, never a model property).
  for (const group_probe of QUALITY_PROBES) {
    const group_messages = messagesFor({ arm, lang, probe: group_probe, def_shape });
    const group_rendered = renderPrompt(tokenizer, group_messages, template_kwargs, arm, def_shape);
    const ids_full_probe = encode(tokenizer, group_rendered);
    if (!cachePrefixInvariantOk(ids_pre, ids_full_probe)) {
      return { error: `cache-prefix invariant broken for ${group_probe.id} — cached prefix is not a verbatim token prefix of the full render, warm reuse impossible` };
    }
  }
  const t0 = performance.now();
  const out = await generator.model({
    input_ids: toI64(ids_pre),
    attention_mask: onesMask(ids_pre.length),
    use_cache: true,
  });
  const prefill_ms = performance.now() - t0;
  // Capture ALL cache state families — plain attention KV plus hybrid
  // conv/recurrent/ssm states (qwen3.5 is 18 linear-attention + 6 attention
  // layers; missing past_conv/past_recurrent inputs crash the decoder).
  // Renaming chain verbatim from transformers.js getPastKeyValues — the
  // specific replacements must precede the generic one.
  const renameCacheKey = (name) => name
    .replace("present_ssm", "past_ssm")
    .replace("present_conv", "past_conv")
    .replace("present_recurrent", "past_recurrent")
    .replace("present_compressor", "past_compressor")
    .replace("present_indexer", "past_indexer")
    .replace("present", "past_key_values");
  const gpu_entries = {};
  for (const [k, v] of Object.entries(out)) {
    if (k.startsWith("present")) gpu_entries[renameCacheKey(k)] = v;
  }
  if (!Object.keys(gpu_entries).length) return { error: "prefill produced no KV entries — model does not expose use_cache outputs" };
  // WebGPU-critical (browser-probed 2026-12-15): the cache snapshot MUST be
  // pure CPU tensors. GPU-buffer tensors get disposed by DynamicCache.update()
  // on the first generation's decode loop — every later generation then feeds
  // dead tensors ("The tensor is disposed" / "invalid data location: none").
  // CPU tensors are never disposed by update() and ORT re-uploads them
  // internally per generation — immutable, safely shareable across the group.
  const entries = {};
  for (const [k, v] of Object.entries(gpu_entries)) {
    try {
      const data = await v.ort_tensor.getData();
      entries[k] = new Tensor(v.type, data, [...v.dims]);
    } catch (e) {
      return { error: `KV snapshot download failed: ${e?.message ?? e}` };
    }
    try { v.dispose?.(); } catch { /* best-effort gpu release */ }
  }
  return { prefix_text: parts.prefix, entries, past_len: ids_pre.length, prefill_ms };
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
      // Production-proven loading logic (src/lib/ai/ai-worker.ts — the live
      // assistant loads multi-chunk external-data models this way): inspect
      // the HF repo file list and pass use_external_data_format as an explicit
      // per-file record plus model_file_name fallback, never relying on
      // in-repo config resolution.
      const { external_data, model_file_name } = await inspectRepoFiles(hf_id, candidate);
      generator = await pipeline("text-generation", hf_id, {
        device: "webgpu",
        dtype: candidate,
        ...(external_data ? { use_external_data_format: external_data } : {}),
        ...(model_file_name ? { model_file_name } : {}),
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

  // Upstream-bug workaround (node-probed 2026-12-15, transformers.js 4.3.1):
  // qwen-VL prepare_inputs_for_generation injects pixel_values=null whenever a
  // cache exists. pick() copies nulls, so the multimodal forward misdetects a
  // modality input and invokes encode_image on warm multi-token first steps —
  // crashing on text-only exports that have no vision_encoder session. Null
  // pixel_values carries zero information for text-only generation; stripping
  // it restores correct modality detection. No-op for non-VL model classes.
  {
    const m = generator.model;
    const orig_forward = m.forward.bind(m);
    m.forward = function (inputs) {
      if (inputs && inputs.pixel_values == null && "pixel_values" in inputs) delete inputs.pixel_values;
      return orig_forward(inputs);
    };
  }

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
      // Shared KV cache lifecycle — one prefill per (arm, lang) group, reused
      // by every probe × rep inside it. Build failure degrades to cold cells
      // (spec prefill gate fails the run loudly — enforcement, never silent).
      let cache = null;
      const first_pending = QUALITY_PROBES.find((probe) => ![...Array(REPS)].every((_, i) => skip.has(`${arm}|${lang}|${probe.id}|${i + 1}`)));
      if (first_pending) {
        cache = await buildSharedCache({ generator, template_kwargs, arm, lang, def_shape, probe: first_pending });
        if (cache?.error) {
          log(`shared cache build failed for ${arm}-${lang}: ${cache.error} — cells degrade cold`);
          cache = null;
        } else {
          log(`shared cache ready ${arm}-${lang}: prefill ${(cache.prefill_ms / 1000).toFixed(1)}s for ${cache.past_len} tokens`);
        }
      }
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
          const record = await measureCell({ generator, model: bench_id, dtype, load_ms, probe, rep, template_kwargs, arm, dialect, lang, def_shape, gen_overrides, cache });
          results.push(record);
          log(`${arm}-${lang} ${probe.id} r${rep}: ${record.pass ? "PASS" : "FAIL"} ${record.tokens_per_sec ? `${record.tokens_per_sec.toFixed(1)} tok/s` : (record.error ?? record.failure_reasons.join(","))}`);
          post({ type: "cell-done", index, total, record });
        }
      }
      // VRAM hygiene — release the shared KV tensors after the group closes.
      if (cache?.entries) {
        for (const tensor of Object.values(cache.entries)) {
          try { tensor?.dispose?.(); } catch { /* disposal best-effort */ }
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
