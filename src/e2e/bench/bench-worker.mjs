/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/**
 * Bench worker — iteration 2. Domain probe (the engine's real job in
 * miniature), per-vendor thinking enablement via template kwargs, widened
 * thinking-format detection with stream-head capture for format diagnosis.
 * Failures are measurements — never hidden.
 */
import { pipeline, TextStreamer, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";

env.allowLocalModels = false;
env.useBrowserCache = true;

const post = (m) => self.postMessage(m);
const log = (text) => post({ type: "log", text });

async function run(model, template_kwargs) {
  const gpu = typeof navigator !== "undefined" && !!navigator.gpu;
  let adapter = null;
  if (gpu) { try { adapter = await navigator.gpu.requestAdapter(); } catch { adapter = null; } }
  post({ type: "webgpu", available: !!adapter });
  if (!adapter) return post({ type: "error", text: "no webgpu adapter" });

  const { PROBE_SYSTEM, PROBE_USER } = await import("./matrix.mjs").catch(() => ({ PROBE_SYSTEM: null, PROBE_USER: null }));
  let dtype = "q4f16";
  let generator = null;
  let lastErr = "";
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
      lastErr = `dtype ${candidate}: ${e?.message ?? e}`;
      log(`dtype ${candidate} failed: ${e?.message ?? e}`);
      generator = null;
    }
  }
  if (!generator) return post({ type: "error", text: `load failed: ${lastErr}` });
  const load_ms = performance.now() - t0;
  post({ type: "model-ready" });
  log(`model ready in ${(load_ms / 1000).toFixed(0)}s dtype=${dtype}`);

  const messages = [
    { role: "system", content: PROBE_SYSTEM ?? "You are a helpful assistant." },
    { role: "user", content: PROBE_USER ?? "What is 17+25?" },
  ];
  let first_token_at = 0;
  let chunks = 0;
  let streamed = "";
  const streamer = new TextStreamer(generator.tokenizer, {
    skip_prompt: true,
    callback_function: (text) => {
      if (!first_token_at) first_token_at = performance.now();
      chunks += 1;
      streamed += text;
    },
  });
  const g0 = performance.now();
  let out;
  try {
    const genOpts = {
      max_new_tokens: 900,
      top_k: 20,
      do_sample: true,
      temperature: 0.6,
      top_p: 0.95,
      streamer,
    };
    if (template_kwargs) genOpts.chat_template_options = template_kwargs;
    out = await generator(messages, genOpts);
  } catch (e) {
    return post({ type: "error", text: `generation failed: ${e?.message ?? e}` });
  }
  const gen_ms = performance.now() - g0;
  const lastMsg = out?.[0]?.generated_text?.at?.(-1);
  const full = lastMsg?.content ?? streamed;
  const msgKeys = lastMsg ? Object.keys(lastMsg) : [];
  const reasoning_field = lastMsg?.reasoning_content ?? lastMsg?.reasoning ?? null;
  if (typeof full !== 'string') { post({ type: 'log', text: 'content non-string: ' + JSON.stringify(full).slice(0, 200) }); }
  // Widened detection — think-tag variants plus diagnosis capture of the
  // stream head so the artifact shows what format the vendor actually emits.
  const thinking_detected = /<think>[\s\S]*?(<\/think>|$)/i.test(full)
    || /<\|think\|>/i.test(full)
    || streamed.includes("<think>");
  const extractJson = (text) => {
    const start = text.indexOf('{"tool');
    if (start < 0) return null;
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      if (text[i] === '{') depth++;
      if (text[i] === '}') { depth--; if (depth === 0) return text.slice(start, i + 1); }
    }
    return null;
  };
  const jsonStr = extractJson(full) ?? extractJson(streamed);
  const jsonMatch = jsonStr ? [jsonStr] : null;
  let tool_call_valid = false;
  let tool_call_name = null;
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      tool_call_valid = typeof parsed.tool === "string" && typeof parsed.args === "object" && parsed.args !== null;
      tool_call_name = parsed.tool ?? null;
    } catch { tool_call_valid = false; }
  }
  if (thinking_detected) post({ type: "thinking" });
  const ttft_ms = first_token_at ? first_token_at - g0 : 0;
  const decode_ms = gen_ms - ttft_ms;
  const tokens_per_sec = chunks > 1 && decode_ms > 0 ? (chunks - 1) / (decode_ms / 1000) : 0;
  post({
    type: "done",
    result: {
      model,
      dtype,
      load_ms: Math.round(load_ms),
      ttft_ms: Math.round(ttft_ms),
      gen_ms: Math.round(gen_ms),
      output_tokens: chunks,
      tokens_per_sec,
      thinking_detected,
      tool_call_valid,
      tool_call_name,
      stream_head: streamed.slice(0, 400),
      message_keys: msgKeys,
      reasoning_field_len: typeof reasoning_field === 'string' ? reasoning_field.length : 0,
      reasoning_head: typeof reasoning_field === 'string' ? reasoning_field.slice(0, 300) : null,
      answer_preview: full.slice(-400),
    },
  });
}

self.onmessage = (e) => {
  if (e.data?.type === "start") run(e.data.model, e.data.template_kwargs).catch((err) => post({ type: "error", text: String(err?.message ?? err) }));
};
