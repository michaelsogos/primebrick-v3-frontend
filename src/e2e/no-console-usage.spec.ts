/**
 * no-console enforcement — zero raw console.* in src, verified through the
 * canonical standards checker (never a reimplemented scan). RED at census
 * time (150 violations / 60 files, 2025-12-14); GREEN when the burn-down
 * completes and the rule is activated in .devin/check-standards.json.
 *
 * Static spec: no browser, no dev server — the checker IS the evidence.
 */

import { test, expect } from '@playwright/test';
import { execSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test.describe.configure({ mode: 'serial' });

test('no-console: zero raw console diagnostics in src', () => {
  let out = '';
  try {
    execSync('bun ../primebrick-v3-sdk/tools/check-standards.ts src --profile=fe', {
      cwd: FE_ROOT,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  } catch (err) {
    out = String((err as { stdout?: unknown }).stdout ?? '') + String((err as { stderr?: unknown }).stderr ?? '');
  }
  const violations = out.split('\n').filter((l) => l.includes('[no-console]'));
  expect(violations, `raw console.* violations remain:\n${violations.slice(0, 20).join('\n')}`).toHaveLength(0);
});
