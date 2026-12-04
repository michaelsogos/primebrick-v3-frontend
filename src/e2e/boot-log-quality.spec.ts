/**
 * Boot log quality — the end-user startup surface contract.
 *
 * Probing `/` and `/login` on the live dev stack must NOT produce noise in
 * the canonical FE log: no SvelteKit eager-SSR-fetch warning, no session
 * diagnostics emitted server-side (a server render can never hold a browser
 * session — those lines are noise by construction), no token-refresh errors
 * for anonymous visitors.
 *
 * Evidence model: snapshot the canonical log size, probe, read the delta.
 * Requires the governed dev stack running (dev-stack doctrine — the stack
 * is persistent, never a spec-owned boot).
 */

import { test, expect } from '@playwright/test';
import { readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WAIT_BUDGET_MS } from './helpers/wait-budget';

const FE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOG_PATH = join(FE_ROOT, '..', 'temp', 'logs', 'fe.log');
const BASE = 'http://127.0.0.1:5173';

const NOISE_SIGNATURES = [
  'eagerly during server-side rendering',
  'No local session',
  '[Token Refresh]',
];

test.describe.configure({ mode: 'serial' });

test('startup probes produce zero session/SSR noise in canonical log', async ({ request }) => {
  const sizeBefore = statSync(LOG_PATH).size;

  for (const path of ['/', '/login']) {
    const res = await request.get(`${BASE}${path}`, { timeout: WAIT_BUDGET_MS });
    expect(res.status(), `probe ${path}`).toBe(200);
  }

  // SSR writes complete before the HTTP response, but the tee pipe delivering
  // them to the log file lags asynchronously. Reading too early could miss
  // noise that is still in flight — so first wait for pipe quiescence (file
  // size stable across two consecutive reads), then evaluate once.
  let lastSize = -1;
  await expect
    .poll(
      () => {
        const size = statSync(LOG_PATH).size;
        const stable = size === lastSize;
        lastSize = size;
        return stable;
      },
      { timeout: WAIT_BUDGET_MS, intervals: [500, 500, 500, 500] },
    )
    .toBe(true);

  const delta = readFileSync(LOG_PATH).subarray(sizeBefore).toString('utf8');
  const noiseLines = delta.split('\n').filter((l) => NOISE_SIGNATURES.some((s) => l.includes(s)));
  expect(noiseLines, `noise signatures in log delta after probes:\n${noiseLines.join('\n')}`).toHaveLength(0);
});

/**
 * B1 — the CLIENT-side boot contract. A real anonymous browser visiting
 * `/login` runs bootSessionCheck → one refresh probe (mandatory: the
 * HttpOnly cookie is invisible to JS). For the anonymous majority the probe
 * fails with REFRESH_TOKEN_MISSING — an EXPECTED state transition, not an
 * error. The contract end-user: zero error noise mirrored into the log,
 * zero duplicate renderings of the same failure.
 *
 * Completion evidence: `login-username-input` becomes visible only when
 * bootState reaches 'form' — i.e. after the refresh cycle has fully settled.
 */
test('anonymous browser boot of /login produces zero console noise in canonical log', async ({ page }) => {
  const sizeBefore = statSync(LOG_PATH).size;

  await page.goto(`${BASE}/login`, { timeout: WAIT_BUDGET_MS });
  await expect(page.getByTestId('login-username-input')).toBeVisible({ timeout: WAIT_BUDGET_MS });

  let lastSize = -1;
  await expect
    .poll(
      () => {
        const size = statSync(LOG_PATH).size;
        const stable = size === lastSize;
        lastSize = size;
        return stable;
      },
      { timeout: WAIT_BUDGET_MS, intervals: [500, 500, 500, 500] },
    )
    .toBe(true);

  const delta = readFileSync(LOG_PATH).subarray(sizeBefore).toString('utf8');
  const noiseLines = delta.split('\n').filter((l) => NOISE_SIGNATURES.some((s) => l.includes(s)));
  expect(noiseLines, `noise signatures in log delta after anonymous browser boot:\n${noiseLines.join('\n')}`).toHaveLength(0);
});
