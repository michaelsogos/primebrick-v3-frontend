/**
 * trace-session — the browser trace origin fabric.
 *
 * Slice J-FE-1 of ai-plans/observability-fe-logs-rum-apm.md (propagation only —
 * no span records, no ingest: the cascade correlation, zero infra). Every API
 * action the user takes is born with a W3C trace identity, so the backend
 * cascade (gateway → brick → NATS → DB) aggregates under ONE trace per user
 * journey instead of disconnected per-request traces minted at the gateway.
 *
 * Model (per the plan's Phase 0):
 * - one session_id per tab (sessionStorage, memory fallback outside browser)
 * - one trace root per route journey — rotateTraceRoot() on navigation
 * - one fresh span id per apiFetch/SSE connect — the child-span semantics:
 *   the browser operation is the parent the backend spans nest under
 *
 * Env-neutral by construction (same discipline as observability/logger.ts):
 * no $app/* imports, no DOM at module level — importable from browser code,
 * SSR modules and measurement harnesses alike. The W3C traceparent format is
 * `00-<32hex trace>-<16hex span>-01` (version 0, sampled flag).
 */

function hex(len: number): string {
  const bytes = new Uint8Array(len / 2);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

let currentTraceId = '';
let cachedSessionId = '';

function newTraceRoot(): string {
  currentTraceId = hex(32);
  return currentTraceId;
}

/** Stable per-tab session id — the correlation key of the future ingest slice. */
export function sessionId(): string {
  if (cachedSessionId) return cachedSessionId;
  let id = '';
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      id = window.sessionStorage.getItem('pb-telemetry-session') ?? '';
      if (!id) {
        id = crypto.randomUUID();
        window.sessionStorage.setItem('pb-telemetry-session', id);
      }
    }
  } catch {
    id = '';
  }
  if (!id) id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`;
  cachedSessionId = id;
  return id;
}

/**
 * The traceparent for one outbound operation. Every call mints a FRESH span
 * id under the current journey trace root — each apiFetch/SSE connect is its
 * own child span of the browser journey, so backend sub-trees stay separated
 * per call while sharing the journey trace.
 */
export function currentTraceparent(): string {
  if (!currentTraceId) newTraceRoot();
  return `00-${currentTraceId}-${hex(16)}-01`;
}

/** Route-change hook: the next operations belong to a new journey trace. */
export function rotateTraceRoot(): void {
  newTraceRoot();
}

/** Test/diagnostic surface — the current trace id, never minting one. */
export function currentTraceIdForDiagnostics(): string {
  return currentTraceId;
}
