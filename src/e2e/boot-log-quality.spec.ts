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
import { loginAsTestAdmin } from './helpers/admin-login';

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

/**
 * C — vite dep-optimizer reload contract.
 *
 * Lazy dependency discovery forces a re-bundle AND a mid-session page
 * reload (`optimized dependencies changed. reloading`) — measured in the
 * cold-boot census (plan ledger, 2026-12-05): 35 deps discovered in two
 * batches, the first at the very first page load. The canonical fix
 * (vite docs): pin every lazy dep in `optimizeDeps.include` so the scan
 * bundles everything in ONE pass at startup.
 *
 * Layer 1 — static: the include list must cover the census-harvested set.
 * When a NEW lazy dep enters the codebase, the runtime layer catches it on
 * cold-cache boots and the fix is one line in vite.config.ts.
 *
 * Layer 2 — runtime end-user: a real-browser crawl across the
 * representative areas must produce ZERO `dependencies optimized:` /
 * `reloading` lines in the log delta. On a warm cache this passes
 * trivially; on a cold cache it is the decisive regression signal.
 */
const CENSUS_LAZY_DEPS = [
  'html2pdf.js',
  '@codemirror/lang-json', '@codemirror/language', '@codemirror/lint',
  '@internationalized/date', '@lezer/highlight', '@lucide/svelte',
  '@zxcvbn-ts/core', '@zxcvbn-ts/language-common', '@zxcvbn-ts/language-en',
  'bits-ui', 'codemirror', 'croner', 'cronstrue/dist/cronstrue-i18n.js',
  'dompurify', 'esm-env', 'formsnap', 'json-bigint', 'runed', 'shiki',
  'svelte-sonner', 'svelte-toolbelt', 'tailwind-merge', 'tailwind-variants',
  'tailwindcss/colors', 'vscode-json-languageservice', 'vscode-languageserver-textdocument',
  '@eslint-community/regexpp', '@microsoft/fetch-event-source',
  'countries-list', 'countries-list/currencies', 'libphonenumber-js',
  'marked', 'mermaid', 'paneforge', 'svelte-motion',
];

const CRAWL_AREAS = [
  '/',
  '/crm/customers',
  '/system/settings/users',
  '/system/settings/translations',
  '/system/settings/migrations',
  '/system/settings/templates',
  '/system/settings/configurations',
  '/system/emailsender/templates',
  '/docs/',
];

const OPTIMIZER_SIGNATURES = ['dependencies optimized:', 'optimized dependencies changed'];

test('vite.config optimizeDeps.include covers the census-harvested lazy dep set', () => {
  const config = readFileSync(join(FE_ROOT, 'vite.config.ts'), 'utf8');
  // Line comments stripped first — apostrophes in prose ("vite's") would
  // otherwise pair-quote across the array and poison the extraction.
  const optimizeBlock = config.slice(config.indexOf('optimizeDeps')).replace(/\/\/[^\n]*/g, '');
  // Coverage contract, not form: a dep is covered when listed either plainly
  // ('croner' — fe-resolvable) or in vite's nested form for deps of the
  // source-consumed ui package ('@primebrick/ui > croner' — ui-only deps
  // don't exist at the FE root, measured rebundle 2026-12-05 00:41:58).
  const entries = [...optimizeBlock.matchAll(/'([^']+)'/g)].map((m) => {
    const raw = m[1];
    return raw.includes('>') ? raw.slice(raw.lastIndexOf('>') + 1).trim() : raw;
  });
  const missing = CENSUS_LAZY_DEPS.filter((dep) => !entries.includes(dep));
  expect(missing, `lazy deps missing from optimizeDeps.include:\n${missing.join('\n')}`).toHaveLength(0);
});

test('representative crawl produces zero dep-optimizer rebundle/reload lines', async ({ page }) => {
  test.setTimeout(300_000);
  const sizeBefore = statSync(LOG_PATH).size;

  await loginAsTestAdmin(page);
  for (const path of CRAWL_AREAS) {
    await page.goto(`${path}`, { waitUntil: 'domcontentloaded', timeout: WAIT_BUDGET_MS }).catch(() => undefined);
    await page.waitForTimeout(2_500);
  }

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
  const noiseLines = delta.split('\n').filter((l) => OPTIMIZER_SIGNATURES.some((s) => l.includes(s)));
  expect(noiseLines, `dep-optimizer rebundle/reload lines in log delta after crawl:\n${noiseLines.join('\n')}`).toHaveLength(0);

  // The crawl navigates real pages with real data — any unhandled client
  // error is an end-user crash surfacing in the canonical log. Zero is the
  // only acceptable count. (Surfaced 2026-12-05: fmtDuration bigint/number
  // arithmetic crash on /system/settings/migrations — wire integers are
  // bigint by ext-json construction, the number type declaration was a lie.)
  const crashLines = delta.split('\n').filter((l) => l.includes('[Unhandled error]'));
  expect(crashLines, `unhandled client errors in log delta after crawl:\n${crashLines.join('\n')}`).toHaveLength(0);
});
