#!/usr/bin/env node
/**
 * check-e2e-wait-budget — enforcement gate for the e2e doctrine budget.
 *
 * Rule (docs/ai/e2e-browser-session.md — "5 seconds is the expectation
 * budget"; "a generic timeout: 30000 is a violation"): a boot-gate wait
 * (`table` visibility, `entity-form-surface`, the sidebar hydration link)
 * must NEVER carry a literal timeout above the doctrine budget. Empirical
 * referee: src/e2e/boot-budget.spec.ts measured real boots at 1.5-2.3s —
 * the 30s literals were fear (13-20x real need), and the doc's answer to
 * cold-recompile is the warm rerun, never a longer timeout.
 *
 * Scope: boot-gate shapes ONLY. Other literal timeouts (execution/panel
 * waits) are debt census in ai-plans/bugfix-e2e-boot-gate-timeout-debt.md
 * (DEBT-1) — they need per-shape evidence, not a blanket ban.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const E2E_DIR = new URL("../src/e2e", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const BUDGET_MS = 5_000;
const BOOT_GATE_NEEDLES = ['locator("table")', "locator('table')", "entity-form-surface", 'a[href^="/system/"]'];
const TIMEOUT_RE = /timeout:\s*([0-9][0-9_]*)/g;


/** @type {Array<{file:string,line:number,ms:number,needle:string}>} */
const violations = [];

const specFiles = readdirSync(E2E_DIR).filter((f) => f.endsWith(".spec.ts"));
for (const entry of specFiles) {
  const file = join(E2E_DIR, entry);
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((lineText, idx) => {
    for (const match of lineText.matchAll(TIMEOUT_RE)) {
      const ms = Number(match[1].replace(/_/g, ""));
      if (ms <= BUDGET_MS) continue;
      // Same-line matching: every genuine boot-gate violation in the corpus
      // is single-line (`expect(...).toBeVisible({ timeout })`); a context
      // window false-positives on neighbouring non-boot waits (census
      // 2026-12-10 — e.g. popup `waitForEvent` sitting next to the table
      // gate). Known limitation: a hypothetical multiline boot-gate chain
      // would slip through — the doctrine doc remains the contract.
      const needle = BOOT_GATE_NEEDLES.find((n) => lineText.includes(n));
      if (needle) {
        violations.push({ file: entry, line: idx + 1, ms, needle });
      }
    }
  });
}

if (violations.length) {
  console.error(
    `check-e2e-wait-budget: ${violations.length} boot-gate timeout violation(s) — the doctrine budget is ${BUDGET_MS}ms`,
  );
  console.error(
    "  evidence: src/e2e/boot-budget.spec.ts measures real boots at 1.5-2.3s — literals above the budget hide problems (docs/ai/e2e-browser-session.md)",
  );
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  timeout: ${v.ms}  (boot-gate: ${v.needle})`);
  }
  process.exit(1);
}
console.log(`check-e2e-wait-budget: clean [${specFiles.length} spec files]`);
