/**
 * vite-plugin-lane-edge — dev-lane self-registration at the canonical edge.
 *
 * The problem: a lane's vite used to live at a FIXED port (5173) — the last
 * surface of the whole platform still addressed by port instead of by name.
 * Under parallel lanes that model collapses: whoever holds 5173 serves its
 * content to everyone who opens it (the 2026-12-28 incident). The ratified
 * architecture (arch-dynamic-port-fabric.md, 2026-12-29) is the brick
 * doctrine converged: BRICK START → REGISTER. The dev server itself is the
 * one piece of the chain that is always lane-local — so the dev server
 * registers its own route at the edge and removes it when it dies, exactly
 * like a brick heartbeats into the service registry. No external
 * orchestrator, no change to how lanes start (`pnpm dev` stays the command).
 *
 * Behavior (active ONLY when `PB_LANE` is set — absent means inert, zero
 * impact on any other checkout/CI/preview, same philosophy as the pin
 * plugin, same variable):
 * - config hook: vite listens on a dynamic OS-probed free port (never 5173,
 *   never fixed — collision impossible by construction) and on all
 *   interfaces (`host: true`) because the edge reaches the host from inside
 *   its container via host.docker.internal — loopback-only vite would be
 *   invisible to it. `.localhost` is added to allowedHosts so vite does not
 *   reject the edge-forwarded Host header.
 * - on the httpServer 'listening' event: writes `<lane>.yaml` through the
 *   edge-writer sidecar into the edge's routes volume — router
 *   `Host("<lane>.localhost")` → the REAL port read from
 *   `httpServer.address()` (the registration describes reality, never
 *   intention — if vite incremented the port, the yaml carries the truth).
 *   An active health check on `/__lane-edge` — the identity door only THIS
 *   lane's vite answers — makes a dead or foreign backend loud by
 *   construction: the edge evicts it instead of serving wrong content.
 * - on close/exit: removes the file. Residue from a crash points at a dead
 *   port — the health check marks it down and the edge answers an honest
 *   502/404, never another lane's content.
 *
 * Scope honesty: multi-instance same-lane redundancy is a DELIBERATE
 * experiment (hand-written yaml with N servers — proven by
 * prime-edge-traefik.spec.mjs E4/E5). Two vites of the same lane overwrite
 * each other's single lane file; that is documented, not supported.
 */
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';

// The routes live in the `edge-routes` docker named volume — NEVER a Windows
// bind mount: measured 2026-12-29, fsnotify events do not propagate through
// Docker Desktop Windows binds, so host-written files were visible but the
// edge never reloaded (silent death). The write door is the edge-writer
// sidecar (stock alpine — traefik's scratch image has no shell).

function probeFreePort(): Promise<number> {
	// Ask the kernel for a free port, release it, hand it to vite. The race
	// window is negligible on a dev machine — and even if it is lost, vite
	// (strictPort false) increments and the REAL port is read at 'listening'.
	return new Promise((resolve, reject) => {
		const srv = createServer();
		srv.once('error', reject);
		srv.listen(0, '0.0.0.0', () => {
			const addr = srv.address();
			const port = typeof addr === 'object' && addr ? addr.port : 0;
			srv.close(() => (port ? resolve(port) : reject(new Error('probe port 0'))));
		});
	});
}

function routeYaml(lane: string, port: number): string {
	return (
		`# AUTO-REGISTERED by vite-plugin-lane-edge (lane ${lane}) — do not edit by hand.\n` +
		`http:\n` +
		`  routers:\n` +
		`    lane-${lane}:\n` +
		`      rule: "Host(\`${lane}.localhost\`)"\n` +
		`      service: lane-${lane}\n` +
		`  services:\n` +
		`    lane-${lane}:\n` +
		`      loadBalancer:\n` +
		`        servers:\n` +
		`          - url: "http://host.docker.internal:${port}"\n` +
		`        healthCheck:\n` +
		`          path: /__lane-edge\n` +
		`          interval: 10s\n` +
		`          timeout: 3s\n`
	);
}

export function laneEdgePlugin(lane: string): Plugin {
	const safeLane = lane.replace(/[^a-zA-Z0-9-]/g, '');
	if (!safeLane) throw new Error('[lane-edge] PB_LANE is set but empty of valid characters');
	let writtenPort: number | null = null;

	function register(port: number) {
		execFileSync(
			'docker',
			['exec', '-i', 'edge-writer', 'sh', '-c', `cat > /edge-routes/${safeLane}.yaml`],
			{ input: routeYaml(safeLane, port), timeout: 10_000, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
		);
		writtenPort = port;
		console.log(`[lane-edge] ${safeLane} → http://${safeLane}.localhost:7000 (vite on dynamic port ${port})`);
	}

	function deregister() {
		// Only remove what this process actually wrote — never a file another
		// writer owns (doctrine: the death of one instance must not delete
		// someone else's truth). Residue from a crash is NOT fatal: the health
		// check hits `/__lane-edge`, which only THIS lane's vite answers —
		// a dead or foreign backend is evicted, never served.
		if (writtenPort === null) return;
		try {
			execFileSync('docker', ['exec', 'edge-writer', 'rm', '-f', `/edge-routes/${safeLane}.yaml`], {
				timeout: 10_000, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
			});
			console.log(`[lane-edge] ${safeLane} deregistered from the edge`);
		} catch { /* edge or writer down — the health check carries the truth */ }
		writtenPort = null;
	}

	return {
		name: 'pb-lane-edge',
		async config(config) {
			// Respect an explicit port — a deliberate choice always wins over
			// the dynamic default (the registration reflects reality either way).
			const port = config.server?.port ?? (await probeFreePort());
			return {
				server: {
					host: true,
					port,
					// `.localhost` covers the edge-forwarded browser Host; `host.docker.internal`
					// covers the edge health checks, whose Host is the server URL authority
					// (measured 2026-12-29: without it vite answers 403 and the edge
					// reports no available server — the route exists but serves nothing).
					allowedHosts: ['.localhost', 'host.docker.internal'],
				},
			};
		},
		configureServer(server) {
			// Identity door: the edge health check probes this path. Only THIS
			// lane's vite answers 200 — if the OS ever reassigns the port to a
			// foreign process (another lane, anything), the probe fails and the
			// edge evicts the backend instead of serving contaminated content.
			// The 2026-12-28 incident class is impossible by construction.
			server.middlewares.use((req, res, next) => {
				if (!req.url?.startsWith('/__lane-edge')) return next();
				res.setHeader('content-type', 'application/json');
				res.end(JSON.stringify({ lane: safeLane, edge: 'registered' }));
			});
			const httpServer = server.httpServer;
			if (!httpServer) return; // middleware-mode — no socket, nothing to register
			const onListening = () => {
				const addr = httpServer.address();
				const port = typeof addr === 'object' && addr ? addr.port : null;
				if (port) register(port);
			};
			if (httpServer.listening) onListening();
			else httpServer.once('listening', onListening);
			httpServer.once('close', deregister);
			// Signals — vite exits on SIGINT without closing the server in some
			// teardown paths; the exit handler is the last net.
			process.once('exit', deregister);
			process.once('SIGINT', () => {
				deregister();
				process.exit(130);
			});
		},
	};
}
