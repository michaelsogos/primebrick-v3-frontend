# Devin Rule: E2E Browser Session, Auth & Determinism

> Canonical body of `.devin/rules/e2e-browser-session.md` — the rule file is a pointer to this page.

## Trigger
- Applies whenever an AI agent writes or modifies E2E specs in `src/e2e/`
  that drive a real browser (Playwright), especially specs that need an
  authenticated session, WebGPU, or a warm Cache API (AI model files).

## Mandatory conventions

### Headed browser — ALWAYS, no exceptions
- Every Playwright E2E run MUST be headed — a visible browser window.
  Headless runs are forbidden: the suite's evidence model (observable
  mid-flight behavior, shared-session reuse) requires a real window, and
  an unobservable run hides the very problems the test exists to expose.
- Enforced by construction: `playwright.config.ts` sets `use.headless:
  false` for every project. Do NOT pass `--headless`, do NOT set
  `headless: true` in specs or helpers, and NEVER add a `CI → headless`
  env carve-out — the rule has no exceptions.
- Specs attaching to the shared Edge session (CDP :9333 or
  `launchPersistentContext(E2E_PROFILE, { headless: false })`) are
  already compliant — that session is a real window by design.

### Final specs only — no temporary probes
- E2E specs are deliverables, not scratchpads. The FIRST spec written
  for a behavior must be the FINAL persistent spec in its canonical
  location (`src/e2e/<feature>.spec.ts`), obeying every convention in
  this doc — then refined incrementally as evidence arrives.
- NEVER write a throwaway probe spec and delete it after it passes.
  A deleted probe deletes its own proof: the behavior it verified is
  unverified the moment the file is gone, and the real spec must then
  be written a second time. Write it once, write it right, keep it.
- Exploratory checks run INSIDE the final spec while it is being
  developed — assertions sharpen as you learn; the file never starts
  disposable.
- Any behavior only ever verified by a since-deleted temporary probe
  counts as UNVERIFIED until a persistent spec covers it.

### Browser session — reuse over relaunch
- Attach to the shared Edge debug session via `chromium.connectOverCDP(
  "http://127.0.0.1:9333")` first; only launch `launchPersistentContext(
  E2E_PROFILE, { channel: "msedge", headless: false, args: [
  "--remote-debugging-port=9333"] })` when nothing listens.
- `E2E_PROFILE = D:\git\primebrick\temp\pw-edge-profile` — a Playwright-owned
  Edge profile. NEVER the user's real profile. It persists the Cache API so
  downloaded AI models survive across runs (Transformers.js commits a cache
  entry only for COMPLETE files — a mid-file interruption restarts that file).
- NEVER close the browser/context in the spec — the session is deliberately
  left alive for observation and reuse by the next spec.

### Auth — endpoint, not URL
- Gate on `GET /api/v1/auth/me` via `page.evaluate(fetch)` — the SPA renders
  the form shell even with an expired session (401), so URL/DOM checks lie.
- On 401: navigate to `/login` and treat it as a state machine — the login
  page auto-attempts a session refresh before showing the form; poll for the
  form (`login-username-input`) OR a redirect, submit the E2E test actor
  credentials (`E2E_ADMIN_USERNAME`/`E2E_ADMIN_PASSWORD` from
  `helpers/admin-login.ts`), then re-verify `/api/v1/auth/me`.
  NEVER use the dev bootstrap `admin` user — tests authenticate as the
  ephemeral ad-hoc E2E actors minted per run by `global.setup.ts`
  (`e2e_test_admin` / `e2e_test_user`, destroyed at teardown) only.
- `beforeAll`: `deleteMfaFactorsByUsername(E2E_ADMIN_USERNAME)` +
  `setAuthMethodEnforcerDismissed(E2E_ADMIN_USERNAME, true)` via
  `helpers/db.ts` so the login cannot stall on an MFA challenge. Both helpers
  REFUSE to run against the dev `admin` user — its credentials/MFA state are
  not test data and must never be destroyed/recreated by tests.

### Locale — pin before first load
- `sessionStorage["pb.lang"] = "it-IT"` then reload once if it differed.
- A `UiLang` listed in `UI_LANGS`/`LangSelect` MUST have a dictionary in the
  BE translations tables — `normalizeLang` exact-matches listed tags and only
  falls back to the primary subtag (`en`→`en-GB`) for UNLISTED tags, so a
  listed language without dicts renders raw `system.*` keys everywhere.
- NEVER scan all DOM text for raw `system.*` keys: user-entered values (e.g.
  `label_key` fields) legitimately contain them.

### Determinism — evidence, not sleeps
- **5 seconds is the expectation budget.** Every wait polls DOM evidence in
  a ≤5s slot (`locator.waitFor({ state: "visible", timeout: 5000 })`). If the
  expected state does not appear within 5s it is a PROBLEM, not a slow
  system — nothing in the app legitimately takes longer than 5s per step.
  Diagnose, fix, proceed. "Long-running" waits do not exist.
- **The ONLY exception is a DECLARED long-polling phase** — a wait that is
  explicitly named and budgeted in the test (e.g. the AI model download:
  `loading_*` phases get an 8-minute budget in 5s slots because multi-GB
  model files legitimately stream). Declared, never assumed: a generic
  `timeout: 30000` is a violation — it hides problems instead of
  surfacing them.
- The same bound applies to the AGENT observing a run: read shell output in
  ≤30s windows (`get_output` timeout ≤30s), never multi-minute blocking
  reads — a test that is silent for >30s is already telling you something.
- FE dev binds **`::1` (IPv6) only** — `curl http://127.0.0.1:5173` returns
  000 even when the server is healthy. Probe `http://localhost:5173` (or
  `http://[::1]:5173`). `PLAYWRIGHT_BASE_URL` already uses `localhost`.
- Hydration gate: wait for a sidebar nav link (`a[href^="/system/"]`) —
  rendered only after `onMount` + module-nav fetch. Clicking SSR DOM hits
  dead (unhydrated) handlers. If a click may have raced hydration, retry the
  click inside the poll until the expected element mounts.
- The assistant sheet MUST be proven mounted (`*-panel` testid) BEFORE any
  `data-ai-phase` wait — never wait for a model that cannot load because the
  sheet never opened.
- Model load: `loading_*` phases get an 8-minute budget (5s slots); any other
  phase unchanged for 30s = fail fast. `webgpu_required`/`error` fail
  immediately.
- `page.goto()` to the SAME URL aborts (ERR_ABORTED) or stalls on a reused
  tab — navigate only when the current URL differs.
- Nav/group locators must be scoped to `[data-sidebar="content"]` and must
  exclude elements carrying `title` (org/module switchers) — a loose
  `button[aria-expanded]` selector also matches in-page disclosures and
  hijacks clicks.
- If in-page `fetch()` hangs while `curl` succeeds, the browser instance's
  connection pool is wedged (stalled streams from killed runs) — close the
  E2E Edge instance and relaunch; do not add retries.

### Multi-session matrix — TAB vs TAB / BROWSER vs BROWSER

Multi-user, multi-session, and presence/concurrency tests pick ONE of two
session shapes — the shape is part of the product contract under test:

| Shape | How | Isolation | Use when |
|---|---|---|---|
| **TAB vs TAB** | `browser.newContext()` × N on the SAME Playwright browser | Separate cookie jars & sessionStorage per context — same browser engine, same machine clock | Most collaboration tests: presence on one record, merge/conflict choreography, "you — other tab" |
| **BROWSER vs BROWSER** | Two real browser binaries: shared Edge via `getSharedContext()` (CDP :9333) OR `chromium.launch({ channel: "msedge" })`, plus Playwright `chromium.launch()`, plus Opera GX via `chromium.launch({ executablePath: "C:\\Users\\Micha\\AppData\\Local\\Programs\\Opera GX\\opera.exe" })` | Different engines/processes — real cross-browser divergence, separate storage and network stacks | Cross-browser presence, optimistic concurrency (same record, simultaneous conflicting writes from truly independent clients), anything where "it works in one engine" is not enough |

- The shared Edge session (CDP :9333) MUST NOT be used as the SECOND browser
  in TAB-vs-TAB contexts — its single context cannot hold two isolated
  sessions; use it as one SIDE of a BROWSER-vs-BROWSER pair instead.
- Opera GX is Chromium-based → `chromium.launch({ executablePath })` works;
  do not kill it mid-run and do not close a shared instance.
- Cases that REQUIRE BROWSER-vs-BROWSER (never TAB-vs-TAB): optimistic
  concurrency (two truly independent writers racing one record) and the
  future many→one→many presence model for `/list` pages.
- `browser.newContext()` (not the shared Edge session) is the sanctioned
  exception for multi-session specs — two isolated cookie jars cannot live
  in one context.

### Assertions of completeness
- When a UI renders a data-driven set (nav links, explorer topics), assert
  BOTH directions: missing (expected but not rendered) AND exceeding
  (rendered but not expected). Compute the expected set from the app's own
  source of truth — fetch the same API the app uses, or `await import(
  "/src/lib/...")` inside `page.evaluate` (Vite dev serves the real modules).

### Persistence of test evidence
- `ai_models.test_scores` cases live under `*_test_score` keys with canonical
  `turns[]`; aggregates (quality/speed/score/rank) are computed at READ time —
  never persist precomputed score fields.
- One case may collect turns from MULTIPLE specs/sessions: each spec owns a
  `phase` (e.g. `conversation`, `navigation`), starts a clean chat via the
  `{prefix}-new-session` CTA, and merges through
  `mergeTestScoreTurns(model_id, caseKey, phase, turns)` in
  `src/e2e/helpers/test-scores.ts` — which replaces same-phase turns,
  preserves the rest, and recomputes rank. Never write a whole case
  destructively when another phase's turns exist.

## Reference
- Full doc + pitfalls: `docs/ai/e2e-browser-session.md`
- Reference specs: `src/e2e/ai-json-schema-quality.spec.ts`,
  `src/e2e/ai-json-schema-navigation.spec.ts`, `src/e2e/auth-mfa.spec.ts`
- Testid convention: `.devin/rules/e2e-testid-convention.md`

## Enforcement
- AI agent MUST run E2E specs headed (visible browser window) — headless
  runs are a rule violation, always, on every project.
- AI agent MUST write final persistent E2E specs from the first run —
  temporary probe specs destined for deletion are forbidden.
- AI agent MUST NOT add `sleep`/`waitForTimeout` outside the 5s poll slots.
- AI agent MUST NOT modify production components to make a test pass — fix
  the test against the existing DOM contract.
- AI agent MUST report the actual DOM/state in failures (bounded, fail-fast).

## Environment confounds — never judge a cold run

- Vite invalidates the module graph on every source edit. A spec run
  launched right after edits measures COMPILATION (login-input 5s
  timeouts, 10-20s per test), not the product. The control is always
  a warm rerun: same command, same stack, second execution.
- Git-checkout bisecting does NOT work against the dev server: vite
  serves the working tree — a detached checkout rewrites every module
  and the recompile storm confounds the evidence. Instrument inside
  the final spec instead (exploratory diagnostics are sanctioned by
  the workflow), never scratch files.
- Symptom signature of the confound: tests fail at
  `login-username-input` visibility — the login boot itself is fine;
  the bundle is simply not ready yet.
