# primebrick-fe-v3 — dev shape, copia dottrinale del template website
# (arch-dynamic-port-fabric.md — ratifiche utente 2026-12-29 sera: il frontend
# si sviluppa in container come i brick, la macchina non avvia nulla mai piu').
#
# Why a container at all — stesse misure del website (probe ledger
# infra-website-docker-dev 2026-12-20, stessa famiglia vite):
#  - the vite deps-cache corruption ("zombie state") is a Windows file-locking
#    race (vitejs/vite#22432, open upstream) — inside Linux the causal chain
#    does not exist physically; node_modules lives in a Linux-native named
#    volume shadowing the host tree, never consumed;
#  - fs events do not cross the Windows→Linux bind mount — vite watches with
#    usePolling when PRIMEBRICK_CONTAINER_DEV=1 (vite.config.ts), the same
#    mechanism the bricks' dev-watch uses (poll 500ms, measured);
#  - port collisions die by construction: the container has its own network
#    namespace, vite listens on 5173 internally in every lane at once, and
#    nothing is ever published on the host — traefik reaches it inside
#    primebrick-infra-net by the container name.
#
# Build (context = this directory — sources arrive as the live bind mount
# at runtime, nothing is copied in):
#   docker build --target dev -t primebrick-fe:dev primebrick-fe-v3

# base — node 24 on glibc + the exact pnpm the platform pins (same as the
# website template: baked at build time, never paid at every boot).
# PLUS bun 1.5.0 copied binary-identical from the fleet's own image: the
# governed gate chain invokes bun (check:standards / check:stringify run the
# sdk tools as TypeScript directly — measured 2026-12-29, `bun: not found`
# killed the first boot). vite itself keeps running on node.
FROM node:24-bookworm-slim AS base
COPY --from=oven/bun:1.5.0-debian@sha256:5093ee12bc622d7a9bff71ead39a6f248e68d4161646ed6a208daa9464464709 /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@9.15.9

# ═══════════════════════════════════════════════════════════════════════
# dev — the only development shape. Boot through the lane compose
# (infra/docker-compose.fe-lane.yml), never raw docker run: the compose owns
# the bind mount, the node_modules shadow volume, the pnpm store volume and
# the env contract.
# ═══════════════════════════════════════════════════════════════════════
FROM base AS dev

EXPOSE 5173

# Constant of the dev shape: the polling watcher is mandatory inside the
# container (fs events die at the virtiofs boundary — measured). Read by
# vite.config.ts; unset on the host, where native events stay.
ENV PRIMEBRICK_CONTAINER_DEV=1
# The virtiofs path of the lane tree INSIDE the container — injected at run
# time, derived mechanically from the lane location (never hardcoded: every
# lane lives elsewhere by design). Booting without it is a loud failure.
ENV WORKSPACE_ROOT_IN_CONTAINER=""

# Boot chain, in order — measured against the monorepo topology (probe
# fe-probe 2026-12-29): this repo is a pnpm-workspace MEMBER, its install
# is governed by the workspace root lockfile (`primebrick-workspace/
# pnpm-lock.yaml`); the repo-local pnpm-lock.yaml is a legacy artifact,
# stale and never consumed by the host workflow either.
#  1. loud-fail without the injected root — never a silent misconfigured run
#  2. install from the WORKSPACE ROOT, filtered to the import closure
#     (frontend → @primebrick/ui → @primebrick/core → @primebrick/decimal —
#     "Scope: 4 of 20" measured): `--frozen-lockfile` keeps the install
#     byte-honest to the workspace lockfile, `CI=true` suppresses the
#     interactive reinstall prompt. Everything lands in the shadow VOLUMES
#     (root + each member node_modules — Linux-native), never in the host
#     tree: host stays pure-Windows, never consumed.
#  3. pnpm run predev — the governed gate chain, identical to the host
#     workflow (i18n fallback, typecheck, standards, stringify, lint)
#  4. vendor-ensure — the dev script's own bootstrap step
#  5. exec vite directly — node becomes pid 1, SIGTERM reaches it on
#     docker stop. Host binding and polling watcher are config-owned
#     (vite.config.ts reads PRIMEBRICK_CONTAINER_DEV) — one source of truth.
CMD ["sh", "-c", "test -n \"$WORKSPACE_ROOT_IN_CONTAINER\" || { echo 'dev: WORKSPACE_ROOT_IN_CONTAINER unset — boot through the lane compose, never raw docker run' >&2; exit 2; }; cd \"$WORKSPACE_ROOT_IN_CONTAINER/primebrick-workspace\" && CI=true pnpm install --frozen-lockfile --filter 'frontend...' && cd \"$WORKSPACE_ROOT_IN_CONTAINER/primebrick-fe-v3\" && pnpm run predev && node vendor/vendor-ensure.mjs && exec node node_modules/vite/bin/vite.js dev"]

# ═══════════════════════════════════════════════════════════════════════
# uat — the production shape (prime-hosting UAT, user-ratified design
# 2026-12-31: ONE frontend container named `webapp` under group
# prime-hosting, edge-routed as uat.localhost, never a published port).
# Unlike dev, sources are COPYed in — the artifact is self-contained and
# reproducible, never a bind mount. The machinery (`dev-stack hosting uat`)
# assembles the context from the machine checkouts: workspace files with a
# TRIMMED member list (measured 2026-12-31: --frozen-lockfile tolerates
# absent importers) + full sources of the frontend import closure only
# (frontend → @primebrick/ui → @primebrick/core → @primebrick/decimal).
# Build:
#   docker build --target uat -t primebrick-fe:uat <assembled-context>
# ═══════════════════════════════════════════════════════════════════════
FROM base AS uat-build
WORKDIR /lane
# store-dir cure for the build layer: the workspace .npmrc carries a
# windows-shaped store-dir that linux reads as RELATIVE — env precedence
# wins over the project npmrc, same mechanism as the dev shape (measured).
ENV npm_config_store_dir=/pnpm-store
COPY . .
# Two RUN layers on purpose: install is cacheable across source edits (it
# invalidates only when lockfile/manifests change), the build reruns.
#
# Why NO prebuild gate chain here — measured, not negotiated (2027-01-01):
# the gates' honesty is already enforced on the SAME content upstream (lane
# typecheck/lint/standards green before the merge — the image compiles
# exactly that gated photocopy, same as the bricks compile their service
# without re-litigating checks). Re-running them inside the image build
# killed the host: lint alone allocates up to 8GB heap, the chain+install+
# vite peak against 2GB-free host RAM wedged the docker daemon solid
# (measured forensically: build healthy at 382s into vite emission, then
# memory starvation — backend 154 CPU-minutes spinning, host RAM 2/31GB).
# PUBLIC_API_ORIGIN is baked for SSR fetches only — in the browser every API
# call stays a relative same-origin path and the EDGE routes /api to the
# fleet gateway; the baked value satisfies the hooks.server.ts boot-time
# validation and serves the in-container SSR/health paths.
RUN cd primebrick-workspace && CI=true pnpm install --frozen-lockfile --filter 'frontend...'
RUN cd primebrick-fe-v3 && PUBLIC_API_ORIGIN=http://lancelot:3001 pnpm vendor:build \
    && PUBLIC_API_ORIGIN=http://lancelot:3001 pnpm vite build

# uat v1 is the FAT in-place form — measured 2027-01-01: adapter-node does
# NOT bundle node_modules deps (json-bigint crash ERR_MODULE_NOT_FOUND in
# the lean two-stage form). The server runs where the workspace closure
# lives, node resolution walks up to the member node_modules exactly like
# the dev shape. DEBT ledgered: the lean form is pnpm deploy (self-contained
# prod deployment) — the fat image costs disk, never correctness.
FROM uat-build AS uat
WORKDIR /lane/primebrick-fe-v3
ENV NODE_ENV=production
# adapter-node contract: HOST/PORT env drive the listener. 0.0.0.0 is
# mandatory — traefik reaches the container inside primebrick-infra-net.
ENV HOST=0.0.0.0
ENV PORT=3000
# API_ORIGIN is runtime dynamic-private env for the hooks.server.ts /api
# proxy fallback — the fleet gateway by container name. The edge normally
# routes /api before it ever reaches this server; the hook is the same
# behavior the dev shape has, kept coherent.
ENV API_ORIGIN=http://lancelot:3001
EXPOSE 3000
CMD ["node", "build/index.js"]
