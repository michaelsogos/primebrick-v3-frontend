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

// The fabric postgres container is DISCOVERED, never hardcoded: the fabric
// orchestration may recreate it under a different name (primebrick-postgres-18
// → postgres observed 2026-12-28) and a stale constant silently kills pin
// resolution — pins:{} degrades to unpinned and the browser path goes
// round-robin-flaky again. A recreate mid-run is picked up at the next TTL
// window because the discovery result is cached only on success.
let pgContainer: string | null = null;
function resolvePgContainer(): Promise<string | null> {
	if (pgContainer) return Promise.resolve(pgContainer);
	return new Promise((resolve) => {
		execFile(
			'docker',
			['ps', '--filter', 'name=postgres', '--format', '{{.Names}}'],
			{ timeout: 5_000 },
			(err, stdout) => {
				if (err || !stdout.trim()) return resolve(null);
				// prefer the primebrick-named one when several match; the fabric
				// runs exactly one postgres by contract, any single match wins
				const names = stdout.split('\n').map((n) => n.trim()).filter(Boolean);
				pgContainer = names.find((n) => n.includes('primebrick')) ?? names[0] ?? null;
				resolve(pgContainer);
			}
		);
	});
}

type PinMap = Map<string, string>;

/** Mesh-native resolution — the lane-container path. Inside fe-<lane> there
 * is no docker CLI and no socket: the docker-exec door does not exist. But
 * the container lives INSIDE the fabric mesh, where postgres answers
 * natively by service name — the same reachability every brick lane uses.
 * DATABASE_URL is injected by the lane compose (the fabric dev contract,
 * same as the bricks). `pg` is a devDependency of this repo, always present.
 * Any failure degrades to an empty map — the caller's unpinned fallback. */
async function queryViaMesh(sql: string): Promise<PinMap> {
	const map: PinMap = new Map();
	try {
		const { Client } = await import('pg');
		const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
		await client.connect();
		try {
			const res = await client.query(sql);
			for (const row of res.rows as { ['?column?']: string }[]) {
				const line = String(Object.values(row)[0] ?? '');
				const [code, id] = line.split('|');
				if (code && id && !map.has(code)) map.set(code, id.trim());
			}
		} finally {
			void client.end().catch(() => {});
		}
	} catch {
		// mesh unreachable / auth drift / pg missing — empty map, unpinned
	}
	return map;
}

function queryLaneInstances(lane: string): Promise<PinMap> {
	const safeLane = lane.replace(/[^a-zA-Z0-9_-]/g, '');
	const sql =
		`SELECT code || '|' || instance_id FROM public.service_registry ` +
		`WHERE status='online' AND base_url LIKE '%${safeLane}%' ORDER BY code, updated_at DESC`;
	// Container branch: mesh-native, no docker anywhere in the chain.
	if (process.env.PRIMEBRICK_CONTAINER_DEV && process.env.DATABASE_URL) {
		return queryViaMesh(sql);
	}
	return new Promise((resolve) => {
		void resolvePgContainer().then((container) => {
			if (!container) return resolve(new Map());
			execFile(
				'docker',
				['exec', '-i', container, 'psql', '-U', 'primebrick', '-d', 'primebrick', '-qAt', '-c', sql],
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
				// `/api/v1/modules` is gateway-aggregated, never routed to an
				// instance — yet it merges per-instance registry declarations
				// (E5). The pin carries every lane instance id comma-joined:
				// discovery picks the pinned instance's declaration for its code.
				if (url.startsWith('/api/v1/modules')) {
					pins()
						.then((map) => {
							const all = [...new Set(map.values())].join(',');
							if (all && !req.headers['x-pb-instance-pin']) req.headers['x-pb-instance-pin'] = all;
							next();
						})
						.catch(() => next());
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
