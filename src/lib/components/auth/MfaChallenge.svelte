<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('MfaChallenge');
  import { onMount, untrack } from 'svelte';
  import { apiFetch } from '$lib/api';
  import { mapRFC7807ToMessageKey } from '$lib/errors/rfc7807-mapper';
  import type { RFC7807Error } from '$lib/errors/rfc7807';
  import { pushNotification } from '$lib/errors/app-errors';
  import { userProfileStore } from '$lib/user-profile-store.svelte';
  import { Button } from '@primebrick/ui/components/button';
  import { OtpInput } from '@primebrick/ui/components/otp-input';
  import { TextInput } from '@primebrick/ui';
  import { useOtpInput } from '@primebrick/ui/composables/useOtpInput';
  import { Label } from '@primebrick/ui/components/label';
  import { Alert, AlertDescription } from '$lib/components/ui/alert';
  import { Spinner } from '$lib/components/ui/spinner';
  import { t } from '$lib/i18n';
  import { ShieldAlert } from '@primebrick/ui/vendor/lucide';
  import { KeyRound } from '@primebrick/ui/vendor/lucide';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';

  // Props:
  //   mfa_challenge_token: from the login response (mfa_required branch)
  //   available_factors: from the login response
  //   onsuccess: called after successful MFA verification (same contract as LoginForm)
  //   oncancel: called when the user clicks "back" to return to the login form
  let {
    mfa_challenge_token,
    available_factors,
    onsuccess,
    oncancel,
  }: {
    mfa_challenge_token: string;
    available_factors: Array<{ factor_id: string; factor_type: string; label: string | null }>;
    onsuccess?: (data: { success: boolean; user: Record<string, unknown> }) => void;
    oncancel?: () => void;
  } = $props();

  let submitting = $state(false);
  let errorMsg = $state<string | null>(null);
  const otp = useOtpInput({ onSubmit: () => handleVerify(), disabled: () => submitting || !challengeReady });
  // Recovery-code mode — the lost-device path: one backup code typed in place
  // of the app code. The shape of the code IS the method server-side.
  let useRecovery = $state(false);
  let recoveryCode = $state('');

  // The challenge token carried in from the login response may already be
  // stale (page reload, HMR, long idle on this form, BE restart). Every time
  // this form mounts we swap it for a fresh one — the BE verifies the old
  // token's signature (exp ignored) and moves the stashed session tokens to
  // the new challenge. If the stash is gone, verification is impossible and
  // the user must restart password login. Drafts are read-once prop
  // snapshots — untrack says so in code, not in a suppression.
  let challengeToken = $state(untrack(() => mfa_challenge_token));
  let factors = $state(untrack(() => available_factors));
  let challengeReady = $state(false);

  onMount(async () => {
    try {
      const resp = await apiFetch('/api/v1/auth/mfa/challenge/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify({ mfa_challenge_token: mfa_challenge_token }),
      });
      if (resp.ok) {
        const data = await resp.text().then((t) => extJsonParse<{ mfa_challenge_token: string; available_factors: typeof available_factors }>(t));
        challengeToken = data.mfa_challenge_token;
        factors = data.available_factors;
      }
      // On failure we still enable the form with the original token — the
      // verify call will surface the real error (expired/invalid code).
    } catch {
      // Network error — same fallback: keep the original token.
    } finally {
      challengeReady = true;
    }
  });

  // v1: TOTP only — use the first (preferred) factor.
  // When multiple factor types are supported, this will be a selector.
  const factor = $derived(factors[0]);

  async function handleVerify() {
    const presented = useRecovery ? recoveryCode.trim() : otp.code;
    if (useRecovery ? !presented : otp.code.length !== 6) {
      errorMsg = $t('app.auth.login.mfa.code_required');
      return;
    }
    submitting = true;
    errorMsg = null;
    try {
      const response = await apiFetch('/api/v1/auth/mfa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify({
          mfa_challenge_token: challengeToken,
          factor_id: factor.factor_id,
          code: presented,
        }),
      });

      if (!response.ok) {
        const errorData = await response.text().then((t) => extJsonParse<RFC7807Error>(t));
        pushNotification({ ...errorData, toast: false });

        const mappedError = mapRFC7807ToMessageKey({
          status: response.status,
          internal_code: errorData.internal_code,
          detail: errorData.detail,
        });
        if (mappedError) {
          errorMsg = $t(mappedError.key);
        } else {
          errorMsg = errorData.detail || $t('app.auth.login.mfa.invalid_code');
        }
        otp.reset();
        return;
      }

      const data = await response.text().then((t) => extJsonParse<{ success?: boolean; user?: Record<string, unknown> }>(t));
      if (data.success && data.user) {
        userProfileStore.setSession(data.user);
      }
      // Clear before onsuccess triggers re-render/navigation: a complete
      // OTP left bound makes PinInput re-fire onComplete in the effect
      // flush → duplicate verify with the consumed challenge token.
      otp.reset();
      onsuccess?.(data as { success: boolean; user: Record<string, unknown> });
    } catch (error) {
      logger.error('[MFA Verify Error]', error);
      errorMsg = $t('app.auth.login.mfa.connection_error');
    } finally {
      submitting = false;
    }
  }
</script>

<div>
  <div class="space-y-4">
    <div class="flex items-center gap-2 text-sm text-muted-foreground">
      <KeyRound class="size-4" />
      <span>{$t('app.auth.login.mfa.description')}</span>
    </div>

    {#if factor?.label}
      <p class="text-xs text-muted-foreground">{$t('app.auth.login.mfa.factor_label')}: {factor.label}</p>
    {/if}

    <div class="space-y-2">
      {#if useRecovery}
        <Label for="mfa-recovery-input">{$t('app.auth.mfa.recovery_code_input')}</Label>
        <TextInput
          id="mfa-recovery-input"
          data-testid="mfa-recovery-input"
          type="text"
          autocomplete="off"
          bind:value={recoveryCode}
          disabled={submitting || !challengeReady}
        />
        <p class="text-xs text-muted-foreground">{$t('app.auth.mfa.recovery_code_help')}</p>
      {:else}
        <Label for="mfa-code-input">{$t('app.auth.login.mfa.code')}</Label>
        <OtpInput
          id="mfa-code-input"
          data-testid="mfa-code-input"
          bind:value={otp.code}
          onsubmit={otp.requestSubmit}
          disabled={submitting || !challengeReady}
        />
      {/if}
      <button
        type="button"
        class="text-xs text-primary hover:underline"
        data-testid="mfa-toggle-recovery"
        onclick={() => { useRecovery = !useRecovery; errorMsg = null; }}
      >
        {useRecovery ? $t('app.auth.mfa.use_app_code') : $t('app.auth.mfa.use_recovery_code')}
      </button>
    </div>

    <Button type="button" data-testid="mfa-verify-button" class="w-full" disabled={submitting || !challengeReady} onclick={handleVerify}>
      {#if submitting}
        <Spinner class="mr-2" />
      {/if}
      {submitting ? $t('app.auth.login.mfa.verifying') : $t('app.auth.login.mfa.verify')}
    </Button>

    <Button type="button" variant="ghost" class="w-full" onclick={() => oncancel?.()}>
      {$t('app.auth.login.mfa.back')}
    </Button>

    {#if errorMsg}
      <Alert variant="destructive" class="mt-4">
        <ShieldAlert class="size-4" />
        <AlertDescription>{errorMsg}</AlertDescription>
      </Alert>
    {/if}
  </div>
</div>
