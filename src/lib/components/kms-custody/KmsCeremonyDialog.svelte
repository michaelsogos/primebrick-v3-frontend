<script lang="ts">
  /**
   * KmsCeremonyDialog — the guided KMS anchor ceremony, REORDERED shape
   * (user re-ratification 2026-12-20, arch-vault-kms.md V5):
   *
   *   recipients → (REAL step-up MFA) → EMAIL CONFIRMATIONS FIRST → the
   *   passphrase reveal is the LAST step, with its disclaimer → completion.
   *
   * The ordering inversion is the user's verbatim directive: copying the
   * passphrase must be the FINAL gesture — nothing afterwards can overwrite
   * the clipboard (the email codes did, and the passphrase was lost). The
   * backend machine is order-agnostic and double-gated: the commit fires
   * only when BOTH the delivery threshold AND the copy-ack happened.
   *
   * Resumption is total by construction: the reveal endpoint re-serves the
   * passphrase while the ceremony is live, so closing the dialog mid-flow
   * is never a loss — reopening lands exactly where custody left it. The
   * discard-and-restart interrupted state is dead: nothing is ever unrecoverable
   * pre-commit except by explicit abort.
   *
   * Chrome ratified in the same session: classic bordered anatomy (top strip,
   * never the soft all-around gradient), the arch Stepper wizard carries the
   * step rail (never a per-step h3 stack — the dialog has ONE title), and the
   * dialog is persistent — outside clicks are ignored, only ESC/X dismiss.
   */
  import { t } from '$lib/i18n';
  import { Dialog } from '@primebrick/ui';
  import { BorderedDialog } from '@primebrick/ui';
  import { Button } from '@primebrick/ui';
  import { TextInput } from '@primebrick/ui';
  import { Label } from '@primebrick/ui';
  import { CopyButton } from '@primebrick/ui';
  import { Stepper } from '@primebrick/ui';
  import { Spinner } from '$lib/components/ui/spinner';
  import { RotateCcwKey } from '@primebrick/ui/vendor/lucide';
  import { ShieldCheck } from '@primebrick/ui/vendor/lucide';
  import { Mail } from '@primebrick/ui/vendor/lucide';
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

  /** The guided positions — indices in the step rail. The machine keys are
   *  the consumer-side truth the wizard's content snippet switches on. */
  type StepKey = 'recipients' | 'emails' | 'passphrase' | 'complete';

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
  const COMMIT_THRESHOLD = 2;

  const stepUp = useMfaStepUp();

  let activeStep = $state(0);
  let recipients = $state<string[]>(['', '', '']);
  let passphrase = $state('');
  let passphraseLoading = $state(false);
  let vl2Rows = $state<Vl2Row[]>([]);
  let initiating = $state(false);
  let ackBusy = $state(false);
  let vl1Acked = $state(false);

  const recipientsValid = $derived(recipients.every((r) => EMAIL_RE.test(r.trim())));
  const effectiveKind = $derived<'genesis' | 'rotation'>(pending?.kind ?? kind);
  const confirmedCount = $derived(vl2Rows.filter((r) => r.confirmed).length);
  const thresholdMet = $derived(confirmedCount >= COMMIT_THRESHOLD);

  const stepDefs = $derived([
    { id: 'recipients', title: $t('system.settings.custody.dialog.step_recipients') },
    { id: 'emails', title: $t('system.settings.custody.dialog.step_emails') },
    { id: 'passphrase', title: $t('system.settings.custody.dialog.step_passphrase') },
    { id: 'complete', title: $t('system.settings.custody.dialog.step_complete') },
  ]);

  function stepIndex(key: StepKey): number {
    return stepDefs.findIndex((s) => s.id === key);
  }

  function errorNotify(detail?: string) {
    pushNotification({
      impact: 'HIGH',
      messageKey: 'app.common.save_failed',
      scope: $t('system.settings.custody.dialog.title'),
      detail,
    });
  }

  /** Opening decides the entry step from ground truth — never from what the
   *  operator last saw. Resumption is TOTAL in the re-ratified shape: a live
   *  pending lands at the email-confirmation step with the delivery proofs
   *  exactly as custody left them; the reveal endpoint re-serves the
   *  passphrase when the operator reaches the copy step, so a closed window
   *  never lost anything. */
  $effect(() => {
    if (!open) return;
    passphrase = '';
    vl1Acked = false;
    if (pending) {
      recipients = pending.recipients
        .slice()
        .sort((a, b) => a.share_index - b.share_index)
        .map((r) => r.recipient);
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
      vl1Acked = pending.phase === 'vl1_acked';
      activeStep = stepIndex('emails');
    } else {
      recipients = ['', '', ''];
      vl2Rows = [];
      activeStep = stepIndex('recipients');
    }
  });

  /** Memory hygiene: the passphrase copy in RAM is the exposure surface —
   *  scrub it when the dialog closes. The volatile store keeps the real one
   *  pre-commit; the reveal endpoint re-serves on resumption. */
  $effect(() => {
    if (!open && passphrase) passphrase = '';
  });

  function close() {
    // never call onclosed here — the transition effect below owns every
    // close path uniformly; a direct call would double-fire the refetch.
    open = false;
  }

  /** Close-path symmetry: ESC and the X close through the bits-ui binding —
   *  never through close() — so the dashboard must still learn the ceremony
   *  is pending. Fire the closed callback on ANY open→closed transition:
   *  the resumption surface (the pending card) depends on a fresh status,
   *  and a dialog that only sometimes notifies is a resumption that only
   *  sometimes exists. */
  let wasOpen = false;
  $effect(() => {
    if (wasOpen && !open) onclosed?.();
    wasOpen = open;
  });

  async function initiate() {
    if (!recipientsValid || initiating) return;
    initiating = true;
    try {
      const emails = recipients.map((r) => r.trim());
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
        errorNotify(err?.detail ?? `HTTP ${resp.status}`);
        return;
      }
      // emails fly at initiation — the ceremony lands on the confirmation
      // step immediately. No passphrase in memory: the reveal serves it at
      // the LAST step, exactly-once on the wire.
      vl2Rows = emails.map((recipient, i) => ({
        share_index: i + 1,
        recipient,
        code: '',
        confirmed: false,
        error: false,
        busy: false,
      }));
      activeStep = stepIndex('emails');
    } catch (err) {
      errorNotify(err instanceof Error ? err.message : undefined);
    } finally {
      initiating = false;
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
          // order-A completion: the copy-ack already happened (resumed
          // ceremony) and this proof was the last missing condition.
          activeStep = stepIndex('complete');
          oncompleted?.();
        } else if (confirmedCount >= COMMIT_THRESHOLD) {
          // the delivery threshold is met — the ceremony advances to the
          // LAST gesture: the passphrase capture.
          activeStep = stepIndex('passphrase');
        }
        return;
      }
      const err = await resp.text().then((x) => extJsonParse<{ internal_code?: string; detail?: string }>(x)).catch(() => null);
      if (err?.internal_code === 'KMS_CEREMONY_CODE_MISMATCH') {
        row.error = true;
      } else {
        errorNotify(err?.detail ?? `HTTP ${resp.status}`);
      }
    } catch (e) {
      errorNotify(e instanceof Error ? e.message : undefined);
    } finally {
      row.busy = false;
    }
  }

  /** The reveal-on-demand fetch — the passphrase crosses the wire exactly
   *  here, at the LAST step, potentially days after initiation in a fresh
   *  session. Never held in memory before. */
  async function loadPassphrase() {
    if (passphrase || passphraseLoading) return;
    passphraseLoading = true;
    try {
      const resp = await apiFetch(`${KMS}/kms-ceremony-passphrase`, { method: 'POST' });
      if (!resp.ok) {
        const err = await resp.text().then((x) => extJsonParse<{ detail?: string }>(x)).catch(() => null);
        errorNotify(err?.detail ?? `HTTP ${resp.status}`);
        return;
      }
      const data = await resp.text().then((x) => extJsonParse<{ passphrase: string }>(x));
      passphrase = data.passphrase;
    } catch (err) {
      errorNotify(err instanceof Error ? err.message : undefined);
    } finally {
      passphraseLoading = false;
    }
  }

  // fetch on step entry — the effect tracks the step position; vl1Acked means
  // the capture already happened (resumed ceremony), never re-ask.
  $effect(() => {
    if (open && activeStep === stepIndex('passphrase') && !vl1Acked) {
      void loadPassphrase();
    }
  });

  /** The copy IS the VL1 ack — and in the re-ratified ordering it is the
   *  LAST gesture: when the delivery threshold is already met, THIS ack is
   *  what fires the commit. Nothing afterwards can overwrite the clipboard. */
  async function handlePassphraseCopied(status: 'success' | 'failure' | undefined) {
    if (status !== 'success' || ackBusy || vl1Acked) return;
    ackBusy = true;
    try {
      const resp = await apiFetch(`${KMS}/kms-ceremony-vl1-ack`, { method: 'POST' });
      if (!resp.ok) {
        const err = await resp.text().then((x) => extJsonParse<{ detail?: string }>(x)).catch(() => null);
        errorNotify(err?.detail ?? `HTTP ${resp.status}`);
        return;
      }
      const data = await resp.text().then((x) => extJsonParse<{ acknowledged: boolean; committed: boolean }>(x));
      vl1Acked = true;
      if (data.committed) {
        activeStep = stepIndex('complete');
        oncompleted?.();
      }
    } catch (err) {
      errorNotify(err instanceof Error ? err.message : undefined);
    } finally {
      ackBusy = false;
    }
  }
</script>

<BorderedDialog
  bind:open
  severity="primary"
  class="sm:max-w-2xl"
  interactOutsideBehavior="ignore"
>
  <div data-testid="kms-ceremony-dialog">
    <Dialog.Header>
      <Dialog.Title class="flex items-center gap-2">
        <RotateCcwKey class="size-5 text-primary" />
        {$t(effectiveKind === 'rotation' ? 'system.settings.custody.dialog.rotation.title' : 'system.settings.custody.dialog.title')}
      </Dialog.Title>
    </Dialog.Header>

    <div class="pt-4">
      <Stepper.Wizard steps={stepDefs} bind:value={activeStep} linear>
        {#snippet content(index)}
          {#if stepDefs[index]?.id === 'recipients'}
            <div class="space-y-4 py-2" data-testid="ceremony-step-recipients">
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

          {:else if stepDefs[index]?.id === 'emails'}
            <div class="space-y-4 py-2" data-testid="ceremony-step-vl2">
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

          {:else if stepDefs[index]?.id === 'passphrase'}
            <div class="space-y-4 py-2" data-testid="ceremony-step-passphrase">
              <p class="text-sm text-muted-foreground" data-testid="ceremony-vl1-disclaimer">
                {$t(effectiveKind === 'rotation' ? 'system.settings.custody.dialog.rotation.vl1_explanation' : 'system.settings.custody.dialog.vl1_explanation')}
              </p>
              {#if passphraseLoading && !passphrase}
                <div class="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                  <Spinner class="size-4" />
                </div>
              {:else if passphrase}
                <!-- The selection-disabled surface: the operator READS the
                     passphrase here, but the only capture path is the copy
                     button — user-select:none enforced, verified by the spec
                     through getComputedStyle on this exact element. -->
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
                    onCopy={handlePassphraseCopied}
                  >
                    {$t('system.settings.custody.dialog.vl1_copy')}
                  </CopyButton>
                  {#if ackBusy}
                    <Spinner class="size-4" />
                  {/if}
                </div>
              {/if}
            </div>

          {:else if stepDefs[index]?.id === 'complete'}
            <div class="space-y-4 py-2" data-testid="ceremony-complete">
              <div class="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
                <ShieldCheck class="size-5" />
                <span class="text-sm font-medium">{$t('system.settings.custody.dialog.complete_title')}</span>
              </div>
              <p class="text-sm text-muted-foreground">
                {$t(effectiveKind === 'rotation' ? 'system.settings.custody.dialog.rotation.complete_description' : 'system.settings.custody.dialog.complete_description')}
              </p>
              <Dialog.Footer class="gap-2 sm:space-x-0">
                <Button onclick={close}>
                  {$t('app.common.close')}
                </Button>
              </Dialog.Footer>
            </div>
          {/if}
        {/snippet}
      </Stepper.Wizard>
    </div>
  </div>
</BorderedDialog>

<MfaStepUpDialog
  bind:open={stepUp.dialogOpen}
  action={stepUp.pendingAction}
  target_resource={stepUp.pendingTargetResource}
  onauthorized={stepUp.handleAuthorized}
/>
