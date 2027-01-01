<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('AuthMethodsPromptDialog');
  import { Dialog } from '@primebrick/ui';
  import { BorderedDialog } from '@primebrick/ui';
  import { Button } from '@primebrick/ui';
  import { Checkbox } from '@primebrick/ui';
  import { Choicebox } from '@primebrick/ui';
  import { t } from '$lib/i18n';
  import { apiFetch } from '$lib/api';
  import { extJsonParse } from '$lib/api-ext';
  import { userProfileStore } from '$lib/user-profile-store.svelte';
  import { authConfigState, isMethodAvailable, isMethodRequired } from '$lib/auth-config-store.svelte';
  import { isWebauthnSupported } from '$lib/webauthn/codec';
  import { enforcerStore, hideEnforcer } from '$lib/auth-enforcer-store.svelte';
  import { sessionExpiredStore } from '$lib/auth/session-expired-store.svelte';
  import { pushNotification } from '$lib/errors/app-errors';
  import { authErrorKeyFor } from '$lib/auth/error-copy';
  import type { RFC7807Error } from '$lib/errors/rfc7807';
  import { ShieldCheck } from '@primebrick/ui/vendor/lucide';
  import { Fingerprint } from '@primebrick/ui/vendor/lucide';
  import { Smartphone } from '@primebrick/ui/vendor/lucide';
  import PasskeyEnrollmentSection from './PasskeyEnrollmentSection.svelte';
  import MfaEnrollmentSection from './MfaEnrollmentSection.svelte';

  // ─── State ──────────────────────────────────────────────────────────────────
  // `open` is bound to the dialog component. It mirrors `enforcerStore.visible`
  // — the dialog is shown/hidden by the store flag, NOT by reactive derived
  // values from the profile store. The decision to show was made once, in
  // +layout.svelte onMount, right after /auth/me returned 200 with confirmed
  // data. See auth-enforcer-store.svelte.ts for the rationale.
  let open = $state(enforcerStore.visible);
  let dismissing = $state(false);
  let dontAskAgain = $state(false);
  let bump = $state(false);
  // Selected method: 'passkey' | 'mfa' | null (null = method selector visible)
  let selectedMethod = $state<'passkey' | 'mfa' | null>(null);

  // Sync `open` with the store flag. The store is the single source of truth
  // for visibility — set once by the layout, cleared by enrollment/dismiss.
  // The session-expired login dialog takes absolute precedence: while it is
  // open the enforcer must not render — two modal dialogs share the same
  // z-index and the enforcer's overlay would swallow pointer/keyboard events
  // meant for the login form.
  $effect(() => {
    open = enforcerStore.visible && !sessionExpiredStore.isOpen;
    if (open) {
      // Reset method selection when dialog opens.
      // Exactly ONE required method ⇒ auto-select it (no method selector);
      // both-or-neither required ⇒ the user picks the order themselves.
      selectedMethod = passkeyRequired && !mfaRequired ? 'passkey' : mfaRequired && !passkeyRequired ? 'mfa' : null;
    }
  });

  function handleInteractOutside(event: PointerEvent) {
    event.preventDefault();
    bump = true;
    setTimeout(() => (bump = false), 400);
  }

  // ─── Config-derived UI flags ────────────────────────────────────────────────
  // These come from authConfigState (loaded once from /auth/config, stable for
  // the session). They drive which choicebox items / buttons to render — NOT
  // whether the dialog should show (that's the store's job).
  const passkeyRequired = $derived(isMethodRequired(authConfigState.config?.passkey_policy));
  const mfaRequired = $derived(isMethodRequired(authConfigState.config?.mfa_policy));
  // Any required method ⇒ the dialog is enforcement, never a suggestion:
  // no dismiss affordances, no close-without-enrollment paths.
  const anyRequired = $derived(passkeyRequired || mfaRequired);
  const webauthnSupported = $derived(isWebauthnSupported());

  // Which methods can the user enroll? (config + browser capability)
  // Used to decide which choicebox items to render. The dialog is only visible
  // when the user has NEITHER method, so both of these being true means both
  // items show; if only one is available, only that item shows.
  const canEnrollPasskey = $derived(isMethodAvailable(authConfigState.config?.passkey_policy) && webauthnSupported);
  const canEnrollMfa = $derived(isMethodAvailable(authConfigState.config?.mfa_policy));

  // ─── Actions ────────────────────────────────────────────────────────────────
  /**
   * Enrollment completed — close ONLY when no required method is still
   * missing. The possession truth is re-read from the server (/auth/me):
   * in the matrix world enrolling one method never implies the enforcement
   * is satisfied — both passkey_policy and mfa_policy can be required at
   * once, and the dialog persists for the second enrollment.
   */
  async function handleEnrollmentComplete() {
    try {
      const resp = await apiFetch('/api/v1/auth/me');
      if (resp.ok) {
        const me = (await resp.text().then((txt) => extJsonParse(txt))) as { has_passkey?: boolean; has_mfa?: boolean };
        const stillMissing =
          (passkeyRequired && me.has_passkey !== true) || (mfaRequired && me.has_mfa !== true);
        if (!stillMissing) {
          hideEnforcer();
          selectedMethod = null;
          return;
        }
      }
    } catch (error) {
      logger.error('[AuthMethodsPromptDialog] post-enrollment recompute failed:', error);
    }
    // Still missing a required method (or the recompute is inconclusive — in
    // the required world inconclusive never closes): reset to the selector
    // for the remaining enrollment.
    selectedMethod = null;
  }

  async function dismissPrompt() {
    if (dismissing) return;
    dismissing = true;
    try {
      // Only persist the dismissal if the user checked "don't ask me again"
      if (dontAskAgain) {
        const resp = await apiFetch('/api/v1/auth/me/dismiss-auth-method-enforcer', {
          method: 'POST',
        });

        if (resp.ok) {
          // Update the profile store so the dismissed flag is persisted
          // for the current session (the BE already stored it).
          const profile = userProfileStore.current;
          if (profile) {
            userProfileStore.set({
              ...profile,
              auth_method_enforcer_dismissed: true,
            });
          }
          hideEnforcer();
        } else {
          // Server REFUSED the dismissal (required enforcement, or any
          // server-side verdict): the dialog stays open — closing anyway
          // would make the enforcement a UI suggestion. Surface the refusal
          // in the user's language when the code is a known contract.
          const err = (await resp.text().then((txt) => extJsonParse(txt)).catch(() => null)) as RFC7807Error | null;
          const key = authErrorKeyFor(err);
          pushNotification({
            impact: 'HIGH',
            title: key ? $t(key) : (err?.title ?? $t('app.auth.auth_method_enforcer.dismiss_refused')),
            detail: key ? undefined : err?.detail,
          });
        }
      } else {
        // Session-only dismissal ("remind me later"): nothing is persisted —
        // the enforcer returns at the next login. Reachable ONLY in the
        // optional world: under any required policy the dismiss affordances
        // do not render at all.
        hideEnforcer();
      }
    } catch (error) {
      logger.error('[AuthMethodsPromptDialog] Failed to dismiss:', error);
    } finally {
      dismissing = false;
      dontAskAgain = false;
    }
  }
</script>

<BorderedDialog
  bind:open
  severity="primary"
  tone="soft"
  showCloseButton={false}
  escapeKeydownBehavior="ignore"
  onInteractOutside={handleInteractOutside}
  class="sm:max-w-md {bump ? 'dialog-bump' : ''}"
>
  <Dialog.Header>
    <Dialog.Title class="flex items-center gap-2">
      <ShieldCheck class="size-5 text-primary" />
      {$t('app.auth.auth_method_enforcer.title')}
    </Dialog.Title>
    <Dialog.Description>
      {$t('app.auth.auth_method_enforcer.description')}
    </Dialog.Description>
  </Dialog.Header>

  <div class="space-y-4 py-2">
    {#if passkeyRequired && !mfaRequired}
      <!-- solo passkey required: enrollment diretto, nessuna via di fuga -->
      <PasskeyEnrollmentSection oncomplete={handleEnrollmentComplete} />
    {:else if mfaRequired && !passkeyRequired}
      <!-- solo mfa required: enrollment diretto, nessuna via di fuga -->
      <MfaEnrollmentSection oncomplete={handleEnrollmentComplete} />
    {:else if selectedMethod === null}
      <!-- Method selector: user picks passkey or MFA -->
      <Choicebox.Root value="" onValueChange={(v) => (selectedMethod = v as 'passkey' | 'mfa')}>
        {#if canEnrollPasskey}
          <Choicebox.Item value="passkey">
            <Choicebox.Title class="flex items-center gap-2">
              <Fingerprint class="size-4 text-primary" />
              {$t('app.auth.auth_method_enforcer.method_passkey')}
            </Choicebox.Title>
            <Choicebox.Description>
              {$t('app.auth.auth_method_enforcer.method_passkey_desc')}
            </Choicebox.Description>
          </Choicebox.Item>
        {/if}
        {#if canEnrollMfa}
          <Choicebox.Item value="mfa" data-testid="auth-method-enforcer-choice-mfa">
            <Choicebox.Title class="flex items-center gap-2">
              <Smartphone class="size-4 text-primary" />
              {$t('app.auth.auth_method_enforcer.method_mfa')}
            </Choicebox.Title>
            <Choicebox.Description>
              {$t('app.auth.auth_method_enforcer.method_mfa_desc')}
            </Choicebox.Description>
          </Choicebox.Item>
        {/if}
      </Choicebox.Root>
    {:else if selectedMethod === 'passkey'}
      <!-- Passkey enrollment section -->
      <div class="space-y-2">
        <button
          type="button"
          class="text-xs text-muted-foreground hover:text-foreground underline"
          onclick={() => (selectedMethod = null)}
        >
          ← {$t('app.auth.auth_method_enforcer.back_to_methods')}
        </button>
        <PasskeyEnrollmentSection oncomplete={handleEnrollmentComplete} />
      </div>
    {:else if selectedMethod === 'mfa'}
      <!-- MFA enrollment section (inline QR/verify — Option B) -->
      <div class="space-y-2">
        <button
          type="button"
          class="text-xs text-muted-foreground hover:text-foreground underline"
          onclick={() => (selectedMethod = null)}
        >
          ← {$t('app.auth.auth_method_enforcer.back_to_methods')}
        </button>
        <MfaEnrollmentSection oncomplete={handleEnrollmentComplete} />
      </div>
    {/if}

    <!-- Don't ask me again checkbox — mai nel mondo required -->
    {#if !anyRequired}
      <div class="flex items-start space-x-2 pt-2">
        <Checkbox
          id="dont_ask_again"
          bind:checked={dontAskAgain}
          tone="primary"
          class="data-[state=unchecked]:border-primary-gradient-popover mt-0.5"
        />
        <label for="dont_ask_again" class="text-sm font-medium leading-snug text-muted-foreground peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
          {$t('app.auth.auth_method_enforcer.dont_ask_again')}
        </label>
      </div>
    {/if}
  </div>

  <!-- Footer: dismiss button — mai nel mondo required -->
  {#if !anyRequired}
    <Dialog.Footer class="gap-2 sm:space-x-0">
      <Button
        variant="secondary-outline"
        data-testid="auth-method-enforcer-dismiss-button"
        onclick={dismissPrompt}
        disabled={dismissing}
      >
        {$t('app.auth.auth_method_enforcer.dismiss_button')}
      </Button>
    </Dialog.Footer>
  {/if}
</BorderedDialog>
