import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * trace-propagation — end-user spec of the browser trace origin.
 *
 * The end-user story being proven: every API action the user takes in the
 * browser is born with a W3C trace identity of its own, so the whole
 * backend cascade (gateway → brick → NATS → DB) aggregates under ONE
 * trace per user journey instead of disconnected per-request traces.
 *
 *   T1  apiFetch injects a standards-shaped traceparent
 *       (00-<32hex>-<16hex>-01) into same-origin API requests
 *   T2  two apiFetch calls within the same route share the trace_id
 *       (one journey = one trace) but each carries its own span_id
 *       (child span per call)
 *   T3  rotating the trace root (route change) starts a new trace_id
 *   T4  SSE connections carry the traceparent too (fetch-event-source
 *       supports headers — the native EventSource never could)
 *   T5  the session id is stable within the tab and exposed for the
 *       future ingest correlation
 *
 * RED expectation pre-implementation: every assertion fails — the FE
 * emits zero trace identity today (grep-proven: no traceparent anywhere
 * in src/lib).
 */

const fetchCalls: { url: string; headers: Record<string, string> }[] = [];

vi.mock("$lib/backend-availability", () => ({
  ensureBackendOnlineOrThrow: vi.fn(async () => {}),
  noteGatewayFailure: vi.fn(),
  probeHealth: vi.fn(async () => null),
}));
vi.mock("$lib/auth/redirect-cache", () => ({
  goToLoginPage: vi.fn(),
  saveRedirectUrl: vi.fn(),
}));
vi.mock("$lib/auth/session-expired-store.svelte", () => ({
  sessionExpiredStore: { enqueue: vi.fn(async () => new Response("{}")) },
}));
vi.mock("$lib/auth/session-check", () => ({
  hasLocalSession: vi.fn(() => true),
  isTokenExpired: vi.fn(() => false),
  triggerRefresh: vi.fn(async () => true),
}));
vi.mock("$lib/user-profile-store.svelte", () => ({
  userProfileStore: { clear: vi.fn(), get: vi.fn(() => null) },
}));
vi.mock("$lib/errors/app-errors", () => ({ pushNotification: vi.fn() }));
vi.mock("$lib/auth-config-cache", () => ({ invalidateAuthConfigCache: vi.fn() }));
vi.mock("@primebrick/ui/cache", () => ({
  getCachedETag: vi.fn(() => null),
  setCachedETag: vi.fn(),
}));

const sseHeaders: Record<string, string>[] = [];
vi.mock("@microsoft/fetch-event-source", () => ({
  fetchEventSource: vi.fn((_url: string, opts: { headers?: Record<string, string> }) => {
    sseHeaders.push({ ...(opts?.headers ?? {}) });
    return Promise.resolve();
  }),
}));

import { apiFetch } from "$lib/api";
import { rotateTraceRoot, sessionId } from "$lib/observability/trace-session";
import { createSseConnection } from "$lib/sse/create-sse-connection";

const TRACEPARENT_RE = /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/;

function installFetchMock() {
  fetchCalls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const h: Record<string, string> = {};
    const src = (init?.headers ?? {}) as Record<string, string>;
    for (const k of Object.keys(src)) h[k.toLowerCase()] = String(src[k]);
    fetchCalls.push({ url: String(url), headers: h });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }));
}

beforeEach(() => {
  installFetchMock();
  sseHeaders.length = 0;
});

describe("browser trace origin", () => {
  it("T1 — apiFetch injects a W3C-shaped traceparent into API requests", async () => {
    await apiFetch("/api/v1/entities/user_profile?page=1");
    expect(fetchCalls.length).toBe(1);
    const tp = fetchCalls[0].headers["traceparent"];
    expect(tp, "traceparent header must be present").toBeTruthy();
    expect(tp).toMatch(TRACEPARENT_RE);
  });

  it("T2 — same-journey calls share trace_id, each with its own span_id", async () => {
    await apiFetch("/api/v1/entities/user_profile?page=1");
    await apiFetch("/api/v1/entities/team?page=1");
    expect(fetchCalls.length).toBe(2);
    const [, trace1, span1] = fetchCalls[0].headers["traceparent"]?.split("-") ?? [];
    const [, trace2, span2] = fetchCalls[1].headers["traceparent"]?.split("-") ?? [];
    expect(trace1).toBeTruthy();
    expect(trace1).toBe(trace2);
    expect(span1).not.toBe(span2);
  });

  it("T3 — rotateTraceRoot starts a new trace for the next journey", async () => {
    await apiFetch("/api/v1/entities/user_profile?page=1");
    const [, traceBefore] = fetchCalls[0].headers["traceparent"]?.split("-") ?? [];
    rotateTraceRoot();
    await apiFetch("/api/v1/entities/team?page=1");
    const [, traceAfter] = fetchCalls[1].headers["traceparent"]?.split("-") ?? [];
    expect(traceBefore).toBeTruthy();
    expect(traceAfter).toBeTruthy();
    expect(traceAfter).not.toBe(traceBefore);
  });

  it("T4 — SSE connections carry the traceparent header", async () => {
    createSseConnection({ url: "/api/v1/system/services/events", onMessage: () => {} });
    await new Promise((r) => setTimeout(r, 30));
    expect(sseHeaders.length).toBeGreaterThan(0);
    const tp = sseHeaders[0]["traceparent"];
    expect(tp, "SSE must carry traceparent").toBeTruthy();
    expect(tp).toMatch(TRACEPARENT_RE);
  });

  it("T5 — the session id is stable within the tab", () => {
    const a = sessionId();
    const b = sessionId();
    expect(a).toBeTruthy();
    expect(a).toBe(b);
  });
});
