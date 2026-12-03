import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import Icons from 'unplugin-icons/vite';
import tailwindcss from '@tailwindcss/vite';



/**
 * primebrick-lib-watch — the dev feedback loop for workspace libs.
 *
 * Workspace libs (@primebrick/ui, @primebrick/core) are consumed PREBUNDLED in
 * dev (see optimizeDeps.include) — that's the parallel-e2e saturation fix, but
 * it means vite serves the DIST artifacts, not sources. This plugin restores
 * the fast change-observation loop the source aliases used to give:
 *
 *   edit ui/core src → svelte-package/tsc --watch rebuilds dist (incremental,
 *   seconds) → dist change detected → prebundle cache wiped → server.restart()
 *   re-optimizes → browser reloads with the new lib.
 *
 * Rebuilders spawn once per vite process (globalThis guard — server.restart()
 * re-instantiates plugins but must not duplicate them) and die with it.
 */
function primebrickLibWatch() {
	const UI_DIR = fileURLToPath(new URL('../primebrick-v3-ui', import.meta.url));
	const CORE_DIR = fileURLToPath(new URL('../primebrick-v3-core', import.meta.url));
	const uiDist = fileURLToPath(new URL('../primebrick-v3-ui/dist', import.meta.url));
	const coreDist = fileURLToPath(new URL('../primebrick-v3-core/dist', import.meta.url));
	const g = globalThis as Record<string, unknown>;
	return {
		name: 'primebrick-lib-watch',
		apply: 'serve' as const,
		configureServer(server: import('vite').ViteDevServer) {
			if (!g.__pbLibRebuilders) {
				g.__pbLibRebuilders = true;
				const uiWatch = spawn('pnpm run watch', [], { cwd: UI_DIR, stdio: 'ignore', shell: true, windowsHide: true });
				const coreWatch = spawn('pnpm run watch', [], { cwd: CORE_DIR, stdio: 'ignore', shell: true, windowsHide: true });
				const children = [uiWatch, coreWatch];
				g.__pbLibRebuildChildren = children;
				const kill = () => children.forEach((p) => { try { p.kill(); } catch { /* already dead */ } });
				process.once('exit', kill);
				// the initial watch-build rewrites dist — ignore the startup burst
				g.__pbLibWatchReadyAt = Date.now() + 40000;
			}
			server.watcher.add([uiDist + '/**', coreDist + '/**']);
			let timer: ReturnType<typeof setTimeout> | undefined;
			server.watcher.on('change', (file: string) => {
				if (!file.startsWith(uiDist) && !file.startsWith(coreDist)) return;
				if (Date.now() < ((g.__pbLibWatchReadyAt as number) ?? 0)) return;
				clearTimeout(timer);
				timer = setTimeout(() => {
					const deps = fileURLToPath(new URL('./node_modules/.vite', import.meta.url));
					fs.rmSync(deps, { recursive: true, force: true });
					console.log('[primebrick-lib-watch] lib dist changed — deps cache wiped, restarting optimizer');
					void server.restart();
				}, 600);
			});
		}
	};
}

export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, process.cwd(), '');
	const apiOrigin = (env.API_ORIGIN || 'http://localhost:3001').replace(/\/+$/, '');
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
			tailwindcss(),
			sveltekit(),
			primebrickLibWatch(),
			Icons({
				compiler: 'svelte',
				autoInstall: true
			})
		],
		// No source aliases — workspace libs resolve through the node_modules
		// symlink + their exports map and are PREBUNDLED by the dep optimizer
		// (optimizeDeps.include below). Prebundling collapses hundreds of per-module
		// dev requests per page into a handful of rolldown chunks — the measured
		// structural fix for parallel-e2e vite saturation. Trade-off (accepted by
		// design): ui/core edits require the dist rebuild — automated by the watch
		// chain (svelte-package --watch + optimizer restart on dist change).
		ssr: {
			// Workspace-linked packages carrying .svelte/.svelte.js sources must
			// be compiled by vite in SSR too — externalizing them hits node's
			// raw ESM loader (ERR_UNKNOWN_FILE_EXTENSION → 500 on SSR pages).
			noExternal: ['bits-ui', '@lucide/svelte', '@primebrick/ui', '@primebrick/core']
		},
		optimizeDeps: {
			include: [
				'html2pdf.js',
				// Workspace libs prebundled — the whole point of this config. Linked
				// packages are never auto-discovered by the scanner crawl: every
				// subpath in active use is listed explicitly.
				'@primebrick/core',
				'@primebrick/ui',
				'@primebrick/ui/utils',
				'@primebrick/ui/ai',
				'@primebrick/ui/bridges',
				'@primebrick/ui/components/badge',
				'@primebrick/ui/components/button',
				'@primebrick/ui/components/forms',
				'@primebrick/ui/components/tooltip',
				'@primebrick/ui/components/dialog',
				'@primebrick/ui/components/label',
				'@primebrick/ui/components/otp-input',
				'@primebrick/ui/components/checkbox',
				'@primebrick/ui/components/copy-button',
				'@primebrick/ui/components/dialog-bordered',
				'@primebrick/ui/components/input/text-input',
				'@primebrick/ui/components/input/input',
				'@primebrick/ui/components/input/input-chrome',
				'@primebrick/ui/components/menu-row-chrome',
				'@primebrick/ui/composables/useOtpInput',
				'@primebrick/ui/composables/overlay-layer'
			]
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
			clientFiles: ['./src/routes/login/+page.svelte', './src/routes/+layout.svelte']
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
