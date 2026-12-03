/**
 * WAIT_BUDGET_MS — the single canonical wait budget for every e2e step.
 *
 * Doctrine: docs/ai/e2e-browser-session.md — "Determinism: evidence, not
 * sleeps. A wait needing >5s is a problem to diagnose, not to pad."
 *
 * NEVER write numeric timeout literals in specs — import this constant.
 * Copy-pasting it propagates the doctrine-correct value by construction;
 * a literal drifts. Long-poll phases that legitimately exceed the budget
 * are declared in .devin/check-standards.json allowPaths, never padded inline.
 */
export const WAIT_BUDGET_MS = 5_000;
