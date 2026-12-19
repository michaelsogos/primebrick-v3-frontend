<script lang="ts">
  /**
   * KmsCeremonyDialog — the guided KMS anchor ceremony (M8, piece 11 ratified
   * shape). Host-shell-only by construction: no remote module ever runs the
   * genesis ceremony, so this component is legitimately FE-local.
   *
   * The guided flow, never a bare popup:
   *   recipients → (REAL step-up MFA) → VL1 copy-forced capture → VL2 per-share
   *   delivery proofs → completion.
   *
   * Resumption is first-class (VL2 is async multi-day by design): when opened
   * with a pending observation the dialog lands exactly where custody left it
   * — vl1_acked → VL2 directly, the passphrase NEVER re-shown; initiated →
   * the interrupted state, because a never-captured passphrase can never be
   * re-displayed and the only honest path is discard-and-restart.
   */
  import { t } from '$lib/i18n';
  import { Dialog } from '@primebrick/ui';
  import { BorderedDialog } from '@primebrick/ui';
  import { Button } from '@primebrick/ui';
  import { TextInput } from '@primebrick/ui';
  import { Label } from '@primebrick/ui';
  import { CopyButton } from '@primebrick/ui';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Vault } from '@primebrick/ui/vendor/lucide';
  import { ShieldCheck } from '@primebrick/ui/vendor/lucide';
  import { KeyRound } from '@primebrick/ui/vendor/lucide';
  import { Mail } from '@primebrick/ui/vendor/lucide';
  import { TriangleAlert } from '@primebrick/ui/vendor/lucide';
  import { CircleCheck } from '@primebrick/ui/vendor/lucide';
  import { apiFetch } from '$lib/api';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';
  import { pushNotification } from '$lib/errors/app-errors';
  import { useMfaStepUp } from '$lib/composables/useMfaStepUp.svelte';
  import MfaStepUpDialog from '$lib/components/auth/MfaStepUpDialog.svelte';

  interface PendingRecipient {
    share_index: number;
    recipient: string;
    confirmed: boolean;
  }

  interface PendingObservation {
    ceremony_id: string;
    phase: 'initiated' | 'vl1_acked';
    threshold: number;
    initiated_at: string;
    recipients: PendingRecipient[];
    kind?: 'genesis' | 'rotation';
    rotation_generation?: number;
  }

  let {
    open = $bindable(false),
    kind = 'genesis',
    pending = null,
    oncompleted,
    onclosed,
  }: {
    open: boolean;
    /** Ceremony kind — the copy/endpoint pivot. Rotation is the piece-10
     *  re-keying ceremony: same guided chrome, rotation-specific truth. */
    kind?: 'genesis' | 'rotation';
    pending?: PendingObservation | null;
    oncompleted?: () => void;
    onclosed?: () => void;
  } = $props();

  type Step = 'recipients' | 'vl1' | 'vl2' | 'complete' | 'interrupted';

  interface Vl2Row {
    share_index: number;
    recipient: string;
    code: string;
    confirmed: boolean;
    error: boolean;
    busy: boolean;
  }

  const KMS = '/svc/galahad/api/v1/actions';
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  const stepUp = useMfaStepUp();

  let step = $state<Step>('recipients');
  let recipients = $state<string[]>(['', '', '']);
  let passphrase = $state('');
  let vl2Rows = $state<Vl2Row[]>([]);
  let initiating = $state(false);
  let vl1Busy = $state(false);
  let aborting = $state(false);

  const recipientsValid = $derived(recipients.every((r) => EMAIL_RE.test(r.trim())));
  const effectiveKind = $derived<'genesis' | 'rotation'>(pending?.kind ?? kind);

  // Opening the dialog decides the entry step from ground truth — never from
  // what the operator last saw. Resumption IS the multi-day VL2 shape.
  $effect(() => {
    if (!open) return;
    passphrase = '';
    recipients = ['', '', ''];
    vl2Rows = [];
    if (pending && pending.phase === 'vl1_acked') {
      vl2Rows = pending.recipients
        .slice()
        .sort((a, b) => a.share_index - b.share_index)
        .map((r) => ({
          share_index: r.share_index,
          recipient: r.recipient,
          code: '',
          confirmed: r.confirmed,
          error: false,
          busy: false,
        }));
      step = 'vl2';
    } else if (pending && pending.phase === 'initiated') {
      step = 'interrupted';
    } else {
      step = 'recipients';
    }
  });

  function close() {
    open = false;
    onclosed?.();
  }

  async function initiate() {
    if (!recipientsValid || initiating) return;
    initiating = true;
    try {
      const emails = recipients.map((r) => r.trim());
      // the endpoint/step-up pivot — genesis births, rotation re-keys; the
      // guided chrome is shared, the machine contracts differ.
      const rotation = effectiveKind === 'rotation';
      const resp = await stepUp.executeWithToken(
        (token) =>
          apiFetch(`${KMS}/${rotation ? 'kms-rotation-initiate' : 'kms-ceremony-initiate'}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { 'X-MFA-Action-Authorization': token } : {}),
            },
            body: extJsonStringify({ recipients: emails }),
          }),
        { action: rotation ? 'rotate' : 'initialize', target_resource: 'kms_anchor' },
      );
      if (resp.status === 499) return; // step-up dismissed — quiet abort
      if (!resp.ok) {
        const err = await resp.text().then((x) => extJsonParse<{ detail?: string }>(x)).catch(() => null);
        pushNotification({
          impact: 'HIGH',
          messageKey: 'app.common.save_failed',
          scope: $t('system.settings.custody.dialog.title'),
          detail: err?.detail ?? `HTTP ${resp.status}`,
        });
        return;
      }
      const data = await resp.text().then((x) => extJsonParse<{ passphrase: string }>(x));
      passphrase = data.passphrase;
      step = 'vl1';
    } catch (err) {
      pushNotification({
        impact: 'HIGH',
        messageKey: 'app.common.save_failed',
        scope: $t('system.settings.custody.dialog.title'),
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      initiating = false;
    }
  }

  /** The copy IS the VL1 ack (piece 11 ratified: responsibility transfer is
   *  explicit — the first copy passes VL1). Fires only on clipboard success:
   *  a capture that never landed in the clipboard can never ack. */
  async function handleVl1Copied(status: 'success' | 'failure' | undefined) {
    if (status !== 'success' || vl1Busy) return;
    vl1Busy = true;
    try {
      const resp = await apiFetch(`${KMS}/kms-ceremony-vl1-ack`, { method: 'POST' });
      if (!resp.ok) {
        const err = await resp.text().then((x) => extJsonParse<{ detail?: string }>(x)).catch(() => null);
        pushNotification({
          impact: 'HIGH',
          messageKey: 'app.common.save_failed',
          scope: $t('system.settings.custody.dialog.title'),
          detail: err?.detail ?? `HTTP ${resp.status}`,
        });
        return;
      }
      const emails = recipients.map((r) => r.trim());
      vl2Rows = emails.map((recipient, i) => ({
        share_index: i + 1,
        recipient,
        code: '',
        confirmed: false,
        error: false,
        busy: false,
      }));
      step = 'vl2';
    } catch (err) {
      pushNotification({
        impact: 'HIGH',
        messageKey: 'app.common.save_failed',
        scope: $t('system.settings.custody.dialog.title'),
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      vl1Busy = false;
    }
  }

  async function confirmShare(row: Vl2Row) {
    if (row.busy || row.confirmed || row.code.trim().length === 0) return;
    row.busy = true;
    row.error = false;
    try {
      const resp = await apiFetch(`${KMS}/kms-ceremony-vl2-confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify({ share_index: row.share_index, code: row.code.trim() }),
      });
      if (resp.ok) {
        const data = await resp.text().then((x) => extJsonParse<{ confirmed: boolean; committed: boolean }>(x));
        row.confirmed = true;
        row.error = false;
        if (data.committed) {
          step = 'complete';
          oncompleted?.();
        }
        return;
      }
      const err = await resp.text().then((x) => extJsonParse<{ internal_code?: string; detail?: string }>(x)).catch(() => null);
      if (err?.internal_code === 'KMS_CEREMONY_CODE_MISMATCH') {
        row.error = true;
      } else {
        pushNotification({
          impact: 'HIGH',
          messageKey: 'app.common.save_failed',
          scope: $t('system.settings.custody.dialog.title'),
          detail: err?.detail ?? `HTTP ${resp.status}`,
        });
      }
    } catch (e) {
      pushNotification({
        impact: 'HIGH',
        messageKey: 'app.common.save_failed',
        scope: $t('system.settings.custody.dialog.title'),
        detail: e instanceof Error ? e.message : undefined,
      });
    } finally {
      row.busy = false;
    }
  }

  /** Discard-and-restart — the only honest path for a ceremony interrupted
   *  before the VL1 capture: the passphrase is never re-shown by design, so
   *  the volatile pending is scrubbed and the flow restarts clean. */
  async function abortAndRestart() {
    if (aborting) return;
    aborting = true;
    try {
      const resp = await apiFetch(`${KMS}/kms-ceremony-abort`, { method: 'POST' });
      if (!resp.ok) {
        const err = await resp.text().then((x) => extJsonParse<{ detail?: string }>(x)).catch(() => null);
        pushNotification({
          impact: 'HIGH',
          messageKey: 'app.common.save_failed',
          scope: $t('system.settings.custody.dialog.title'),
          detail: err?.detail ?? `HTTP ${resp.status}`,
        });
        return;
      }
      recipients = ['', '', ''];
      passphrase = '';
      vl2Rows = [];
      step = 'recipients';
    } catch (err) {
      pushNotification({
        impact: 'HIGH',
        messageKey: 'app.common.save_failed',
        scope: $t('system.settings.custody.dialog.title'),
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      aborting = false;
    }
  }
</script>

<BorderedDialog bind:open severity="primary" tone="soft" class="sm:max-w-lg">
  <div data-testid="kms-ceremony-dialog">
    <Dialog.Header>
      <Dialog.Title class="flex items-center gap-2">
        <Vault class="size-5 text-primary" />
        {$t(effectiveKind === 'rotation' ? 'system.settings.custody.dialog.rotation.title' : 'system.settings.custody.dialog.title')}
      </Dialog.Title>
    </Dialog.Header>

    {#if step === 'recipients'}
      <div class="space-y-4 py-2" data-testid="ceremony-step-recipients">
        <h3 class="text-sm font-medium">{$t('system.settings.custody.dialog.recipients_title')}</h3>
        <p class="text-sm text-muted-foreground" data-testid="ceremony-recipients-explanation">
          {$t(effectiveKind === 'rotation' ? 'system.settings.custody.dialog.rotation.recipients_explanation' : 'system.settings.custody.dialog.recipients_explanation')}
        </p>
        {#each recipients as _, i (i)}
          <div class="space-y-2" data-testid={`ceremony-recipient-input-${i + 1}`}>
            <Label for={`ceremony-recipient-${i + 1}`}>
              {$t('system.settings.custody.dialog.recipient_label')} {i + 1}
            </Label>
            <TextInput
              id={`ceremony-recipient-${i + 1}`}
              type="email"
              bind:value={recipients[i]}
              placeholder={$t('system.settings.custody.dialog.recipient_hint')}
            />
          </div>
        {/each}
        <Dialog.Footer class="gap-2 sm:space-x-0">
          <Button variant="secondary-outline" onclick={close}>
            {$t('app.common.cancel')}
          </Button>
          <Button
            data-testid="ceremony-recipients-continue"
            disabled={!recipientsValid || initiating}
            onclick={initiate}
          >
            {#if initiating}
              <Spinner class="size-4 mr-2" />
            {/if}
            {$t('system.settings.custody.dialog.recipients_continue')}
          </Button>
        </Dialog.Footer>
      </div>

    {:else if step === 'vl1'}
      <div class="space-y-4 py-2">
        <h3 class="flex items-center gap-2 text-sm font-medium">
          <KeyRound class="size-4 text-primary" />
          {$t('system.settings.custody.dialog.vl1_title')}
        </h3>
        <p class="text-sm text-muted-foreground">
          {$t(effectiveKind === 'rotation' ? 'system.settings.custody.dialog.rotation.vl1_explanation' : 'system.settings.custody.dialog.vl1_explanation')}
        </p>
        <!-- The selection-disabled surface (piece 11 ratified): the operator
             READS the passphrase here, but the only capture path is the copy
             button — user-select:none enforced, verified by the spec through
             getComputedStyle on this exact element. -->
        <div
          data-testid="ceremony-vl1-passphrase"
          class="select-none rounded-md border bg-muted/40 p-4 font-mono text-sm break-all"
          style="user-select: none;"
        >
          {passphrase}
        </div>
        <div class="flex items-center gap-3">
          <CopyButton
            data-testid="ceremony-vl1-copy"
            text={passphrase}
            variant="default"
            onCopy={handleVl1Copied}
          >
            {$t('system.settings.custody.dialog.vl1_copy')}
          </CopyButton>
          {#if vl1Busy}
            <Spinner class="size-4" />
          {/if}
        </div>
      </div>

    {:else if step === 'vl2'}
      <div class="space-y-4 py-2" data-testid="ceremony-step-vl2">
        <h3 class="flex items-center gap-2 text-sm font-medium">
          <Mail class="size-4 text-primary" />
          {$t('system.settings.custody.dialog.vl2_title')}
        </h3>
        <p class="text-sm text-muted-foreground">
          {$t('system.settings.custody.dialog.vl2_explanation')}
        </p>
        {#each vl2Rows as row (row.share_index)}
          <div class="rounded-md border p-3 space-y-2">
            <div class="flex items-center gap-2 text-sm" data-testid={`ceremony-vl2-recipient-${row.share_index}`}>
              <Mail class="size-3.5 text-muted-foreground" />
              <span class="font-medium">{row.recipient}</span>
              {#if row.confirmed}
                <span class="ml-auto flex items-center gap-1 text-emerald-600 dark:text-emerald-400" data-testid={`ceremony-vl2-confirmed-${row.share_index}`}>
                  <CircleCheck class="size-4" />
                  {$t('system.settings.custody.dialog.vl2_confirmed')}
                </span>
              {/if}
            </div>
            {#if !row.confirmed}
              <div class="flex items-end gap-2">
                <div class="flex-1 space-y-1" data-testid={`ceremony-vl2-input-${row.share_index}`}>
                  <Label for={`ceremony-vl2-code-${row.share_index}`}>
                    {$t('system.settings.custody.dialog.vl2_input_label')}
                  </Label>
                  <TextInput
                    id={`ceremony-vl2-code-${row.share_index}`}
                    bind:value={row.code}
                    disabled={row.busy}
                  />
                </div>
                <Button
                  data-testid={`ceremony-vl2-confirm-${row.share_index}`}
                  disabled={row.busy || row.code.trim().length === 0}
                  onclick={() => confirmShare(row)}
                >
                  {#if row.busy}
                    <Spinner class="size-4 mr-2" />
                  {/if}
                  {$t('system.settings.custody.dialog.vl2_confirm')}
                </Button>
              </div>
              {#if row.error}
                <p class="text-sm text-destructive" data-testid={`ceremony-vl2-error-${row.share_index}`}>
                  {$t('system.settings.custody.dialog.vl2_wrong_code')}
                </p>
              {/if}
            {/if}
          </div>
        {/each}
      </div>

    {:else if step === 'complete'}
      <div class="space-y-4 py-2" data-testid="ceremony-complete">
        <h3 class="flex items-center gap-2 text-sm font-medium text-emerald-600 dark:text-emerald-400">
          <ShieldCheck class="size-5" />
          {$t('system.settings.custody.dialog.complete_title')}
        </h3>
        <p class="text-sm text-muted-foreground">
          {$t(effectiveKind === 'rotation' ? 'system.settings.custody.dialog.rotation.complete_description' : 'system.settings.custody.dialog.complete_description')}
        </p>
        <Dialog.Footer class="gap-2 sm:space-x-0">
          <Button onclick={close}>
            {$t('app.common.close')}
          </Button>
        </Dialog.Footer>
      </div>

    {:else if step === 'interrupted'}
      <div class="space-y-4 py-2">
        <h3 class="flex items-center gap-2 text-sm font-medium text-amber-600 dark:text-amber-400">
          <TriangleAlert class="size-5" />
          {$t('system.settings.custody.dialog.interrupted_title')}
        </h3>
        <p class="text-sm text-muted-foreground">
          {$t('system.settings.custody.dialog.interrupted_description')}
        </p>
        <Dialog.Footer class="gap-2 sm:space-x-0">
          <Button variant="secondary-outline" onclick={close}>
            {$t('app.common.cancel')}
          </Button>
          <Button disabled={aborting} onclick={abortAndRestart}>
            {#if aborting}
              <Spinner class="size-4 mr-2" />
            {/if}
            {$t('system.settings.custody.dialog.interrupted_abort')}
          </Button>
        </Dialog.Footer>
      </div>
    {/if}
  </div>
</BorderedDialog>

<MfaStepUpDialog
  bind:open={stepUp.dialogOpen}
  action={stepUp.pendingAction}
  target_resource={stepUp.pendingTargetResource}
  onauthorized={stepUp.handleAuthorized}
/>
