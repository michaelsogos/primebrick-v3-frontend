/**
 * Auth-methods invalidation store.
 *
 * Enrollment or removal of an advanced auth method (passkey, TOTP MFA) is a
 * state change that concerns every mounted management surface — not only the
 * component that performed it. The canonical case: the auth-method enforcer
 * dialog completes an enrollment while the credentials page is mounted
 * underneath it (fast navigation beats the async enforcer decision). Without
 * an invalidation channel the underlying list stayed stale until a manual
 * reload — measured in the W3.5-A browser proof.
 *
 * Mechanism: a monotonically increasing version counter. Producers bump it
 * on every successful enrollment/removal; consumers reload when the version
 * they observe changes. Deliberately not a mirror of the factors themselves
 * — ownership of the data stays with each surface, this is only the "something
 * changed" signal.
 */

const state = $state<{ version: number }>({ version: 0 });

export const authMethodsInvalidationStore = {
  get version(): number {
    return state.version;
  },
};

/** Signal that the user's auth-method set changed (enrollment or removal). */
export function bumpAuthMethodsVersion(): void {
  state.version += 1;
}
