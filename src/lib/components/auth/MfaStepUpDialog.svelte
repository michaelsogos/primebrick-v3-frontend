<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('MfaStepUpDialog');
  import type { RFC7807Error } from '$lib/errors/rfc7807';
  import { Dialog } from '@primebrick/ui';
  import { BorderedDialog } from '@primebrick/ui';
  import { Button } from '@primebrick/ui';
  import { OtpInput } from '@primebrick/ui';
  import { TextInput } from '@primebrick/ui';
  import { ComboSelect } from '@primebrick/ui';
  import { useOtpInput } from '@primebrick/ui';
  import { Label } from '@primebrick/ui';
  import { Spinner } from '$lib/components/ui/spinner';
  import { t } from '$lib/i18n';
  import { apiFetch } from '$lib/api';
  import { pushNotification } from '$lib/errors/app-errors';
  import { ShieldCheck } from '@primebrick/ui/vendor/lucide';
  import { KeyRound } from '@primebrick/ui/vendor/lucide';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';

  // Props:
  //   open: bindable — controls dialog visibility
  //   action: the action being authorized (e.g. "delete")
  //   target_resource: the target resource (e.g. "organizations")
  //   onauthorized: called with the action_authorization_token when verification succeeds
  let {
    open = $bindable(false),
    action,
    target_resource,
    onauthorized,
  }: {
    open: boolean;
    action: string;
    target_resource: string;
    onauthorized?: (token: string) => void;
  } = $props();

  let challengeToken = $state('');
  let availableFactors = $state<Array<{ factor_id: string; factor_type: string; label: string | null }>>([]);
  let factorId = $state('');
  let loading = $state(false);
  let verifying = $state(false);
  let error = $state<string | null>(null);
  const otp = useOtpInput({ onSubmit: () => verify(), disabled: () => verifying });
  // Recovery-code mode — the user types either proof in the same dialog: the
  // 6-digit app code or one backup code (the lost-device path). The code
  // shape IS the method server-side; the wire never changes.
  let useRecovery = $state(false);
  let recoveryCode = $state('');

  // Reset state when dialog opens
  $effect(() => {
    if (open) {
      challengeToken = '';
      availableFactors = [];
      factorId = '';
      otp.reset();
      useRecovery = false;
      recoveryCode = '';
      error = null;
      void initiate();
    }
  });

  async function initiate() {
    loading = true;
    error = null;
    try {
      const resp = await apiFetch('/api/v1/auth/mfa/step-up/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify({ action, target_resource }),
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        error = err.detail || $t('app.auth.mfa_step_up.step_up_initiate_error');
        return;
      }
      const data = await resp.text().then((t) => extJsonParse<{ mfa_challenge_token: string; available_factors: typeof availableFactors }>(t));
      challengeToken = data.mfa_challenge_token;
      availableFactors = data.available_factors;
      factorId = availableFactors[0]?.factor_id ?? '';
    } catch (e) {
      logger.error('[MfaStepUp] Initiate failed:', e);
      error = $t('app.auth.mfa.connection_error');
    } finally {
      loading = false;
    }
  }

  async function verify() {
    const presented = useRecovery ? recoveryCode.trim() : otp.code;
    if (useRecovery ? !presented : otp.code.length !== 6) {
      error = $t('app.auth.mfa.code_required');
      return;
    }
    verifying = true;
    error = null;
    try {
      const resp = await apiFetch('/api/v1/auth/mfa/step-up/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify({
          mfa_challenge_token: challengeToken,
          factor_id: factorId,
          code: presented,
        }),
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        error = err.detail || $t('app.auth.mfa.invalid_code');
        otp.reset();
        return;
      }
      const data = await resp.text().then((t) => extJsonParse<{ action_authorization_token: string }>(t));
      pushNotification({
        impact: 'NONE',
        message: $t('app.auth.mfa_step_up.step_up_authorized'),
        scope: 'auth',
      });
      // Clear before the dialog close re-render: a complete OTP left bound
      // makes PinInput re-fire onComplete in the effect flush → duplicate
      // step-up verify with the consumed challenge token.
      otp.reset();
      recoveryCode = '';
      onauthorized?.(data.action_authorization_token);
      open = false;
    } catch (e) {
      logger.error('[MfaStepUp] Verify failed:', e);
      error = $t('app.auth.mfa.connection_error');
    } finally {
      verifying = false;
    }
  }
</script>

<BorderedDialog bind:open severity="primary" tone="soft" class="sm:max-w-md"
  interactOutsideBehavior="ignore"
  onOpenAutoFocus={(e: Event) => {
    // Focus the OTP hidden input so the user can type/paste without the mouse.
    e.preventDefault();
    document.querySelector<HTMLElement>('[data-pin-input-input]')?.focus();
  }}>
  <Dialog.Header>
      <Dialog.Title class="flex items-center gap-2">
        <ShieldCheck class="size-5 text-primary" />
        {$t('app.auth.mfa_step_up.step_up_title')}
      </Dialog.Title>
      <Dialog.Description>
        {$t('app.auth.mfa_step_up.step_up_description')}
      </Dialog.Description>
    </Dialog.Header>

    {#if loading}
      <div class="flex items-center justify-center py-8">
        <Spinner />
      </div>
    {:else if error && !challengeToken}
      <div class="space-y-4 py-2">
        <p class="text-sm text-destructive">{error}</p>
        <Button onclick={initiate} class="w-full">
          {$t('app.common.retry')}
        </Button>
      </div>
    {:else}
      <div class="space-y-4 py-2">
        <div class="flex items-center gap-2 text-sm text-muted-foreground">
          <KeyRound class="size-4" />
          <span>
            {$t('app.auth.mfa_step_up.step_up_action')}: <strong>{action}</strong> → <strong>{target_resource}</strong>
          </span>
        </div>

        {#if availableFactors.length > 1}
          <div class="space-y-2">
            <Label for="mfa-stepup-factor">{$t('app.auth.mfa_step_up.select_factor')}</Label>
            <ComboSelect
              mode="single"
              bind:value={factorId}
              options={availableFactors.map((f) => ({
                value: f.factor_id,
                label: `${f.label || $t('app.auth.mfa.default_label')} (${f.factor_type})`,
              }))}
              valueField="value"
              labelField="label"
              searchable={false}
              id="mfa-stepup-factor"
            />
          </div>
        {/if}

        <div class="space-y-2">
          {#if useRecovery}
            <Label for="mfa-stepup-recovery">{$t('app.auth.mfa.recovery_code_input')}</Label>
            <TextInput
              id="mfa-stepup-recovery"
              data-testid="mfa-stepup-recovery-input"
              type="text"
              autocomplete="off"
              bind:value={recoveryCode}
              disabled={verifying}
            />
            <p class="text-xs text-muted-foreground">{$t('app.auth.mfa.recovery_code_help')}</p>
          {:else}
            <Label for="mfa-stepup-code">{$t('app.auth.mfa.verify_code')}</Label>
            <OtpInput
              id="mfa-stepup-code"
              data-testid="mfa-stepup-code-input"
              bind:value={otp.code}
              onsubmit={otp.requestSubmit}
              disabled={verifying}
            />
          {/if}
          <button
            type="button"
            class="text-xs text-primary hover:underline"
            data-testid="mfa-stepup-toggle-recovery"
            onclick={() => { useRecovery = !useRecovery; error = null; }}
          >
            {useRecovery ? $t('app.auth.mfa.use_app_code') : $t('app.auth.mfa.use_recovery_code')}
          </button>
        </div>

        {#if error}
          <p class="text-sm text-destructive">{error}</p>
        {/if}

        <Button onclick={verify} disabled={verifying} class="w-full">
          {#if verifying}
            <Spinner class="size-4 mr-2" />
          {/if}
          {$t('app.auth.mfa_step_up.verify_and_authorize')}
        </Button>
      </div>
    {/if}
</BorderedDialog>
