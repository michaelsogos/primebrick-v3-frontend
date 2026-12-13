/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/** Node runner for the quality battery: browser orchestration + artifact persistence. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MATRIX } from "./matrix.mjs";
import {
  DIALECT_MODES,
  GENERATION_CONFIG,
  QUALITY_LANGS,
  QUALITY_PROBES,
  REPS,
  buildErrorRecord,
  summarizeQualityResults,
} from "./quality-battery.mjs";

const FIRST_CELL_TIMEOUT_MS = 25 * 60 * 1000; // declared: first load may stream multi-GB model artifacts
const CELL_TIMEOUT_MS = 6 * 60 * 1000; // declared: one bounded cell — first generation (150s cap) + optional Part Q correction turn (150s cap) + margin

function safeName(value) {
  return value.replace(/[^a-z0-9]+/gi, "_");
}

async function waitRowOrFailure(page, model, index, timeout) {
  const row_wait = page.locator(`[data-quality-row='${safeName(model)}-${index}']`)
    .waitFor({ state: "visible", timeout }).then(() => "row", () => null);
  const failed_wait = page.locator("[data-bench='failed']")
    .waitFor({ state: "visible", timeout }).then(() => "failed", () => null);
  const timeout_wait = new Promise((resolve) => setTimeout(() => resolve("timeout"), timeout + 1000));
  return Promise.race([row_wait, failed_wait, timeout_wait]);
}

function expectedCells(model) {
  return DIALECT_MODES.flatMap((mode) =>
    QUALITY_LANGS.flatMap((lang) =>
      QUALITY_PROBES.flatMap((probe) =>
        Array.from({ length: REPS }, (_, i) => ({ probe, rep: i + 1, model, mode, lang })),
      ),
    ),
  );
}

export async function runQualityBattery({ page, server_port, results_dir }) {
  const run_id = String(Date.now());
  mkdirSync(results_dir, { recursive: true });
  const all_records = [];
  const rep_paths = [];
  const enabled = MATRIX.filter((m) => m.enabled !== false);

  for (const matrix_row of enabled) {
    const params = new URLSearchParams({
      model: matrix_row.id,
      dialect: matrix_row.dialect ?? "",
      def_shape: matrix_row.def_shape ?? "",
      run_id,
      models: JSON.stringify(enabled.map((m) => m.id)),
    });
    if (matrix_row.template_kwargs) params.set("tkw", JSON.stringify(matrix_row.template_kwargs));
    if (matrix_row.gen_overrides) params.set("govr", JSON.stringify(matrix_row.gen_overrides));
    await page.goto(`http://127.0.0.1:${server_port}/quality-page.html?${params.toString()}`);
    const expected = expectedCells(matrix_row.id);
    let terminal_error = null;

    for (let index = 0; index < expected.length; index += 1) {
      const outcome = await waitRowOrFailure(page, matrix_row.id, index, index === 0 ? FIRST_CELL_TIMEOUT_MS : CELL_TIMEOUT_MS);
      if (outcome !== "row") {
        terminal_error = await page.evaluate(() => window.__qualityError) ?? `quality cell ${index} outcome=${outcome}`;
        break;
      }
    }

    if (!terminal_error) {
      await page.locator("[data-bench='quality-done']").waitFor({ state: "visible", timeout: 5000 }).catch(() => null);
    }
    const measured = await page.evaluate(() => window.__qualityResults ?? []);
    const model_records = [];
    const generation_config = { ...GENERATION_CONFIG, ...(matrix_row.gen_overrides ?? {}) };
    for (const cell of expected) {
      const found = measured.find((r) =>
        r.probe_id === cell.probe.id && r.rep === cell.rep && r.dialect_mode === cell.mode && r.lang === cell.lang,
      );
      const record = found ?? buildErrorRecord({
        model: cell.model,
        probe_id: cell.probe.id,
        rep: cell.rep,
        dialect_mode: cell.mode,
        parse_dialect: cell.mode === "native" ? matrix_row.dialect : null,
        lang: cell.lang,
        gen_overrides: matrix_row.gen_overrides ?? {},
        generation_config,
        error: terminal_error ?? "quality runner produced no record for this cell",
      });
      const stamped = {
        artifact_type: "quality_battery_rep",
        run_id,
        measured_at: new Date().toISOString(),
        probe_key: cell.probe.key,
        ...record,
      };
      model_records.push(stamped);
      all_records.push(stamped);
    }

    for (const record of model_records) {
      const file = join(
        results_dir,
        `quality-${run_id}-${safeName(record.model)}-${record.probe_id}-r${record.rep}-${record.dialect_mode ?? "foreign"}-${record.lang ?? "it"}.json`,
      );
      writeFileSync(file, JSON.stringify(record, null, 2));
      rep_paths.push(file);
    }
    const q1line = DIALECT_MODES.flatMap((mode) => QUALITY_LANGS.map((lang) => {
      const q1 = model_records.filter((r) => r.probe_id === "Q1" && r.dialect_mode === mode && r.lang === lang);
      return `${mode}-${lang} Q1 ${q1.filter((r) => r.pass).length}/${q1.length}`;
    })).join(" · ");
    console.log(`QUALITY MODEL: ${matrix_row.id} → ${q1line}, records=${model_records.length}${terminal_error ? `, error=${terminal_error}` : ""}`);
  }

  const summary_body = summarizeQualityResults(all_records);
  const summary = {
    artifact_type: "quality_battery_summary",
    run_id,
    measured_at: new Date().toISOString(),
    reps: REPS,
    dialect_modes: DIALECT_MODES,
    languages: QUALITY_LANGS,
    models: enabled.map((m) => m.id),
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
  });
  const screenshot_path = join(results_dir, `quality-final-${run_id}.png`);
  await page.screenshot({ path: screenshot_path, fullPage: true });
  console.log(`QUALITY SUMMARY: q1_min_viable=${summary.q1_min_viable_models.join(", ") || "none"} → ${summary_path}`);

  return {
    records: all_records,
    summary,
    artifact_paths: { rep_paths, summary_path, screenshot_path },
    operator_table,
  };
}
