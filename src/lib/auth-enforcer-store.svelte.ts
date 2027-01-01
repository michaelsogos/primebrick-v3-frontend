/**
 * Auth method enforcer store.
 *
 * The enforcer dialog ("you should set up a passkey / MFA") is a ONE-TIME
 * security decision made right after `/auth/me` returns 200 with confirmed
 * data. It is NOT a reactive UI state that tracks every profile mutation.
 *
 * Principle: HIDDEN FIRST, SHOWN ONLY IF SURE.
 *   - `enforcerVisible` defaults to `false` and is set to `true` only by the
 *     layout's onMount, after `/auth/me` returns 200 and `shouldShowEnforcer`
 *     confirms the user genuinely lacks any advanced auth method.
 *   - If `/auth/me` fails (401, network, refresh failure), the flag is never
 *     set → the dialog stays hidden. We do NOT fall back to stale
 *     sessionStorage data or default `has_passkey = false`.
 *   - The flag is cleared (`hideEnforcer()`) when the user completes
 *     enrollment or dismisses the dialog.
 */

import { isWebauthnSupported } from "$lib/webauthn/codec";
import { isMethodAvailable, isMethodRequired, type AuthConfigPublic } from "$lib/auth-config-store.svelte";

/**
 * Module-level singleton state. `visible` is the only field — no profile
 * mirror, no derived values, no reactivity to `userProfileStore`.
 */
export const enforcerState = $state<{ visible: boolean }>({
  visible: false,
});

export const enforcerStore = {
  get visible(): boolean {
    return enforcerState.visible;
  },
};

/** Show the enforcer (called by +layout.svelte after /auth/me confirms it's needed). */
export function showEnforcer(): void {
  enforcerState.visible = true;
}

/** Hide the enforcer (called on enrollment complete or dismiss). */
export function hideEnforcer(): void {
  enforcerState.visible = false;
}

/**
 * Pure decision function — no store reads, no reactivity, no fallbacks.
 * Called once, right after `/auth/me` returns 200, with the actual response
 * values in hand. Returns `true` only when we are SURE the enforcer is
 * needed.
 *
 * Rules (W3.5-B policy matrix — enforcement is PER-METHOD):
 *   1. No config loaded → can't decide → hidden.
 *   2. `has_passkey` or `has_mfa` missing from the response → data
 *      incomplete → hidden (we do NOT default to `false`).
 *   3. REQUIRED ENFORCEMENT — the user lacks a method whose policy is
 *      `required` → show ALWAYS, ignoring any past dismissal. The check is
 *      per-method: owning a passkey never satisfies a required MFA.
 *      (Passkey enforcement additionally needs browser webauthn support —
 *      a physically impossible enrollment cannot be demanded by a dialog.)
 *   4. User has at least one advanced method (passkey OR MFA) and nothing
 *      required is missing → hidden.
 *   5. User has NEITHER → check if there's at least one method they could
 *      enroll (otherwise the dialog is useless) → hidden if nothing to offer.
 *   6. Nothing required missing → show only if not dismissed.
 */
export function shouldShowEnforcer(args: {
  has_passkey?: boolean;
  has_mfa?: boolean;
  dismissed?: boolean;
  config: AuthConfigPublic | null;
}): boolean {
  const { has_passkey, has_mfa, dismissed, config } = args;

  // 1. No config → can't decide
  if (!config) return false;

  // 2. Data incomplete → can't decide (NO fallback to false)
  if (has_passkey === undefined || has_mfa === undefined) return false;

  const webauthnSupported = isWebauthnSupported();
  const canEnrollPasskey = isMethodAvailable(config.passkey_policy) && webauthnSupported;
  const canEnrollMfa = isMethodAvailable(config.mfa_policy);

  // 3. Required enforcement — per-method, dismissal-proof
  const missingRequiredMfa = isMethodRequired(config.mfa_policy) && !has_mfa;
  const missingRequiredPasskey = isMethodRequired(config.passkey_policy) && !has_passkey && webauthnSupported;
  if ((missingRequiredMfa && canEnrollMfa) || (missingRequiredPasskey && canEnrollPasskey)) return true;
  // A required method the user lacks but cannot enroll right now (unsupported
  // browser, or policy required while the other gates fail) still forces the
  // dialog when at least one REQUIRED-and-enrollable method is missing —
  // otherwise enforcement is impossible and we stay hidden rather than trap
  // the user in a dead-end dialog.

  // 4. User has at least one advanced method → no enforcer needed
  if (has_passkey || has_mfa) return false;

  // 5. User has neither — is there at least one method they could enroll?
  if (!canEnrollPasskey && !canEnrollMfa) return false;

  // 6. Nothing required missing → show only if not dismissed
  if (!dismissed) return true;

  return false;
}
