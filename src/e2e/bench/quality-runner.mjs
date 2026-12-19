/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/** Node runner for the quality battery v4: browser orchestration + artifact persistence + marathon resume. */
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MATRIX } from "./matrix.mjs";
import {
  GENERATION_CONFIG,
  QUALITY_LANGS,
  QUALITY_PROBES,
  REPS,
  buildErrorRecord,
  summarizeQualityResults,
} from "./quality-battery.mjs";

const FIRST_CELL_TIMEOUT_MS = 25 * 60 * 1000; // declared: first load may stream multi-GB model artifacts
const CELL_TIMEOUT_MS = 6 * 60 * 1000; // declared: one bounded cell — first generation (150s cap) + optional correction turn (150s cap) + margin
const POLL_MS = 5000;

export function qualityWatchdogBudgetMs(progress) {
  return progress === 0 ? FIRST_CELL_TIMEOUT_MS : CELL_TIMEOUT_MS;
}

function safeName(value) {
  return value.replace(/[^a-z0-9]+/gi, "_");
}

// The marathon run id is stable per batch — artifacts are the accumulated
// measurement truth and resume reads them back. A fresh intentional re-run
// deletes the batch artifacts (or overrides BENCH_RUN_ID) explicitly.
export function runIdFor(batch) {
  return process.env.BENCH_RUN_ID ?? `v4b${batch}`;
}

function expectedCells(row) {
  return row.arms.flatMap((arm) =>
    QUALITY_LANGS.flatMap((lang) =>
      QUALITY_PROBES.flatMap((probe) =>
        Array.from({ length: REPS }, (_, i) => ({ probe, rep: i + 1, arm, lang })),
      ),
    ),
  );
}

function artifactName(run_id, record) {
  return `quality-${run_id}-${safeName(record.model)}-${record.probe_id}-r${record.rep}-${record.arm}-${record.lang}.json`;
}

// Resume evidence: artifacts on disk are the only store that survives the
// random-origin bench server (Cache API/localStorage are origin-scoped debt).
// Bulky text fields strip clean for the operator table — the disk keeps them.
function loadResumeRecords(results_dir, run_id, bench_id) {
  const prefix = `quality-${run_id}-${safeName(bench_id)}-`;
  let files;
  try {
    files = readdirSync(results_dir).filter((f) => f.startsWith(prefix) && f.endsWith(".json"));
  } catch {
    return [];
  }
  const records = [];
  for (const file of files) {
    try {
      const record = JSON.parse(readFileSync(join(results_dir, file), "utf8"));
      if (record.error != null) continue; // error artifacts never count as measured — they get retried
      records.push(record);
    } catch { /* corrupt artifact — retried as missing */ }
  }
  return records;
}

function stripForDisplay(record) {
  const copy = { ...record };
  delete copy.full_text;
  delete copy.stream_head;
  delete copy.thinking_text;
  delete copy.answer_text;
  if (copy.correction) {
    copy.correction = { ...copy.correction };
    delete copy.correction.full_text;
  }
  return copy;
}

export async function runQualityBattery({ page, server_port, results_dir, batch = 1 }) {
  const run_id = runIdFor(batch);
  mkdirSync(results_dir, { recursive: true });
  const all_records = [];
  const rep_paths = [];
  const batch_rows = MATRIX.filter((row) => row.batch === batch);
  // Batch-wide cumulative display: the operator tables survive per-row page
  // reloads because every row start re-seeds the page with everything measured
  // so far (spec gate: detail_rows == batch total at the end).
  const batch_display_records = [];

  for (const row of batch_rows) {
    const expected = expectedCells(row);
    const cells_total = {};
    for (const r of batch_rows) cells_total[r.bench_id] = expectedCells(r).length;

    // Resume: existing valid artifacts skip regeneration entirely.
    const resume = loadResumeRecords(results_dir, run_id, row.bench_id);
    const skip_cells = resume.map((r) => `${r.arm}|${r.lang}|${r.probe_id}|${r.rep}`);
    if (resume.length > 0) {
      console.log(`QUALITY RESUME: ${row.bench_id} — ${resume.length}/${expected.length} cells already measured, skipping regeneration`);
    }
    // Display seed: everything measured in this batch so far (prior rows plus
    // this row's resume) minus what fresh cells will replace by cell-key merge.
    const prior_keys = new Set(resume.map((r) => `${r.model}|${r.arm}|${r.lang}|${r.probe_id}|${r.rep}`));
    const display_seed = [
      ...batch_display_records.filter((r) => !prior_keys.has(`${r.model}|${r.arm}|${r.lang}|${r.probe_id}|${r.rep}`)),
      ...resume,
    ];

    await page.goto(`http://127.0.0.1:${server_port}/quality-page.html?run_id=${run_id}`);
    await page.evaluate(({ rowConfig, skip, resumeRecords, models, totals }) => {
      window.__startRow({ row: rowConfig, skip_cells: skip, resume_records: resumeRecords, models, cells_totals: totals });
    }, {
      rowConfig: {
        bench_id: row.bench_id,
        hf_id: row.hf_id,
        template_kwargs: row.template_kwargs,
        dialect: row.dialect,
        def_shape: row.def_shape,
        gen_overrides: row.gen_overrides,
        arms: row.arms,
      },
      skip: skip_cells,
      resumeRecords: display_seed.map(stripForDisplay),
      models: batch_rows.map((r) => r.bench_id),
      totals: cells_total,
    });

    // Progress-driven wait: completion counter advances on every measured or
    // skipped cell; failure/timeout terminate the row.
    let terminal_error = null;
    let last_progress = -1;
    let last_progress_at = Date.now();
    const start_at = Date.now();
    for (;;) {
      const state = await page.evaluate(() => ({
        progress: window.__qualityProgress ?? 0,
        total: window.__qualityTotal ?? 0,
        done: !!window.__qualityDone,
        error: window.__qualityError,
      })).catch(() => ({ progress: -2, total: 0, done: false, error: "page evaluate failed" }));
      if (state.error && state.progress !== -2) { terminal_error = state.error; break; }
      if (state.error === "page evaluate failed") { terminal_error = state.error; break; }
      if (state.progress > last_progress) {
        last_progress = state.progress;
        last_progress_at = Date.now();
      }
      if (state.done && state.progress >= state.total && state.total > 0) break;
      const budget = qualityWatchdogBudgetMs(Math.max(state.progress, 0));
      if (Date.now() - last_progress_at > budget) {
        terminal_error = `quality row stalled — no cell progress for ${Math.round((Date.now() - last_progress_at) / 1000)}s (progress ${last_progress}/${state.total})`;
        break;
      }
      if (Date.now() - start_at > FIRST_CELL_TIMEOUT_MS + expected.length * CELL_TIMEOUT_MS) {
        terminal_error = "quality row exceeded the absolute row budget";
        break;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }

    const measured = await page.evaluate(() => window.__qualityResults ?? []).catch(() => []);
    const generation_config = { ...GENERATION_CONFIG, ...(row.gen_overrides ?? {}) };
    const model_records = [];
    for (const cell of expected) {
      const fresh = measured.find((r) =>
        r.probe_id === cell.probe.id && r.rep === cell.rep && r.arm === cell.arm && r.lang === cell.lang,
      );
      const resumed = resume.find((r) =>
        r.probe_id === cell.probe.id && r.rep === cell.rep && r.arm === cell.arm && r.lang === cell.lang,
      );
      const source = fresh ?? resumed;
      const record = source ?? buildErrorRecord({
        model: row.bench_id,
        probe_id: cell.probe.id,
        rep: cell.rep,
        arm: cell.arm,
        parse_dialect: cell.arm === "N" ? row.dialect : null,
        lang: cell.lang,
        gen_overrides: row.gen_overrides ?? {},
        generation_config,
        error: terminal_error ?? "quality runner produced no record for this cell",
      });
      const stamped = {
        artifact_type: "quality_battery_rep",
        run_id,
        measured_at: source?.measured_at ?? new Date().toISOString(),
        probe_key: cell.probe.key,
        ...record,
        model: row.bench_id,
        arm: cell.arm,
        lang: cell.lang,
      };
      model_records.push(stamped);
      all_records.push(stamped);
      // Accumulate the batch-wide display truth — error rows are terminal
      // evidence and must stay visible to the operator (spec: detail_rows ==
      // batch total, zero-tolerance gate decides pass/fail separately).
      batch_display_records.push(stamped);
    }

    // Persist only freshly measured cells — resume artifacts already exist.
    for (const record of model_records) {
      const file = join(results_dir, artifactName(run_id, record));
      const is_fresh = measured.some((r) =>
        r.probe_id === record.probe_id && r.rep === record.rep && r.arm === record.arm && r.lang === record.lang,
      );
      const is_error_fill = record.error != null;
      if (is_fresh || is_error_fill) {
        writeFileSync(file, JSON.stringify(record, null, 2));
      }
      rep_paths.push(file);
    }
    const q1line = row.arms.flatMap((arm) => QUALITY_LANGS.map((lang) => {
      const q1 = model_records.filter((r) => r.probe_id === "Q1" && r.arm === arm && r.lang === lang);
      return `${arm}-${lang} Q1 ${q1.filter((r) => r.pass).length}/${q1.length}`;
    })).join(" · ");
    console.log(`QUALITY MODEL: ${row.bench_id} → ${q1line}, records=${model_records.length}${terminal_error ? `, error=${terminal_error}` : ""}`);
  }

  const summary_body = summarizeQualityResults(all_records);
  const summary = {
    artifact_type: "quality_battery_summary",
    run_id,
    measured_at: new Date().toISOString(),
    reps: REPS,
    arms: ["N", "R", "C"],
    languages: QUALITY_LANGS,
    models: batch_rows.map((r) => r.bench_id),
    probes: QUALITY_PROBES.map((p) => ({ id: p.id, key: p.key, user_it: p.user_it, user_en: p.user_en })),
    records_count: all_records.length,
    ...summary_body,
  };
  const summary_path = join(results_dir, `quality-summary-${run_id}.json`);
  writeFileSync(summary_path, JSON.stringify(summary, null, 2));
  const operator_table = await page.evaluate(() => window.__qualityOperatorTable ?? {
    progress_rows: 0,
    progress_models: [],
    detail_rows: 0,
    detail_models: [],
    progress_columns: [],
    detail_columns: [],
  }).catch(() => ({
    progress_rows: 0,
    progress_models: [],
    detail_rows: 0,
    detail_models: [],
    progress_columns: [],
    detail_columns: [],
  }));
  const screenshot_path = join(results_dir, `quality-final-${run_id}.png`);
  await page.screenshot({ path: screenshot_path, fullPage: true }).catch(() => {});
  console.log(`QUALITY SUMMARY: q1_min_viable=${summary.q1_min_viable_models.join(", ") || "none"} → ${summary_path}`);

  return {
    records: all_records,
    summary,
    artifact_paths: { rep_paths, summary_path, screenshot_path },
    operator_table,
  };
}
