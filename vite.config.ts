import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import Icons from 'unplugin-icons/vite';
import tailwindcss from '@tailwindcss/vite';
import { laneInstancePinPlugin } from './vite-plugin-lane-pin';
import { laneEdgePlugin } from './vite-plugin-lane-edge';



const uiSrc = (sub = '') =>
	fileURLToPath(new URL(`../primebrick-v3-ui/src/lib${sub}`, import.meta.url));
const coreSrc = (sub = '') =>
	fileURLToPath(new URL(`../primebrick-v3-core/src${sub}`, import.meta.url));

export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, process.cwd(), '');
	const apiOrigin = (env.API_ORIGIN || 'http://localhost:3001').replace(/\/+$/, '');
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
			...(pbLane ? [laneInstancePinPlugin(pbLane), laneEdgePlugin(pbLane)] : []),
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
			// Bind IPv4 loopback only — the default 'localhost' resolves to ::1
			// on Windows, which put the dev server on an IPv6-only socket that
			// curl/127.0.0.1 probes (and some tooling) could not reach.
			host: '127.0.0.1',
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
			clientFiles: [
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
			ssrFiles: ['./src/routes/**/+page.svelte', './src/routes/**/+layout.svelte'],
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
					'**/test-results/**'
				]
			},
			proxy: apiProxy
		},
		preview: {
			proxy: apiProxy
		}
	};
});
