/**
 * The bench matrix — single source of truth for what gets measured.
 * Verified 2026-12-12 against huggingface.co/api/models — every id exists.
 * granite-4.0-1b has no ONNX community build (verified absent) — excluded.
 * class "crown" = the head-to-head contenders; thinker = reasoning-visible.
 */
export const MATRIX = [
  { id: "onnx-community/Qwen3.5-4B-ONNX", class: "crown", thinker: true, vendor: "qwen" },
  { id: "onnx-community/gemma-4-E4B-it-ONNX", class: "crown", thinker: true, vendor: "gemma" },
  { id: "onnx-community/granite-4.0-micro-ONNX", class: "control", thinker: false, vendor: "granite" },
  { id: "onnx-community/DeepSeek-R1-Distill-Qwen-1.5B-ONNX", class: "baseline", thinker: true, vendor: "deepseek" },
];
