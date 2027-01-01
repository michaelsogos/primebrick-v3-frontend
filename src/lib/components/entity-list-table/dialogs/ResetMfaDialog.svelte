<script lang="ts" generics="TRow extends Record<string, unknown>">
  import { t } from '$lib/i18n';
  import { Button } from '@primebrick/ui';
  import { Label } from '@primebrick/ui';
  import { Dialog } from '@primebrick/ui';
  import { BorderedDialog } from '@primebrick/ui';
  import { Checkbox } from '@primebrick/ui';
  import { Textarea } from '@primebrick/ui';
  import { pushNotification } from '$lib/errors/app-errors';
  import { apiFetch } from '$lib/api';
  import type { RFC7807Error } from '$lib/errors/rfc7807';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';
  import { actionColorButtonVariant } from '@primebrick/ui';
  import { useMfaStepUp } from '$lib/composables/useMfaStepUp.svelte';
  import MfaStepUpDialog from '$lib/components/auth/MfaStepUpDialog.svelte';
  import type { ActionChrome } from '../types';

  interface ResetMfaDialogProps<TRow extends Record<string, unknown>> {
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    row: TRow | null;
    uid: string;
    /** The `reset_mfa` custom action's own chrome — the row CTA and this
     *  dialog share the same meta color by construction. */
    chrome?: ActionChrome;
  }

  let {
    open = $bindable(),
    onOpenChange,
    row,
    uid,
    chrome,
  }: ResetMfaDialogProps<TRow> = $props();

  let severity = $derived(chrome?.color ?? 'destructive');

  let reason = $state('');
  // Pre-checked by ratified design (W3.5-C): a lost/stolen phone usually
  // carries the passkey too — the operator consciously unchecks, never
  // forgets to check.
  let includePasskeys = $state(true);
  let isSubmitting = $state(false);

  const stepUp = useMfaStepUp();

  $effect(() => {
    if (open) {
      reason = '';
      includePasskeys = true;
    }
  });

  let canSubmit = $derived(reason.trim().length > 0 && !isSubmitting);

  async function handleSubmit() {
    if (!row || !canSubmit) return;
    const uuid = String((row as Record<string, unknown>)[uid]);
    if (!uuid) return;
    const version = (row as Record<string, unknown>).version;

    isSubmitting = true;
    try {
      const res = await stepUp.executeWithToken(
        (token) =>
          apiFetch(`/api/v1/auth/users/${uuid}/reset-mfa?version=${version}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { 'X-MFA-Action-Authorization': token } : {}),
            },
            body: extJsonStringify({ reason: reason.trim(), include_passkeys: includePasskeys }),
          }),
        { action: 'reset_mfa', target_resource: 'user_profiles' },
      );

      // Quiet abort: the operator dismissed the step-up dialog — the op
      // never ran, no failure notification (composable contract).
      if (res.status === 499) return;

      if (!res.ok) {
        const errData = await res.text().then((t) => extJsonParse<unknown>(t)) as RFC7807Error & Record<string, unknown>;
        pushNotification(errData);
        return;
      }

      pushNotification({
        impact: 'LOW',
        messageKey: 'system.settings.users.reset_mfa_success',
        scope: $t('system.settings.users.reset_mfa'),
        toast: true,
      });
      onOpenChange?.(false);
      open = false;
    } catch (e) {
      pushNotification({
        impact: 'HIGH',
        messageKey: 'system.settings.users.reset_mfa_failed',
        scope: $t('system.settings.users.reset_mfa'),
        detail: e instanceof Error ? e.message : String(e),
        toast: true,
      });
    } finally {
      isSubmitting = false;
    }
  }

  function handleCancel() {
    open = false;
    onOpenChange?.(false);
  }
</script>

<BorderedDialog bind:open={open} {onOpenChange} {severity} class="sm:max-w-md" showCloseButton={false}>
  <Dialog.Header class="pb-4">
    <Dialog.Title>{$t('system.settings.users.reset_mfa_title')}</Dialog.Title>
    <Dialog.Description>{$t('system.settings.users.reset_mfa_description')}</Dialog.Description>
  </Dialog.Header>
  <div class="space-y-4 py-2">
    <div class="space-y-2">
      <Label for="reset-mfa-reason" class="text-sm font-medium leading-none">
        {$t('system.settings.users.reset_mfa_reason')}
        <span class="text-destructive">*</span>
      </Label>
      <Textarea
        id="reset-mfa-reason"
        bind:value={reason}
        placeholder={$t('system.settings.users.reset_mfa_reason_placeholder')}
        disabled={isSubmitting}
        rows={3}
      />
    </div>
    <div class="flex items-start gap-3 pt-1">
      <Checkbox
        id="reset-mfa-include-passkeys"
        checked={includePasskeys}
        onCheckedChange={(checked) => { includePasskeys = checked === true; }}
        disabled={isSubmitting}
        class="mt-1"
      />
      <div class="min-w-0">
        <Label for="reset-mfa-include-passkeys" class="text-sm font-medium leading-none">
          {$t('system.settings.users.reset_mfa_include_passkeys')}
        </Label>
      </div>
    </div>
  </div>
  <Dialog.Footer class="gap-2 sm:space-x-0">
    <Button
      variant="secondary-outline"
      class="hover:scale-105 transition-all"
      onclick={handleCancel}
      disabled={isSubmitting}
    >
      {$t('app.common.cancel')}
    </Button>
    <Button
      variant={actionColorButtonVariant(severity)}
      class="hover:scale-105 transition-all"
      onclick={handleSubmit}
      disabled={!canSubmit}
    >
      {#if isSubmitting}
        {$t('app.common.saving')}
      {:else}
        {$t('system.settings.users.reset_mfa_confirm')}
      {/if}
    </Button>
  </Dialog.Footer>
</BorderedDialog>

<MfaStepUpDialog
  bind:open={stepUp.dialogOpen}
  action={stepUp.pendingAction}
  target_resource={stepUp.pendingTargetResource}
  onauthorized={stepUp.handleAuthorized}
/>
