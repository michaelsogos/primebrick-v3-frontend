import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import Icons from 'unplugin-icons/vite';
import tailwindcss from '@tailwindcss/vite';
import { laneInstancePinPlugin } from './vite-plugin-lane-pin';



const uiSrc = (sub = '') =>
	fileURLToPath(new URL(`../primebrick-v3-ui/src/lib${sub}`, import.meta.url));
const coreSrc = (sub = '') =>
	fileURLToPath(new URL(`../primebrick-v3-core/src${sub}`, import.meta.url));

export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, process.cwd(), '');
	// process.env fallback: inside the lane container API_ORIGIN arrives as a
	// real environment variable (compose injects the mesh gateway address),
	// and loadEnv alone only covers .env files.
	const apiOrigin = (env.API_ORIGIN || process.env.API_ORIGIN || 'http://localhost:3001').replace(/\/+$/, '');
	// Container dev shape (PRIMEBRICK_CONTAINER_DEV — injected by the lane
	// compose/Dockerfile, unset on any surviving host-era run): fs events
	// never cross the Windows→Linux bind mount (measured fleet-wide), so the
	// watcher polls — the same mechanism the bricks' dev-watch converged on.
	// And the server must bind the container LAN interface for traefik to
	// reach it through the mesh — loopback-only would be invisible outside.
	const inContainer = !!process.env.PRIMEBRICK_CONTAINER_DEV;
	// Dev-lane coherence: when PB_LANE is set (lane-local `.env.local`, never
	// committed — it is gitignored via `*.local`), /svc traffic for services
	// that have a lane instance online is pinned to it. Absent → fully inert.
	const pbLane = env.PB_LANE || process.env.PB_LANE || '';
	// Shared by server (dev) and preview: `server.proxy` does NOT apply to
	// `vite preview` — without this block a previewed build cannot reach the BE.
	// SSE endpoints need long-lived connections without proxy timeout — the
	// http-proxy default (0 = no timeout) is correct; pinned explicitly.
	const apiProxy = {
		'/api': { target: apiOrigin, changeOrigin: true, timeout: 0, proxyTimeout: 0 },
		// Microservice proxy: BE mounts /svc/:serviceCode/* and forwards to the
		// registered microservices. Without this rule vite renders /svc/... as a
		// SvelteKit route and returns the 404 HTML page instead of proxying.
		'/svc': { target: apiOrigin, changeOrigin: true }
	} as const;

	return {
		plugins: [
			...(pbLane ? [laneInstancePinPlugin(pbLane)] : []),
			tailwindcss(),
			sveltekit(),
			Icons({
				compiler: 'svelte',
				autoInstall: true
			})
		],
		resolve: {
			// Consume workspace libs from SOURCE — HMR on ui/core files with no
			// svelte-package/tsc rebuild step and no dep-cache staleness. The
			// `dist` artifacts remain the production surface (exports map
			// untouched); the lib build stays a release gate.
			// Every entry mirrors the package's OWN `exports` map one-to-one:
			// subpaths resolve to real src files (e.g. `./cache` → etag-store.ts,
			// NOT a directory index that doesn't exist in src). The core alias
			// is mandatory — ui sources import @primebrick/core across 11 files;
			// without it we'd get split dist+src instances of the same module.
			alias: [
				{ find: /^@primebrick\/ui$/, replacement: uiSrc('/index.ts') },
				{ find: /^@primebrick\/ui\/utils$/, replacement: uiSrc('/utils/index.ts') },
				{ find: /^@primebrick\/ui\/ai$/, replacement: uiSrc('/ai/index.ts') },
				{ find: /^@primebrick\/ui\/cache$/, replacement: uiSrc('/cache/etag-store.ts') },
				{ find: /^@primebrick\/ui\/bridges$/, replacement: uiSrc('/bridges.ts') },
				{ find: /^@primebrick\/ui\/vendor\/(.+)$/, replacement: `${uiSrc()}/vendor/$1.ts` },
			// Narrow component subpaths — mirror the package exports one-to-one.
			// Importing a single component must NOT instantiate the whole library
			// barrel in dev (176 svelte components for one Badge — measured root
			// cause of parallel-e2e login timeouts; see src/e2e/login-module-budget.spec.ts).
			{ find: /^@primebrick\/ui\/components\/badge$/, replacement: uiSrc('/components/badge/index.ts') },
			{ find: /^@primebrick\/ui\/components\/button$/, replacement: uiSrc('/components/button/index.ts') },
			{ find: /^@primebrick\/ui\/components\/tooltip$/, replacement: uiSrc('/components/tooltip/index.ts') },
			{ find: /^@primebrick\/ui\/components\/dialog$/, replacement: uiSrc('/components/dialog/index.ts') },
			{ find: /^@primebrick\/ui\/components\/forms$/, replacement: uiSrc('/components/forms/index.ts') },
			{ find: /^@primebrick\/ui\/components\/label$/, replacement: uiSrc('/components/label/index.ts') },
			{ find: /^@primebrick\/ui\/components\/otp-input$/, replacement: uiSrc('/components/otp-input/index.ts') },
			{ find: /^@primebrick\/ui\/components\/dialog-bordered$/, replacement: uiSrc('/components/dialog-bordered.svelte') },
			{ find: /^@primebrick\/ui\/components\/input\/text-input$/, replacement: uiSrc('/components/input/text-input.svelte') },
			{ find: /^@primebrick\/ui\/composables\/useOtpInput$/, replacement: uiSrc('/composables/useOtpInput.svelte.ts') },
			{ find: /^@primebrick\/ui\/composables\/overlay-layer$/, replacement: uiSrc('/composables/overlay-layer.svelte.ts') },
			{ find: /^@primebrick\/ui\/components\/menu-row-chrome$/, replacement: uiSrc('/components/menu-row-chrome.ts') },
			{ find: /^@primebrick\/ui\/components\/input\/input-chrome$/, replacement: uiSrc('/components/input/input-chrome.ts') },
			{ find: /^@primebrick\/ui\/components\/input\/input$/, replacement: uiSrc('/components/input/input.svelte') },
			{ find: /^@primebrick\/ui\/components\/checkbox$/, replacement: uiSrc('/components/checkbox/index.ts') },
			{ find: /^@primebrick\/ui\/components\/copy-button$/, replacement: uiSrc('/components/copy-button/index.ts') },
				{ find: /^@primebrick\/core$/, replacement: coreSrc('/index.ts') },
				{ find: /^@primebrick\/core\/(.+)$/, replacement: `${coreSrc()}/$1.ts` }
			]
		},
		ssr: {
			// Workspace-linked packages carrying .svelte/.svelte.js sources must
			// be compiled by vite in SSR too — externalizing them hits node's
			// raw ESM loader (ERR_UNKNOWN_FILE_EXTENSION → 500 on SSR pages).
			noExternal: ['bits-ui', '@lucide/svelte', '@primebrick/ui', '@primebrick/core']
		},
		optimizeDeps: {
			// Lazy-discovered deps pinned upfront — cold-boot census 2026-12-05
			// (plan bugfix-fe-boot-logging-quality): vite's scan misses anything
			// behind lazy boundaries (dynamic imports, lazy routes), and every
			// mid-session discovery forces a re-bundle + page reload. Enforced
			// by src/e2e/boot-log-quality.spec.ts — a missing entry fails the
			// invariant with the dep name.
			include: [
				'html2pdf.js',
				// explorer read-only preview — the silurus viewers and the csv parser
				// load behind dynamic imports inside the preview sheet; unpinned they
				// would surface as mid-session discoveries (boot-log-quality invariant).
				'@silurus/ooxml/docx', '@silurus/ooxml/xlsx', '@silurus/ooxml/pptx',
				'@silurus/ooxml-opendocument/odt', '@silurus/ooxml-opendocument/ods', '@silurus/ooxml-opendocument/odp',
				'papaparse',
				'@codemirror/lang-json', '@codemirror/language', '@codemirror/lint',
				'@internationalized/date', '@lezer/highlight', '@lucide/svelte',
				'@zxcvbn-ts/core', '@zxcvbn-ts/language-common', '@zxcvbn-ts/language-en',
				'bits-ui', 'codemirror', 'formsnap', 'json-bigint', 'runed', 'shiki',
				'svelte-sonner', 'svelte-toolbelt', 'tailwind-merge', 'tailwind-variants',
				'tailwindcss/colors', 'vscode-json-languageservice', 'vscode-languageserver-textdocument',
				'@eslint-community/regexpp', '@microsoft/fetch-event-source',
				'countries-list', 'countries-list/currencies', 'libphonenumber-js',
				'marked', 'mermaid', 'paneforge', 'svelte-motion',
				// ui-only deps — these packages exist ONLY in primebrick-v3-ui/node_modules
				// and are imported exclusively through ui source files (consumed as source,
				// never pre-bundled themselves). Plain include entries resolve from the FE
				// root where they don't exist — silently skipped, then lazily discovered
				// anyway (measured: the 00:41:58 rebundle named exactly these 4). The nested
				// form is the vite-canonical syntax for deps of linked packages.
				'@primebrick/ui > croner',
				'@primebrick/ui > cronstrue/dist/cronstrue-i18n.js',
				'@primebrick/ui > dompurify',
				'@primebrick/ui > esm-env',
			],
			// Source-aliased libs are app code — never pre-bundle them.
			exclude: ['@primebrick/ui', '@primebrick/core']
		},
		server: {
			// Host: loopback on the Windows host era (the default 'localhost'
			// resolves to ::1 there, an IPv6-only socket tooling could not reach);
			// 0.0.0.0 inside the lane container — the interface traefik reaches
			// through the mesh. The container namespace is private and nothing is
			// ever published on the host, so the wide bind exposes nothing.
			host: inContainer ? '0.0.0.0' : '127.0.0.1',
			// vite's host check (CVE-hardened default: only localhost answers).
			// Every proxied request through the edge carries Host <lane>.localhost —
			// without this the container vite 403s the entire lane. Container-only:
			// the host era serves direct browser traffic on real localhost.
			...(inContainer ? { allowedHosts: ['.localhost'] } : {}),
		warmup: {
			// Pre-transform the login chain at server start — first-load dev UX only.
			// Measured NOT to be the fix for parallel-e2e login timeouts (batch
			// outcome identical with and without it): the residual contention is
			// vite's single-threaded serving pipeline under concurrent clients,
			// not cold transform. Kept because first-paint for a human dev opening
			// /login on a fresh server is genuinely faster.
			//
			// L1.PERF (2026-12-17 — piano ai-definitiva-cerebellum.md): the login-only
			// warmup left the rest of the graph cold — measured 20-50s first mount
			// after every cold start, the user's morning incident. The route-glob
			// entries below seed vite's recursive preTransformRequests crawl: every
			// static import warms transitively at boot, while the machine is idle,
			// instead of at the user's first click. HMR per-file invalidation is
			// unaffected — only restart-coldness is absorbed. Dynamic imports stay
			// cold BY DESIGN (that is what lazy means). Contract enforced by
			// primebrick-workspace/scripts/fe-cold-mount-perf.test.mjs.
			// CONTAINER PROFILE (2026-12-29 — arch-dynamic-port-fabric): the whole-graph
			// warmup is a host-era tradeoff — it absorbs restart-coldness while the
			// machine is idle because host disk latency is negligible. Inside the
			// container every file crosses the virtiofs bind at per-file latency
			// measured in milliseconds; the crawl of the entire route graph saturates
			// vite's single transform pipeline for tens of minutes and SSR requests
			// starve behind it indefinitely (measured: fetchModule invoke timeout
			// 60s on @sveltejs/kit runtime itself, zero pages served in 30+ minutes).
			// In-container the tradeoff inverts: no warmup, transform on demand —
			// pages serve in seconds and only the visited graph is ever paid.
			clientFiles: inContainer
				? []
				: [
						'./src/routes/login/+page.svelte',
						'./src/routes/+layout.svelte',
						'./src/routes/**/+page.svelte',
						'./src/routes/**/+layout.svelte',
						'./src/routes/**/+page.ts',
						'./src/routes/**/+layout.ts',
					],
			// SSR variants are separate compilation outputs with a separate cache —
			// a fresh browser load of any static route pays them on first hit.
			// (No +*.server.ts files exist in this app — nothing else to seed.)
			ssrFiles: inContainer ? [] : ['./src/routes/**/+page.svelte', './src/routes/**/+layout.svelte'],
		},
			fs: {
				allow: [
					// Allow Vite to serve files from the workspace root (pnpm hoists
					// some dependencies like @fontsource-variable/inter to the
					// workspace node_modules, which is outside the project root).
					'..'
				]
			},
			watch: {
				// Container dev: fs events die at the virtiofs boundary (measured —
				// the whole reason the brick lanes poll), so chokidar must poll.
				// 500ms is the brick-proven cadence; on the host these stay unset
				// and native events do the work.
				// CONTAINER IO PROFILE (2026-12-30 — arch-dynamic-port-fabric WAVE IO-9P):
			// every stat through the Windows→Linux 9p bind costs measured ~1.3ms
			// even with kernel-level pipelining (10ms serialized). chokidar polling
			// stats the WHOLE watched tree every cycle — with static/ inside root
			// (11.945 files of 13.121 total, 86% pure ballast) a cycle costs ~17s
			// of continuous 9p traffic and NEVER completes within the interval:
			// the watcher permanently saturates the channel and SSR module reads
			// starve to death behind it (measured: zero pages served in 30+ min,
			// fetchModule timeout 60s on ext4-resident files — victims, not causes).
			// The narrowed ignore list below cuts the watched population ~10x to the
			// HMR-real set (src 818 + aliased ui/core sources ~440): cycle ~1.5-3s.
			// interval 1000ms — detection latency budget measured end-to-end by
			// scripts/prime-fe-container-io.spec.mjs (S3), never tuned by feel.
			// PB_NATIVE_FS=1 — the lane tree lives on linux-native storage
			// (arch-dynamic-port-fabric W-NATIVE: volume-resident clone, never a
			// Windows bind): inotify events are real and instant, polling would
			// be pure waste. Set by the lane compose in the native shape.
			...(inContainer && !process.env.PB_NOWATCH && !process.env.PB_NATIVE_FS ? { usePolling: true, interval: 1000 } : {}),
			// PB_NOWATCH=1 — diagnostic escape hatch: disables fs watching entirely
			// (HMR dead, serving unaffected). Exists to bisect IO pathology on the
			// 9p boundary — never set in real dev, the HMR is the point of dev.
				// Mitigation for vitejs/vite#24172 (Windows): when a watched folder is
				// deleted AND recreated, libuv ≤1.52.1 reports the deletion in an
				// endless loop and chokidar 3.x never closes the leaked handle — the
				// dev server pins a full CPU core until restarted. Neither fix is
				// released yet (nodejs/node#66282 open, chokidar 6 not in vite).
				// Ignoring regenerated artifact dirs — the only folders in this
				// project that get wiped+recreated in normal workflow — prevents the
				// loop entirely (measured in the issue: CPU back to 1–2.6%).
				// These are outputs, never HMR sources, so watching them is useless
				// anyway. Branch switches can still recreate SOURCE folders — after
				// one, restart the dev server.
				ignored: [
					'**/build/**',
					'**/.svelte-kit/output/**',
					'**/playwright-report/**',
					'**/test-results/**',
					// IO-9P narrowing — never-HMR trees. static/ is served per-request
					// straight from disk (no transform, no module graph, no cache):
					// watching it buys nothing and costs 12k stats a cycle. docs/ and
					// the root scripts/ are tooling, never imported by the app graph.
					// Safe on the host era too — vite never HMRs these paths anywhere.
					'**/static/**',
					'**/docs/**',
					'**/scripts/**'
				]
			},
			proxy: apiProxy
		},
		preview: {
			proxy: apiProxy
		}
	};
});
