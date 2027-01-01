/**
 * Reachability probe for E2E preconditions — retry-budget contract.
 *
 * A dev server that has just been (re)started is legitimately unavailable
 * for a short window: vite is still binding its listener or answering
 * inside the cold-transform window. The probe therefore retries within a
 * budget instead of aborting the whole run on the first attempt — the
 * first `pnpm test:e2e` after a cold restart passes unassisted.
 *
 * A genuinely down stack still fails with the SAME documented dev-server
 * error — the budget delays the failure, it never hides it.
 */
import { createLogger } from '../../lib/observability/logger';
import { edgeFetch } from './edge';

const logger = createLogger('reachable');

export interface ReachableOptions {
  /** total time the probe tolerates unavailability before failing */
  budgetMs?: number;
  /** pause between attempts */
  intervalMs?: number;
  /** extra headers — the lane-edge geometry carries an explicit Host rule */
  headers?: Record<string, string>;
}

const DEFAULT_BUDGET_MS = 60_000; // prova del 9 evidence 2026-12-05: semi-warm window already 29s — 30s was nearly exhausted
const DEFAULT_INTERVAL_MS = 1_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function assertReachable(url: string, label: string, options: ReachableOptions = {}): Promise<void> {
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const deadline = Date.now() + budgetMs;
  let lastError: unknown;
  for (;;) {
    try {
      const res = await edgeFetch(url, { headers: options.headers });
      if (res.status < 500) {
        logger.info(`[globalSetup] ${label} reachable (${res.status}).`);
        return;
      }
      // 5xx is also a failure for a dev server health check.
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    if (Date.now() + intervalMs > deadline) break;
    await sleep(intervalMs);
  }
  throw new Error(
    `[globalSetup] ${label} not reachable at ${url}: ${lastError}. Per .devin/rules/dev-server.md, the E2E tests do NOT start dev servers — start the stack manually before running E2E.`,
    { cause: lastError },
  );
}
