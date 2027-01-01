/**
 * Persistent client cache for the public auth config (`GET /api/v1/auth/config`).
 *
 * Why this exists: the config is public, identical for every user, and changes
 * a few times per year — yet it was fetched on every full page load. Behind a
 * corporate NAT (one shared IP) a Monday-morning office opening the app
 * produces a request spike against the shared rate-limited IP bucket. The
 * cache makes repeat loads cost zero network within the TTL.
 *
 * Contract (ratified 2026-12-15):
 *   - TTL 96h — must survive the weekend or it solves nothing.
 *   - Within the TTL: zero fetches, zero background revalidation.
 *   - The flags are cosmetic UI hints only — enforcement is always server-side,
 *     so staleness can never cause anything worse than a mis-rendered button.
 *   - Logout never invalidates: nothing personal in here.
 *   - A config save in the same browser invalidates (write-through) — the
 *     person who changed it sees it immediately.
 *
 * This module is dependency-free so both `$lib/api.ts` (save-path invalidation)
 * and the store can import it without cycles.
 */

import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";

export const AUTH_CONFIG_CACHE_KEY = "auth_config_cache";
export const AUTH_CONFIG_CACHE_TTL_MS = 96 * 60 * 60 * 1000;

/** Three-level method policy — the W3.5-B matrix vocabulary (closed set). */
export type AuthMethodPolicy = "off" | "optional" | "required";

export interface AuthConfigCachePayload {
  passkey_policy: AuthMethodPolicy;
  mfa_policy: AuthMethodPolicy;
}

interface CacheEnvelope {
  config: AuthConfigCachePayload;
  cached_at: number;
}

function storageOrNull(): Storage | null {
  return typeof localStorage !== "undefined" ? localStorage : null;
}

/** Read the cached config — present only when valid and within the TTL. */
export function readAuthConfigCache(): AuthConfigCachePayload | null {
  const storage = storageOrNull();
  if (!storage) return null;
  const raw = storage.getItem(AUTH_CONFIG_CACHE_KEY);
  if (!raw) return null;
  try {
    const parsed = extJsonParse<CacheEnvelope>(raw);
    // ext-json revives integers as bigint by contract — normalize before arithmetic.
    const cached_at = typeof parsed?.cached_at === "bigint" || typeof parsed?.cached_at === "number" ? Number(parsed.cached_at) : NaN;
    const POLICIES: readonly string[] = ["off", "optional", "required"];
if (!parsed || !Number.isFinite(cached_at) || !parsed.config || !POLICIES.includes(parsed.config.mfa_policy) || !POLICIES.includes(parsed.config.passkey_policy)) {
      return null;
    }
    if (Date.now() - cached_at >= AUTH_CONFIG_CACHE_TTL_MS) return null;
    return parsed.config;
  } catch {
    return null;
  }
}

export function writeAuthConfigCache(config: AuthConfigCachePayload): void {
  const storage = storageOrNull();
  if (!storage) return;
  const envelope: CacheEnvelope = { config, cached_at: Date.now() };
  storage.setItem(AUTH_CONFIG_CACHE_KEY, extJsonStringify(envelope));
}

/** Write-through invalidation — called on successful config saves. */
export function invalidateAuthConfigCache(): void {
  storageOrNull()?.removeItem(AUTH_CONFIG_CACHE_KEY);
}
