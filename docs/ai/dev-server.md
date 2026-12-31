# Dev server & process lifecycle (agent-owned)

> Audience: AI agents and developers running this repo locally.
> `.devin/rules/dev-server.md` is a pointer to this page — this is the
> canonical text.

## Golden rules

1. **The agent owns the dev-server lifecycle** — start, stop, restart are
   autonomous operations, no ask-first (supersedes the old "user must
   confirm" policy).
2. **A process that is provably user-started is NEVER killed** without
   explicit user permission — and "not user-started" must be PROVEN
   empirically (see step 3), never assumed from "the port is busy" or
   "I didn't start it".
3. **Never duplicate, never migrate**: no second server on the same port,
   no "just use a different port". If the port is taken, resolve the owner.
4. **The stack must survive the turn**: BE, FE, job-handler and CRM stay
   running across agent turns — a service started inside an agent shell
   dies with the session, so services MUST be started **detached** via
   `primebrick-workspace/scripts/dev-stack.ps1` (delegates to
   `dev-stack.mjs` — genuinely idempotent: per-service state files in
   `temp/dev/<name>.json`, serialized lock, process-TREE kill via
   `taskkill /T`, `status`/`stop`/`restart`/`reap` subcommands;
   `reap` kills untracked primebrick dev processes — zombies — while a
   chain that reaches an IDE terminal is classified USER-STARTED and
   never touched. Logs to `temp/logs/` at the multi-repo checkout root
   (`D:\git\primebrick\temp\logs\` — NOT under primebrick-workspace). If a
   turn finds a service down, restart it detached — never leave the only
   copy of the stack inside an ephemeral shell.
5. **Releases and branch churn kill the stack — restart it after**:
   checkouts, merges and release flows rewrite source files under
   running `bun --hot`/tsx watchers; watch-mode services crash
   mid-operation and stay down (`dev-hot` prints "edit a file to
   restart" and respawns only on a *lib* `src/` change). After any
   release, merge or branch-close operation, re-run `dev-stack.ps1`
   and verify the stack ports answer — the stack MUST be alive when
   the turn ends.

## Default ports

| Service | Port | Start command |
|---------|------|---------------|
| This repo (Frontend) | 5173 | `pnpm run dev` |
| Backend | 3001 | `pnpm run dev` in `primebrick-be-v3` |
| job-handler | 3006 | `pnpm run dev` in `primebrick-us-v3/job-handler` |
| crm | 3007 | `pnpm run dev` in `primebrick-us-v3/crm` |
| (other microservices) | 3003–3005 | `bun --hot src/index.ts` in each `primebrick-us-v3/<service>` |

## Lane coherence — `PB_LANE` instance pinning (dev lanes only)

The gateway round-robins unpinned `/svc/*` traffic across ALL online
instances of a service (production semantics, correct). In a lane checkout
this makes the browser incoherent BY CONSTRUCTION: vite serves the lane's
NEW frontend while meta/rows can be answered by a shared/UAT instance
running older code — measured 2026-12-28 alternating row by row
(`LANE vecchio LANE vecchio …`).

The fix lives in `vite-plugin-lane-pin.ts` (wired in `vite.config.ts`):

- Active ONLY when `PB_LANE` is set — lane-local `.env.local` (gitignored
  via `*.local`), e.g. `PB_LANE=drivex`. Absent → fully inert, zero impact
  on any other checkout/CI/preview.
- Resolves ONLINE instances whose `base_url` contains the lane name from
  `public.service_registry` (docker-exec psql against
  `primebrick-postgres-18` — no credentials in code), cached 10 s.
- Injects `x-pb-instance-pin` on `/svc/<service>` requests ONLY for
  services with a lane instance online; everything else flows untouched.
- An explicit `x-pb-instance-pin` from the client ALWAYS wins — the pin
  doctrine is "never silently rerouted", probes are never overwritten.
- Diagnostic door: `GET /__lane-pin` → `{lane, pins, cache_age_ms}` — the
  injection is measurable end-to-end, never a matter of luck.
- Resolution failure degrades to unpinned (pre-existing behavior), never
  breaks the request.

**One-shot detached start** (idempotent — skips ports already listening):
`powershell -ExecutionPolicy Bypass -File primebrick-workspace/scripts/dev-stack.ps1`

## Launch context (Windows) — Git Bash chain REQUIRED

`dev-stack.ps1` MUST be launched from a shell chain that carries Git
`usr/bin` in PATH — agent exec shells (Git Bash) qualify, pure
PowerShell/cmd does NOT.

Why: headed windows pipe service output through `tee.exe` for raw UTF-8
logs. `tee.exe` exists ONLY in `C:\Program Files\Git\usr\bin`, which is in
neither the user nor the machine PATH. Git Bash prepends `/usr/bin` and
MSYS2 converts it for every Windows child process, so the chain
bash → powershell → node → cmd → service window inherits it.

Since 2026-11-27 `dev-stack.mjs` probes tee before any spawn (`ensureTee`:
PATH first, then the well-known Git path prepended to its own PATH so
every window inherits it) and fails fast with a clear error if neither
resolves — no more doomed windows. Failure mode being prevented: each
window dies instantly with "tee.exe non riconosciuto" then hangs at
Read-Host; dev-stack waits the full 30s port timeout per service — it
looks like a slow boot, it is instant death.

## Startup output observability (MANDATORY)

Never diagnose a service or watcher startup from the process/port alone. The
console output is primary evidence; the port is only the final consequence.

- For dev-stack-managed services, use the canonical log path printed in the
  dev-stack output or stored in `temp/dev/<service>.json` — never reconstruct
  or guess the path by hand.
- Immediately after every start/restart, inspect the canonical log with
  `node primebrick-workspace/scripts/dev-stack.mjs logs <service>`; use
  `--follow` in a background shell when boot output is still streaming.
  Read output in bounded ≤30s windows.
- Any fatal output — nonzero exit, `ELIFECYCLE`, failed type/lint/check gate,
  `Error:`, unhandled rejection — is a STOP anomaly. Never describe it as
  "booting", "slow", or "maybe not ready".
- Warnings are not automatically fatal, but they must be surfaced and triaged
  before proceeding; never silently ignore them.
- A missing/empty log, or no log growth for >30s while startup should be
  active, is itself an anomaly.
- `dev-stack` scans bytes appended after each start for fatal signatures and
  prints the excerpt inline. That mechanism is a floor, not permission to skip
  the manual log inspection above.

## Procedure — before starting or touching a server

1. **Check the port** (Windows):
   `netstat -ano | findstr "LISTENING" | findstr ":<port>"`
2. **Port free** → start the server yourself (background shell, keep the
   `shell_id`; if you started it only to verify something, stop it when done).
3. **Port busy** → identify the owner empirically:
   ```powershell
   Get-CimInstance Win32_Process -Filter 'ProcessId=<pid>' |
     Select-Object ProcessId, ParentProcessId, CommandLine | Format-List
   ```
   Then walk the **parent chain** — repeat the query on `ParentProcessId`
   until the root. Classify:
   - **User-started** — the chain reaches a terminal under the IDE
     (`Code.exe` / `Windsurf.exe` / `Devin.exe` → `conhost.exe` →
     `powershell`/`cmd`) or a user shell: **reuse the server** (HMR/watch
     already has the latest code). Do NOT kill it, do NOT duplicate it.
     If you need its stdout/stderr, check the IDE's open terminals; if you
     can't reach them, ASK for access to the running terminal — do not
     restart.
   - **Orphan** — the chain is broken or ends in a detached process with no
     live terminal ancestor (leftover agent shell, dead IDE session):
     agent-owned. You may kill it and restart on the SAME port.
4. **Wrong-app conflict** — the port is held by a process that is NOT this
   project: same owner test. User-started → ask which project owns the
   port; orphan → kill or escalate. Never silently steal a port.

## After dependency-graph changes

`pnpm install`, `workspace:*` relinks, or new vendored packages → delete
`node_modules/.vite` and restart the dev server. The optimizer cache does
NOT self-heal; stale-cache symptoms look like product bugs but are not.
Signature: `SyntaxError: ... does not provide an export named 'X'` in the
browser while `svelte-check`/`tsc` are green — verify by curling the served
`/@fs/` URL, not by trusting the checks.

Installs run at the **workspace root**, never inside a single repo dir
(every member must re-resolve consistently). `@primebrick/*` inter-repo
deps MUST be `workspace:*` — plain semver resolves from npm and silently
replaces the link with a stale published copy.

## Vendor-plane build gating

`pnpm run dev` runs `vendor/vendor-ensure.mjs` before `vite dev`: it
first applies ui's canonical `fix-vendor-depth.mjs` postbuild repair to
the generated `dist/` tree, then hashes the vendor build's real inputs
(vendor config + entries, ui's `vendor-map.json`, `package.json` +
`pnpm-lock.yaml`, and a relpath:size:mtime fingerprint of the `dist/`
trees of `@primebrick/ui` and `@primebrick/core` — the vendor build
resolves workspace packages through their dist) and **skips the ~20s
build when nothing changed** (~0.1s). The preflight is required because
at dev-server boot no ui watcher exists yet that can heal the watch-mode
postbuild race; a broken generated tree must never enter the vendor
build. The mechanism, outputs, and manifest handshake are untouched —
the stamp in `static/vendor/.stamp` only gates WHEN the build runs.

Force a full rebuild anytime with `pnpm vendor:build`. If the stamp
ever misfires (bundle stale while inputs look equal), that is a bug in
the input list — report it, and extend the hash inputs in
`vendor-ensure.mjs` rather than deleting the gate.

## Library src aliases (dev feedback loop)

`@primebrick/ui` and `@primebrick/core` are consumed from SOURCE in dev:
`vite.config.ts` aliases every package export subpath to the real file in
`../primebrick-v3-ui/src/lib` / `../primebrick-v3-core/src`, and
`optimizeDeps.exclude` keeps them out of prebundling. The feedback loop is
vite's native HMR on the aliased files — edit ui/core src and the running app
updates in place, with no rebuild chain, no spawned watchers and no optimizer
restarts. The prebundle + dist watch-chain architecture (2026-12-03) was
reverted: `svelte-package --watch` emitted broken intermediate vendor depth
directly into the consumed dist, and its initial rebuild burst at every boot
re-broke the tree exactly when the first SSR request arrived (measured
2026-12-04). There is no `watch` script in either lib — `dist/` is produced
only by full builds (`pnpm build` / install `prepare`), which always run
the postbuild chain.

What still consumes `dist/`: the vendor-plane build (remote-module chunks —
vendor-ensure applies ui's canonical depth fix before fingerprinting, so a
stale/broken tree never enters the bundle) and `svelte-check` types. Editing
ui/core implementation propagates by HMR; editing the TYPE surface requires a
lib `pnpm build` before the FE typecheck sees it. Never hand-edit `dist/`.

## Preview host (massive E2E) — test-stack

The production-like host for massive E2E validation is governed by
`primebrick-workspace/scripts/test-stack.mjs` — same guarantees as
dev-stack (state file, process-tree kill, no duplicates, headed window,
UTF-8 logs in `temp/logs/fe-preview.log`):

```bash
node primebrick-workspace/scripts/test-stack.mjs start --build   # build + serve dist on 4173
PLAYWRIGHT_BASE_URL=http://localhost:4173 npx playwright test --workers=4
node primebrick-workspace/scripts/test-stack.mjs stop
```

`preview.proxy` in `vite.config.ts` shares the dev `apiProxy` block, so
`/api`/`/svc` reach the backend exactly like in dev — dev (5173) and
preview (4173) coexist with zero interference (measured 200/200). WHEN
each environment applies — the binding doctrine — lives in
[`e2e-environments.md`](./e2e-environments.md). Note `prebuild` chains
`check:types` + `lint` + standards + stringify + extract-docs: the
preview/prod build proves everything dev proves, never less.

## E2E note

Playwright specs (`src/e2e/`) connect to an already-running stack —
`globalSetup` asserts reachability and aborts; the config deliberately has
no `webServer` block. Start the stack (this procedure), then run
`pnpm run test:e2e`. For the two-lane doctrine (dev-HMR for the TOC loop
only, preview for massive runs) see
[`e2e-environments.md`](./e2e-environments.md).
