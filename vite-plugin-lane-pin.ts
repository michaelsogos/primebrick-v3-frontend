/**
 * vite-plugin-lane-pin — dev-lane coherence for the browser path.
 *
 * The problem: the gateway round-robins unpinned `/svc/*` traffic across ALL
 * online instances of a service (proxy-service.ts — production semantics,
 * correct). In lane development this makes the browser incoherent BY
 * CONSTRUCTION: vite serves the lane's NEW frontend while meta/rows are
 * answered by whichever replica wins the round-robin — including UAT/stale
 * instances serving an older meta shape. The user browsing localhost:5173
 * never sends `x-pb-instance-pin` — so the pin must be injected here, at the
 * lane's own dev server, which is the one piece of the chain that is always
 * lane-local.
 *
 * Behavior (active ONLY when `PB_LANE` is set — absent means inert, zero
 * impact on any other checkout/CI/preview):
 * - resolves ONLINE instances whose base_url contains the lane name from
 *   `public.service_registry` (docker-exec psql, the same door the lane specs
 *   use — no credentials in code), cached with a short TTL;
 * - injects `x-pb-instance-pin` on `/svc/<service>` requests ONLY for services
 *   that actually have a lane instance — everything else flows untouched;
 * - resolution failure degrades to unpinned (the pre-existing behavior),
 *   never breaks the request.
 *
 * The pin is an architectural capability (DECISIONS 2026-12-28) — this plugin
 * is its dev-environment exploitation, not a test hack.
 */
import { execFile } from 'node:child_process';
import type { Plugin } from 'vite';

const TTL_MS = 10_000;
const PG_CONTAINER = 'primebrick-postgres-18';

type PinMap = Map<string, string>;

function queryLaneInstances(lane: string): Promise<PinMap> {
	const safeLane = lane.replace(/[^a-zA-Z0-9_-]/g, '');
	const sql =
		`SELECT code || '|' || instance_id FROM public.service_registry ` +
		`WHERE status='online' AND base_url LIKE '%${safeLane}%' ORDER BY code, updated_at DESC`;
	return new Promise((resolve) => {
		execFile(
			'docker',
			['exec', '-i', PG_CONTAINER, 'psql', '-U', 'primebrick', '-d', 'primebrick', '-qAt', '-c', sql],
			{ timeout: 10_000 },
			(err, stdout) => {
				const map: PinMap = new Map();
				if (!err && stdout) {
					for (const line of stdout.split('\n')) {
						const [code, id] = line.split('|');
						// first row per code wins — rows are ordered by updated_at DESC
						if (code && id && !map.has(code)) map.set(code, id.trim());
					}
				}
				resolve(map);
			}
		);
	});
}

export function laneInstancePinPlugin(lane: string): Plugin {
	let cache: { at: number; map: PinMap } = { at: 0, map: new Map() };
	let inflight: Promise<PinMap> | null = null;

	function pins(): Promise<PinMap> {
		if (Date.now() - cache.at < TTL_MS) return Promise.resolve(cache.map);
		if (!inflight) {
			inflight = queryLaneInstances(lane)
				.then((map) => {
					cache = { at: Date.now(), map };
					return map;
				})
				.catch(() => cache.map)
				.finally(() => {
					inflight = null;
				});
		}
		return inflight;
	}

	return {
		name: 'pb-lane-instance-pin',
		configureServer(server) {
			// Log once at startup so the lane state is visible in the vite output.
			void pins().then((map) => {
				const services = [...map.keys()].join(', ');
				console.log(
					map.size > 0
						? `[lane-pin] PB_LANE=${lane} — pinning /svc traffic for: ${services}`
						: `[lane-pin] PB_LANE=${lane} — no lane instances online yet (unpinned until one registers)`
				);
			});
			server.middlewares.use((req, res, next) => {
				const url = req.url ?? '';
				// Diagnostic door: makes the injection measurable end-to-end —
				// without it a correct answer can never be attributed to the
				// pin rather than to luck when instances happen to agree.
				if (url.startsWith('/__lane-pin')) {
					void pins().then((map) => {
						res.setHeader('content-type', 'application/json');
						res.end(JSON.stringify({ lane, pins: Object.fromEntries(map), cache_age_ms: Date.now() - cache.at }));
					});
					return;
				}
				if (!url.startsWith('/svc/')) return next();
				const service = url.slice('/svc/'.length).split('/')[0];
				if (!service) return next();
				pins()
					.then((map) => {
						// An explicit pin ALWAYS wins — the pin doctrine is "never
						// silently rerouted" (proxy-service.ts:266): a probe that
						// pinned itself must never be overwritten by the lane default.
						const pin = map.get(service);
						if (pin && !req.headers['x-pb-instance-pin']) req.headers['x-pb-instance-pin'] = pin;
						next();
					})
					.catch(() => next());
			});
		}
	};
}
