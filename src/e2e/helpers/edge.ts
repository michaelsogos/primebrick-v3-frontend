/**
 * Lane-edge geometry for harness-side HTTP — env-driven, inert when unset.
 *
 * The problem, measured 2027-01-01 on Windows — TWO independent traps:
 *   1. neither node nor the OS resolver can resolve `*.localhost` (ENOTFOUND
 *      for both fetch and ping) — only Chromium resolves it internally;
 *   2. node/undici fetch SILENTLY DROPS a user-supplied `host` header — the
 *      connection always carries the URL's own authority, so dialing the
 *      loopback edge with an explicit Host override still answers traefik's
 *      default 404 (measured: curl -H Host gets 200 where fetch gets 404
 *      with byte-identical intent).
 *
 * The cure, ported from the drivex-lane production shape: harness-side calls
 * in edge mode go through `edgeFetch` — a fetch-shaped wrapper over raw
 * http.request, where the Host header is honestly settable. The URL stays
 * the canonical `http://<lane>.localhost:7000` everywhere (uniform with the
 * browser, whose chromium resolves it natively); the wrapper dials the
 * loopback edge port and carries the canonical authority as Host.
 *
 * Browser-side navigation was never broken (chromium resolves *.localhost
 * internally) — this module concerns node-side harness traffic only.
 *
 * Env contract:
 *   E2E_EDGE_HOST — the lane host rule, e.g. compliance.localhost
 *   E2E_EDGE_PORT — the host-published edge port (default 7000)
 *
 * When E2E_EDGE_HOST is unset every helper degenerates to the machine-era
 * behavior byte-for-byte: plain fetch, legacy localhost ports. Nothing about
 * the machine constellation changes.
 */
import http from "node:http";
import { extJsonParse } from '@primebrick/core/ext-json';
import { WAIT_BUDGET_MS } from './wait-budget';

/** True when the run targets a lane edge instead of the machine constellation. */
export function isEdgeMode(): boolean {
  return !!process.env.E2E_EDGE_HOST;
}

/** The canonical lane edge origin — uniform for node-side and browser-side. */
export function e2eEdgeOrigin(): string {
  const host = process.env.E2E_EDGE_HOST;
  if (!host) throw new Error("[edge] e2eEdgeOrigin called outside edge mode");
  return `http://${host}:${process.env.E2E_EDGE_PORT ?? "7000"}`;
}

/**
 * The node-side base URL for BE/edge API traffic. Edge mode: the canonical
 * lane edge — edgeFetch makes it dialable and the authority stays honest.
 * Machine mode: the legacy direct lancelot port, unchanged.
 */
export function e2eBeBase(): string {
  if (isEdgeMode()) return e2eEdgeOrigin();
  return process.env.PLAYWRIGHT_BE_URL ?? "http://localhost:3001";
}

/**
 * Minimal Response-shaped result — the harness consumes status, ok, text(),
 * json() and getSetCookie(); nothing else is promised.
 */
class EdgeResponse {
  constructor(
    public readonly status: number,
    private readonly bodyText: string,
    private readonly rawHeaders: http.IncomingHttpHeaders,
  ) {}
  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
  }
  readonly headers = {
    getSetCookie: (): string[] => {
      const v = this.rawHeaders["set-cookie"];
      if (!v) return [];
      return Array.isArray(v) ? v : [v];
    },
    get: (name: string): string | null => {
      const v = this.rawHeaders[name.toLowerCase()];
      if (v === undefined) return null;
      return Array.isArray(v) ? v[0] : String(v);
    },
  };
  text(): Promise<string> {
    return Promise.resolve(this.bodyText);
  }
  json(): Promise<unknown> {
    return Promise.resolve(extJsonParse(this.bodyText));
  }
}

/**
 * The raw http.request transport — Host honestly settable, unlike undici.
 * Connects to the loopback edge port while the URL authority (and therefore
 * the Host header) stays the canonical lane name the edge routes on.
 */
function edgeRequest(url: string, init: RequestInit = {}): Promise<EdgeResponse> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const headers: Record<string, string | number> = {
      host: parsed.host,
      ...(init.headers as Record<string, string> | undefined),
    };
    if (init.body && !("content-length" in headers)) {
      headers["content-length"] = Buffer.byteLength(String(init.body));
    }
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: Number(process.env.E2E_EDGE_PORT ?? "7000"),
        path: `${parsed.pathname}${parsed.search}`,
        method: init.method ?? "GET",
        headers,
        timeout: WAIT_BUDGET_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve(new EdgeResponse(res.statusCode ?? 0, Buffer.concat(chunks).toString("utf8"), res.headers)),
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error("edge request timeout")));
    req.on("error", reject);
    if (init.body) req.write(String(init.body));
    req.end();
  });
}

/**
 * The harness fetch — edge mode routes through edgeRequest, machine mode is
 * plain global fetch byte-for-byte. Same call signature either way.
 */
export function edgeFetch(url: string, init: RequestInit = {}): Promise<EdgeResponse> | Promise<Response> {
  if (isEdgeMode() && url.includes(`${process.env.E2E_EDGE_HOST}`)) {
    return edgeRequest(url, init);
  }
  return fetch(url, init);
}

/**
 * Merge helper kept for call-site uniformity — no extra header is ever
 * needed in the edgeRequest design (the authority is the URL's own), but
 * the shape lets future mandatory headers land in exactly one place.
 */
export function e2eNetHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return extra;
}

/**
 * The probe pair for the FE/BE reachability preconditions: URL to dial plus
 * the headers to carry. Edge mode probes THROUGH the edge so the check
 * measures the real path the run will use — a vacuously-green probe of the
 * machine constellation is exactly the deception this geometry exists to
 * prevent.
 */
export function e2eProbeTargets(): { fe: { url: string; label: string }; be: { url: string; label: string } } {
  const host = process.env.E2E_EDGE_HOST;
  if (host) {
    const base = e2eEdgeOrigin();
    return {
      fe: { url: `${base}/`, label: `lane edge (${host})` },
      be: { url: `${base}/api/v1/health`, label: `lane BE through edge (${host})` },
    };
  }
  return {
    fe: { url: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173", label: "FE dev server" },
    be: { url: "http://localhost:3001/api/v1/health", label: "BE dev server" },
  };
}
