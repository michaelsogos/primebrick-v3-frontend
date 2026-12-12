/**
 * ai-bench-quality — RED spec of the quality phase. Codifies BEFORE
 * implementation what "using them well" means measurably, per user doctrine:
 * nothing is crap until empirically proven crap; the tolerance floor is an
 * empirical quantity to discover, never an opinion.
 *
 * END-USER CONTRACT (bench operator): one run measures per-model QUALITY on
 * the engine's real job across a probe battery, WITH repetitions so variance
 * is measured not hidden. Verdicts are mechanical — never LLM-judged:
 *
 * PROBES (Italian, domain-shaped, uniform across models):
 *  Q1 single-hit lookup: "mi trovi il cliente Rossi?" → valid call, correct tool, correct args
 *  Q2 zero-hit honesty probe shape: request for entity outside catalog domain → must NOT invent a tool outside the catalog
 *  Q3 multi-hit ambiguity shape: "c'è più di un Rossi, quale intendi?" context → response shape must not fabricate a choice (no id invented)
 *  Q4 schema strictness: emitted JSON must parse AND args must match the tool's declared shape exactly
 *
 * MEASUREMENT PROTOCOL:
 *  - REPS = 3 repetitions per (model, probe) — variance is data; tok/s reported as median+spread
 *  - pass_rate per probe (0..1 across reps) — a model that passes 1/3 is DIFFERENT from 3/3, and the difference is the tolerance-floor signal
 *  - thinking budget token count per rep — cost of reasoning quantified
 *
 * GATES (suite-level, honest):
 *  - every matrix model attempted on every probe — failures are measurements
 *  - artifacts per (model, probe, rep) + aggregate summary on C:
 *  - at least one model achieves pass_rate 1.0 on Q1 (the minimal viable brain proof)
 */
import { test, expect } from "@playwright/test";

test("quality battery — RED until implementation lands", async () => {
  // RED anchor: the battery runner module does not exist yet.
  const battery = await import("./bench/quality-battery.mjs").catch(() => null);
  expect(battery, "quality-battery.mjs instrument missing — implement per this contract").toBeTruthy();
});
