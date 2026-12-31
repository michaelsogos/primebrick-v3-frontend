/**
 * SSE client utility for Primebrick frontend.
 *
 * Uses @microsoft/fetch-event-source for control over reconnection, backoff,
 * and headers (cookies via credentials: 'include'). The native EventSource
 * API does not support custom headers or credentials, so it cannot be used
 * with Primebrick's cookie-based auth.
 *
 * Two modes:
 * - `createSseConnection` — long-lived GET streams with automatic reconnection,
 *   exponential backoff, and visibility-aware behavior (e.g. service status).
 * - `createSsePostStream` — one-shot POST streams (request body → stream → close)
 *   with NO reconnection (e.g. AI chat: POST /api/v1/ai/chat streams the response).
 *
 * Features:
 * - Exponential backoff: 1s → 2s → 4s → 8s → 16s → 30s (cap) [GET only]
 * - Visibility-aware: pauses when tab is hidden, resumes when visible [GET only]
 * - Cookie auth: credentials: 'include' (same as REST apiFetch)
 * - Ext-JSON parsing: uses extJsonParse for BigInt-safe deserialization
 *
 * @see @primebrick/sdk docs/user-guide/sse-standard.mdx for the full standard.
 */

import { fetchEventSource, type EventSourceMessage } from '@microsoft/fetch-event-source';
import { extJsonParse, extJsonStringify } from '$lib/api-ext';
import { hasLocalSession, isTokenExpired, triggerRefresh } from '$lib/auth/session-check';
import { sessionExpiredStore } from '$lib/auth/session-expired-store.svelte';
import { userProfileStore } from '$lib/user-profile-store.svelte';
import { saveRedirectUrl } from '$lib/auth/redirect-cache';
import { createLogger } from '$lib/observability/logger';
import { currentTraceparent } from '$lib/observability/trace-session';

const logger = createLogger('create-sse-connection');

export interface SseConnectionOptions {
  /** Full URL of the SSE endpoint (e.g. '/api/v1/system/services/events'). */
  url: string;
  /**
   * Lightweight REST probe enqueued into the session-expired dialog when the
   * stream gets a 401 and the session cannot be silently refreshed. After the
   * user re-authenticates, the dialog retries this probe via apiFetch and the
   * stream reconnects. MUST be a plain JSON endpoint — never the SSE URL
   * itself (a retried GET on a stream endpoint would dangle). If omitted,
   * `url` is used as a last resort.
   */
  authProbeUrl?: string;
  /** Called for each SSE event. The `data` field is parsed via extJsonParse. */
  onMessage: (msg: EventSourceMessage) => void;
  /** Called when the connection is opened (including reconnects). */
  onOpen?: () => void;
  /** Called when the connection is closed by the server or an error occurs. */
  onError?: (err: unknown) => void;
  /** Called when the server sends a `close` event (graceful close signal). */
  onClose?: () => void;
}

/**
 * Create an SSE connection with automatic reconnection and exponential backoff.
 *
 * Returns a `close()` function that stops the connection and prevents reconnection.
 *
 * @example
 * ```ts
 * const close = createSseConnection({
 *   url: '/api/v1/system/services/events',
 *   onMessage: (msg) => {
 *     if (msg.event === 'snapshot') {
 *       const data = extJsonParse<{ services: ServiceInfo[] }>(msg.data);
 *       servicesState.services = data.services;
 *     }
 *   },
 * });
 * // Later: close();
 * ```
 */
export function createSseConnection(opts: SseConnectionOptions): () => void {
  const { url, onMessage, onOpen, onError, onClose } = opts;

  let closed = false;
  let retryMs = 1000;
  let attempt = 0;
  let hasConnected = false;
  const MAX_RETRY_MS = 30_000;
  let visible = true;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const onVisibilityChange = () => {
    visible = !document.hidden;
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  function scheduleReconnect(): void {
    if (closed) return;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      // The id must clear when the timer fires — a stale non-null id
      // permanently blocks `onVisChangeReconnect`'s `!reconnectTimer`
      // guard (the stream dies while hidden → never reconnects).
      reconnectTimer = null;
      void connect();
    }, retryMs);
    // Exponential backoff: 1s → 2s → 4s → 8s → 16s → 30s (cap)
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  }

  async function connect(): Promise<void> {
    if (closed || !visible) {
      if (!visible && !closed) {
        // Will reconnect when tab becomes visible again
        return;
      }
      return;
    }

    const ctrl = new AbortController();
    attempt += 1;

    try {
      await fetchEventSource(url, {
        method: 'GET',
        credentials: 'include',
        headers: { traceparent: currentTraceparent() },
        signal: ctrl.signal,

        onopen: async (res) => {
          if (res.ok) {
            if (hasConnected) {
              logger.info(`[SSE] reconnected to ${url} (attempt ${attempt})`);
            } else {
              logger.info(`[SSE] connected to ${url}`);
            }
            hasConnected = true;
            // Reset backoff on successful connection
            retryMs = 1000;
            attempt = 0;
            onOpen?.();
            return;
          }
          // 401 mirrors the apiFetch flow: silent refresh when the local
          // token expired, otherwise park the stream behind the
          // session-expired dialog instead of hammering the BE every 30s.
          if (res.status === 401) {
            await handleUnauthorized();
            return;
          }
          // Non-OK status — throw to trigger onerror
          throw new Error(`SSE connection failed: ${res.status}`);
        },

        onmessage(msg) {
          // Check for graceful close signal
          if (msg.event === 'close') {
            onClose?.();
            ctrl.abort();
            return;
          }
          onMessage(msg);
        },

        onclose() {
          // Server closed the connection — schedule reconnect
          if (!closed) scheduleReconnect();
        },

        onerror(err) {
          ctrl.abort();
          if (closed) throw err; // Stop retry loop if closed
          onError?.(err);
          scheduleReconnect();
          // Throw to stop the current retry loop — we handle reconnection manually
          throw err;
        },
      });
    } catch {
      // fetchEventSource throws when onerror throws — we already scheduled reconnect
      if (!closed && !reconnectTimer) {
        scheduleReconnect();
      }
    }
  }

  /**
   * Handle a 401 on stream open. Mirrors the apiFetch 401 path:
   * - local session + expired token → silent triggerRefresh, then reconnect;
   * - otherwise → open the session-expired dialog (probe enqueued like any
   *   failed request) and resume the stream once re-login resolves it.
   * No reconnect is scheduled while waiting — a dead session no longer
   * produces a 401 every 30s.
   */
  async function handleUnauthorized(): Promise<void> {
    if (closed) return;

    if (hasLocalSession() && isTokenExpired()) {
      try {
        await triggerRefresh();
        if (closed) return;
        retryMs = 1000;
        scheduleReconnect();
        return;
      } catch {
        // Refresh failed — fall through to the session-expired dialog.
      }
    }

    if (typeof window === 'undefined') return;
    userProfileStore.clear();
    saveRedirectUrl(window.location.pathname + window.location.search);
    try {
      await sessionExpiredStore.enqueue(opts.authProbeUrl ?? url, {
        method: 'GET',
        credentials: 'include',
      });
      // Re-login succeeded and the probe was retried — resume the stream.
      if (closed) return;
      retryMs = 1000;
      scheduleReconnect();
    } catch {
      // Probe retry failed (or still 401) — stay parked; the next user-driven
      // apiFetch 401 will reopen the dialog anyway.
    }
  }

  // Reconnect when tab becomes visible again
  const onVisChangeReconnect = () => {
    if (!closed && visible && !reconnectTimer) {
      retryMs = 1000;
      void connect();
    }
  };
  document.addEventListener('visibilitychange', onVisChangeReconnect);

  void connect();

  return () => {
    closed = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.removeEventListener('visibilitychange', onVisChangeReconnect);
  };
}

// ─── POST one-shot SSE stream ──────────────────────────────────────────────

/**
 * Options for a one-shot POST SSE stream.
 *
 * Unlike `SseConnectionOptions`, this is a single request → stream → close
 * flow with NO reconnection. Used by the AI chat endpoint
 * (POST /api/v1/ai/chat) where the request body carries the user's message
 * and the response is an SSE stream of text-delta/tool-call/finish events.
 */
export interface SsePostStreamOptions {
  /** Full URL of the SSE endpoint (e.g. '/api/v1/ai/chat'). */
  url: string;
  /** JSON body to send as the POST request body. */
  body: unknown;
  /** Called for each SSE event. The `data` field is parsed via extJsonParse. */
  onMessage: (msg: EventSourceMessage) => void;
  /** Called when the connection is opened (HTTP 200 received). */
  onOpen?: (res: Response) => void;
  /** Called when the stream ends (server closes, error, or client abort). */
  onError?: (err: unknown) => void;
  /** Called when the server sends a `close` or `finish` event (graceful end). */
  onClose?: () => void;
  /**
   * Called when the server returns a non-200 status (e.g. 429 rate limited).
   * The response body is parsed as JSON and passed to the callback.
   * If not provided, non-200 status triggers `onError` with a generic message.
   */
  onHttpError?: (status: number, body: unknown) => void;
}

/**
 * Create a one-shot POST SSE stream — sends a POST request with a JSON body
 * and streams the SSE response. No reconnection, no backoff, no visibility
 * awareness (the stream is tied to a single user action, not a long-lived
 * subscription).
 *
 * Reuses the same `@microsoft/fetch-event-source` library and `extJsonParse`
 * BigInt-safe deserialization as `createSseConnection`.
 *
 * Returns a `close()` function that aborts the stream (e.g. when the user
 * closes the chat panel or navigates away).
 *
 * @example
 * ```ts
 * const close = createSsePostStream({
 *   url: '/api/v1/ai/chat',
 *   body: { message: 'How many customers?', conversation_uuid: '...' },
 *   onMessage: (msg) => {
 *     if (msg.event === 'text-delta') {
 *       const data = parseSseData<{ text: string }>(msg.data);
 *       appendToCurrentMessage(data.text);
 *     }
 *   },
 *   onClose: () => { isStreaming = false; },
 * });
 * // User closes panel: close();
 * ```
 */
export function createSsePostStream(opts: SsePostStreamOptions): () => void {
  const { url, body, onMessage, onOpen, onError, onClose, onHttpError } = opts;

  let closed = false;
  const ctrl = new AbortController();

  void (async () => {
    try {
      await fetchEventSource(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', traceparent: currentTraceparent() },
        body: extJsonStringify(body),
        signal: ctrl.signal,

        onopen: async (res) => {
          if (res.ok) {
            onOpen?.(res);
            return;
          }
          // Non-OK status — try to parse the error body as JSON
          let errorBody: unknown;
          try {
            errorBody = await res.text().then((t) => extJsonParse<unknown>(t));
          } catch {
            // Body is not JSON — fall back to text
            errorBody = await res.text().catch(() => null);
          }
          if (onHttpError) {
            onHttpError(res.status, errorBody);
          } else {
            throw new Error(`SSE POST stream failed: ${res.status}`);
          }
          // After onHttpError, abort the stream — no events to read
          ctrl.abort();
        },

        onmessage(msg) {
          if (closed) return;
          // Check for graceful close / finish signals
          if (msg.event === 'close' || msg.event === 'finish') {
            onClose?.();
            ctrl.abort();
            return;
          }
          onMessage(msg);
        },

        onclose() {
          if (!closed) {
            onClose?.();
          }
        },

        onerror(err) {
          ctrl.abort();
          if (closed) throw err; // Stop retry loop if closed
          onError?.(err);
          // Throw to stop fetchEventSource's internal retry loop —
          // one-shot streams do NOT reconnect.
          throw err;
        },
      });
    } catch (err) {
      if (!closed) {
        // fetchEventSource throws when onerror throws — only forward if
        // it's not an abort from our close() function.
        if (!(err instanceof Error && err.name === 'AbortError')) {
          onError?.(err);
        }
      }
    }
  })();

  return () => {
    closed = true;
    ctrl.abort();
  };
}

/**
 * Parse SSE event data using extJsonParse (BigInt-safe).
 * Use this in onMessage handlers to deserialize the `data` field.
 */
export function parseSseData<T = unknown>(data: string): T {
  return extJsonParse<T>(data);
}
