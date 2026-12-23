/**
 * session-check — local session state helpers shared between `api.ts`
 * (401 retry/refresh path) and the login page boot.
 *
 * The session mirror lives in `sessionStorage['user']` (written on login
 * and refresh via `userProfileStore.setSession` — session fields ONLY;
 * identity is owned by `/auth/me`). `expires_at` lets the FE check
 * token validity client-side — no `/auth/me` round-trip needed. The
 * refresh cookie (HttpOnly) is the authoritative cross-tab channel.
 */

import { userProfileStore } from '$lib/user-profile-store.svelte';
import { extJsonParse } from '$lib/api-ext';
import { toDisplayString } from '@primebrick/ui';
import { createLogger } from '$lib/observability/logger';

const logger = createLogger('session-check');

// Concurrency control for token refresh — multiple simultaneous callers
// wait on the same refresh operation.
let refreshPromise: Promise<void> | null = null;

/**
 * Check if there is a local user session in sessionStorage.
 * NOTE: sessionStorage is per-tab — a fresh tab has no local session even
 * when the HttpOnly refresh cookie is still valid; callers that need to
 * cover that case should attempt {@link triggerRefresh}.
 */
export function hasLocalSession(): boolean {
  if (typeof window === 'undefined') return false;

  try {
    const userStr = sessionStorage.getItem('user');
    if (!userStr) return false;

    const user = extJsonParse(userStr) as Record<string, unknown>;
    // Consider session valid if it has at least an idp_code or username
    return !!(user.idp_code || user.username);
  } catch {
    return false;
  }
}

/**
 * Check if the access token is expired by comparing expiresAt from session storage.
 * Supports both expires_at (new snake_case) and expiresAt (old camelCase) for soft migration.
 * Missing/invalid data counts as expired — the refresh path self-heals and
 * rewrites a complete `user` on success.
 */
export function isTokenExpired(): boolean {
  if (typeof window === 'undefined') return true;

  try {
    const userStr = sessionStorage.getItem('user');
    if (!userStr) return true;

    const user = extJsonParse(userStr) as Record<string, unknown>;
    // Support both expires_at (new snake_case) and expiresAt (old camelCase) for soft migration
    const expiresAt = user.expires_at || user.expiresAt;
    if (!expiresAt) return true;

    // Add 30 seconds buffer to account for clock skew.
    // `expires_at` may arrive as bigint via ext-json — ms-epoch arithmetic
    // requires a plain number.
    const now = Date.now();
    return Number(expiresAt) - 30000 < now;
  } catch {
    return true;
  }
}

/**
 * Refresh the access token by calling the backend refresh endpoint.
 * Updates session storage with new user data on success.
 */
export async function refreshAccessToken(): Promise<void> {
  try {
    const response = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.text().then((t) => extJsonParse<{ detail?: string; internal_code?: string }>(t));
      // Carry the RFC7807 machine code on the error so the single log point
      // in the catch can classify the failure without re-parsing.
      const failure = new Error(errorData.detail || 'Token refresh failed') as Error & { internal_code?: string };
      if (errorData.internal_code) failure.internal_code = errorData.internal_code;
      throw failure;
    }

    const data = await response.text().then((t) => extJsonParse<{ success?: boolean; user?: Record<string, unknown> }>(t));

    // Update the session mirror — session fields ONLY (username, idp_code,
    // expires_at, roles, organization). A raw sessionStorage replace here
    // would bypass the store's merge + $state and let JWT claims overwrite
    // the /auth/me-owned identity (the bug this fixes).
    if (data.success && data.user) {
      userProfileStore.setSession(data.user);
      logger.info('[Token Refresh] Successfully refreshed token');
    }
  } catch (error) {
    // Single classified log point — one failure, one rendering.
    // REFRESH_TOKEN_MISSING is the EXPECTED state for an anonymous visitor:
    // the probe is mandatory because the HttpOnly cookie is invisible to JS,
    // so a missing-token answer is a normal state transition (→ login form),
    // not an error. Everything else (network down, 5xx, malformed payload,
    // expired/revoked token) is a real failure and is logged exactly once.
    const code = (error as { internal_code?: string }).internal_code;
    if (code !== 'REFRESH_TOKEN_MISSING') {
      const detail = error instanceof Error ? error.message : toDisplayString(error);
      logger.error(`[Token Refresh] failed: ${detail}${code ? ` (${code})` : ''}`);
    }
    throw error;
  }
}

/**
 * Trigger token refresh with concurrency control.
 * Multiple simultaneous calls will wait for the same refresh operation.
 */
export async function triggerRefresh(): Promise<void> {
  if (!refreshPromise) {
    refreshPromise = refreshAccessToken().finally(() => {
      refreshPromise = null;
    });
  }
  await refreshPromise;
}
