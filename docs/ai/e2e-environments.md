# E2E environments — when dev-HMR, when preview (MANDATORY)

> Ratified by the user 2025-12-03. This is the binding doctrine for WHERE
> e2e specs run. It does not replace the other e2e docs — it governs the
> environment choice they all depend on.

## The two lanes

**Lane 1 — dev-HMR: the TOC loop only.**
Specs are written and driven RED→GREEN against the dev server (port 5173),
because only there do source edits reflect immediately.
Hard limits, by construction:
- single spec at a time, `--workers=1`, or a narrow subset — **max 10 tests
  in queue, one at a time**
- NEVER a massive batch: dev-HMR serves modules unbundled through a single
  pipeline; parallel load saturates it deterministically (measured: 10-11/20
  failures at workers=4 on heavy entity specs, independent of any fix —
  narrow imports, warmup, prebundling all failed to move it)

**Lane 2 — vite preview: massive verification.**
After the TOC loop is complete — specs must already exist and be green in
their lane-1 loop BEFORE any massive run; specs are never written while
verifying massively — the full/large suite runs against `vite preview`
serving the production-identical build. Measured proof of the lane split
(2025-12-03): the same heavy batch that failed 10-11/20 in dev-HMR at
workers=4 passed 18/20 in 1.1 minutes against preview at workers=4 —
the two residuals were unrelated to parallelism (env data, spec artifact).

## The build is the production build — with ALL checks

`vite preview` serves `pnpm build` output. The prebuild chain must carry
every check (lint, types, standards, stringify) — a preview run against a
build that skipped checks proves nothing. A stale build is a false result:
rebuild before massive runs (`test-stack start --build`).

## The test host is governed

`primebrick-workspace/scripts/test-stack.mjs` owns the preview lifecycle
(fe only — BE/microservices stay on dev-stack): state file, pid tree-kill,
no orphans, headed window, tee log — the same guarantees as dev-stack.
Never hand-start previews that die with the agent shell.
Tests target the preview through `PLAYWRIGHT_BASE_URL=http://localhost:4173`
(playwright.config.ts and global.setup.ts read it by construction).

## Domain notes (do not re-litigate)

- TRIGGER entities: "No results found" in the SENT view is normal — rows
  are absent or transient there, it is not an anomaly.
- dev and preview coexist: independent processes, independent ports,
  measured zero interference — the dev stack stays up while previews run.
