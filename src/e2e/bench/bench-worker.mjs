/**
 * Bench worker — parameterized by model. Loads the candidate in WebGPU,
 * generates with the vendor-aligned thinking sampling row (T=0.6/top_p=0.95),
 * measures REAL numbers: load time, ttft, tokens/sec, thinking separation.
 * Failures are reported as measurements — never hidden.
 */
import { pipeline, TextStreamer, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";

env.allowLocalModels = false;
env.useBrowserCache = true;

const post = (m) => self.postMessage(m);
const log = (text) => post({ type: "log", text });

async function run(model) {
  const gpu = typeof navigator !== "undefined" && !!navigator.gpu;
  let adapter = null;
  if (gpu) { try { adapter = await navigator.gpu.requestAdapter(); } catch { adapter = null; } }
  post({ type: "webgpu", available: !!adapter });
  if (!adapter) return post({ type: "error", text: "no webgpu adapter" });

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
    { role: "user", content: "What is 17+25? Think step by step, then answer." },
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
    out = await generator(messages, {
      max_new_tokens: 300,
      do_sample: true,
      temperature: 0.6,
      top_p: 0.95,
      streamer,
    });
  } catch (e) {
    return post({ type: "error", text: `generation failed: ${e?.message ?? e}` });
  }
  const gen_ms = performance.now() - g0;
  const full = out?.[0]?.generated_text?.at?.(-1)?.content ?? streamed;
  const thinking_detected = /<think>[\s\S]*<\/think>/.test(full) || streamed.includes("<think>");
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
      answer_preview: full.slice(-300),
    },
  });
}

self.onmessage = (e) => {
  if (e.data?.type === "start") run(e.data.model).catch((err) => post({ type: "error", text: String(err?.message ?? err) }));
};
