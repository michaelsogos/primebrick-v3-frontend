/**
 * Localized copy for stable auth-domain internal codes.
 *
 * The error wire (RFC 7807) carries human-authored English title/detail plus
 * the machine-stable `internal_code`. The English detail is the operator
 * fallback — a UI rendered in another language must never leak it raw when
 * the code is a KNOWN, stable contract. This module maps those codes to
 * translation keys; unknown codes fall through to the server detail exactly
 * as before.
 *
 * The translations live in the engine (seeded server-side) — keys below must
 * exist there or the fallback chain renders the key itself.
 */
import type { RFC7807Error } from '$lib/errors/rfc7807';

const AUTH_ERROR_KEY_BY_CODE: Record<string, string> = {
  MFA_ALREADY_ENROLLED: 'app.auth.mfa.already_enrolled',
  MFA_REQUIRED: 'app.auth.auth_method_enforcer.dismiss_refused_mfa',
  PASSKEY_REQUIRED: 'app.auth.auth_method_enforcer.dismiss_refused_passkey',
};

/**
 * Resolve the translation key for a known auth error code, or null when the
 * code is unknown (caller then falls back to the server detail).
 */
export function authErrorKeyFor(err: RFC7807Error | null | undefined): string | null {
  const code = err?.internal_code;
  if (!code) return null;
  return AUTH_ERROR_KEY_BY_CODE[code] ?? null;
}
