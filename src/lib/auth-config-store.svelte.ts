/**
 * Auth config store — fetches the public auth configuration from the BE
 * (`GET /api/v1/auth/config`) and exposes the flags the FE needs to decide
 * which login methods to show.
 *
 * Uses the same pattern as `user-profile-store.svelte.ts`: the `$state` is
 * exported directly as a module-level singleton, ensuring reactivity works
 * across components.
 *
 * If the fetch fails (BE unreachable, config not loaded), every method is
 * treated as absent — fail closed (inert never active).
 */

import { apiFetch } from "$lib/api";
import { readAuthConfigCache, writeAuthConfigCache, type AuthMethodPolicy } from "$lib/auth-config-cache";
import { extJsonParse } from '$lib/api-ext';

/** Three-level auth method policy — mirrors the BE badge values verbatim. */
export type { AuthMethodPolicy };

export interface AuthConfigPublic {
  passkey_policy: AuthMethodPolicy;
  mfa_policy: AuthMethodPolicy;
}

/**
 * Fail-closed availability: the method exists in this deployment only when
 * the policy is exactly optional|required. Mirrors the BE predicate —
 * garbage or absence degrades to inert, never to active.
 */
export function isMethodAvailable(policy: string | undefined): boolean {
  return policy === "optional" || policy === "required";
}

/** Exact-match requirement — garbage or absence never enforces. */
export function isMethodRequired(policy: string | undefined): boolean {
  return policy === "required";
}

// Export the $state directly — same pattern as userProfileState.
export const authConfigState = $state<{
  config: AuthConfigPublic | null;
  loaded: boolean;
}>({
  config: null,
  loaded: false,
});

let loadStarted = false;

export async function loadAuthConfig(): Promise<void> {
  if (loadStarted) return;
  loadStarted = true;
  try {
    const cached = readAuthConfigCache();
    if (cached) {
      authConfigState.config = cached;
      return;
    }
    const resp = await apiFetch("/api/v1/auth/config");
    if (resp.ok) {
      const config = await resp.text().then((t) => extJsonParse<AuthConfigPublic>(t));
      authConfigState.config = config;
      if (config) writeAuthConfigCache(config);
    }
  } catch {
    // Fail closed — config stays null, flags are all false
  } finally {
    authConfigState.loaded = true;
  }
}

export const authConfigStore = {
  get passkey_policy(): AuthMethodPolicy | undefined {
    return authConfigState.config?.passkey_policy;
  },
  get mfa_policy(): AuthMethodPolicy | undefined {
    return authConfigState.config?.mfa_policy;
  },
  /** Passkey enrollment/sign-in exists in this deployment (fail-closed). */
  get passkey_available(): boolean {
    return isMethodAvailable(authConfigState.config?.passkey_policy);
  },
  /** MFA exists in this deployment (fail-closed). */
  get mfa_available(): boolean {
    return isMethodAvailable(authConfigState.config?.mfa_policy);
  },
  get passkey_required(): boolean {
    return isMethodRequired(authConfigState.config?.passkey_policy);
  },
  get mfa_required(): boolean {
    return isMethodRequired(authConfigState.config?.mfa_policy);
  },
  get loaded(): boolean {
    return authConfigState.loaded;
  },
  load: loadAuthConfig,
};
