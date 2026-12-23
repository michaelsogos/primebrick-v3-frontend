<script lang="ts">
  /**
   * EntityOpConfirmHost — the ONE confirm channel for `runEntityOp`.
   *
   * Mounted once in `routes/(app)/+layout.svelte`: every gated entity op
   * (delete/purge/restore families, DELETE-method endpoints, `confirm_key`
   * ops) from ANY page funnels through `entityOpState.confirm` — pages
   * can't forget the channel because they never own it.
   *
   * Anatomy per family×scope — the canonical set from
   * `docs/ai/entity-confirm-dialogs.md`: `DeleteDialog` (destructive),
   * `RestoreDialog` (warning), and the bulk twins. Busy state rides
   * `entityOpState.busy` so the dialog shows the in-flight op and refuses
   * mid-request dismiss.
   *
   * The host also owns the single `<MfaStepUpDialog>` for entity ops —
   * `entityOpMfa` is the module-level step-up driver (pages no longer
   * mount per-page instances for entity ops).
   */
  import { DeleteDialog } from '@primebrick/ui';
  import { ComboSelect, PrimeField } from '@primebrick/ui';
  import { t } from '$lib/i18n';
  import { RestoreDialog, BulkDeleteDialog, BulkRestoreDialog } from '$lib/components/entity-list-table/dialogs';
  import MfaStepUpDialog from '$lib/components/auth/MfaStepUpDialog.svelte';
  import { entityOpState, settleEntityOpConfirm, teardownEntityOpConfirm } from '@primebrick/ui';
  import { entityOpMfa } from './entity-op-mfa';

  let req = $derived(entityOpState.confirm);

  /** The merged reason capture (D6): present ⟺ the combobox renders
   *  INSIDE the one confirm dialog and the CTA waits for a choice. */
  let capture = $derived(req?.reasonCapture);
  /** LA DOMANDA TRADOTTA — the capture question label: the dev-authored
   *  override key when served AND translated, otherwise the platform
   *  default question. The raw-key sentinel compare is the documented
   *  missing-translation detector (i18n/index.ts). */
  let captureLabel = $derived.by(() => {
    const custom = capture?.capture_label_key;
    if (custom) {
      const translated = $t(custom);
      if (translated !== custom) return translated;
    }
    return $t('app.common.op_confirm_reason_label');
  });
  let confirmDisabled = $derived(capture != null && !entityOpState.reasonSelection);
    let irreversible = $derived(req?.irreversible === true);

  /** `generic` gated ops (confirm_key-only custom ops) reuse the delete
   *  dialog anatomy — it is fully chrome-driven; the op's own
   *  label/confirm/busy keys fill title, question and buttons. Defaults:
   *  `warning` accent (cautionary, not destructive), "Confirm" title. */
  const genericChrome = $derived.by(() => {
    if (req?.family !== 'generic') return undefined;
    return {
      ...req.chrome,
      label_key: req.chrome?.label_key ?? 'app.common.confirm',
      color: req.chrome?.color ?? ('warning' as const),
    };
  });

  function onOpenChange(open: boolean): void {
    if (!open) settleEntityOpConfirm(false);
  }
  /** bits-ui completion — the exit animation has fully played. ONLY NOW the
   *  request may unmount: clearing here (never at the click) is what lets the
   *  closing animation exist at all. */
  function onOpenChangeComplete(open: boolean): void {
    if (!open) teardownEntityOpConfirm();
  }
  const onConfirm = () => settleEntityOpConfirm(true);
  const onCancel = () => settleEntityOpConfirm(false);
</script>

{#snippet reasonInput()}
  {#if capture}
    <PrimeField label={captureLabel} required>
      {#snippet control({ id })}
        <ComboSelect
          {id}
          mode="single"
          value={entityOpState.reasonSelection ?? ''}
          onChange={(v) => {
            entityOpState.reasonSelection = typeof v === 'string' && v.length > 0 ? v : null;
          }}
          options={capture.options}
          valueField="label_key"
          labelField="label_key"
          isLabelTranslated
          placeholder={$t('app.common.op_confirm_reason_placeholder')}
          data-testid="op-confirm-reason"
        />
      {/snippet}
    </PrimeField>
  {/if}
{/snippet}

{#if req}
  {#if req.family === 'delete' && req.scope === 'single'}
    <DeleteDialog
      entity={req.entity}
      entities_ns={req.entities_ns}
      recordName={req.recordName}
      chrome={req.chrome}
      open={entityOpState.confirmOpen}
      children={reasonInput}
      {confirmDisabled}
      {irreversible}
      {onOpenChange}
      {onOpenChangeComplete}
      isDeleting={entityOpState.busy}
      {onConfirm}
      {onCancel}
    />
  {:else if req.family === 'delete' && req.scope === 'bulk'}
    <BulkDeleteDialog
      entity={req.entity}
      entities_ns={req.entities_ns}
      chrome={req.chrome}
      open={entityOpState.confirmOpen}
      children={reasonInput}
      {confirmDisabled}
      {irreversible}
      {onOpenChange}
      {onOpenChangeComplete}
      selectedCount={req.count ?? 0}
      deleteScope={req.scopeChoice?.value}
      onDeleteScopeChange={req.scopeChoice?.onChange}
      totalCount={req.totalCount}
      isDeleting={entityOpState.busy}
      {onConfirm}
      {onCancel}
    />
  {:else if req.family === 'restore' && req.scope === 'single'}
    <RestoreDialog
      entity={req.entity}
      entities_ns={req.entities_ns}
      recordName={req.recordName}
      chrome={req.chrome}
      open={entityOpState.confirmOpen}
      children={reasonInput}
      {confirmDisabled}
      {onOpenChange}
      {onOpenChangeComplete}
      isRestoring={entityOpState.busy}
      {onConfirm}
      {onCancel}
    />
  {:else if req.family === 'restore'}
    <BulkRestoreDialog
      entity={req.entity}
      entities_ns={req.entities_ns}
      chrome={req.chrome}
      open={entityOpState.confirmOpen}
      children={reasonInput}
      {confirmDisabled}
      {onOpenChange}
      {onOpenChangeComplete}
      selectedCount={req.count ?? 0}
      restoreScope={req.scopeChoice?.value}
      onRestoreScopeChange={req.scopeChoice?.onChange}
      totalCount={req.totalCount}
      isRestoring={entityOpState.busy}
      {onConfirm}
      {onCancel}
    />
  {:else if req.scope === 'single'}
    <DeleteDialog
      entity={req.entity}
      entities_ns={req.entities_ns}
      recordName={req.recordName}
      chrome={genericChrome}
      open={entityOpState.confirmOpen}
      children={reasonInput}
      {confirmDisabled}
      {onOpenChange}
      {onOpenChangeComplete}
      isDeleting={entityOpState.busy}
      {onConfirm}
      {onCancel}
    />
  {:else}
    <BulkDeleteDialog
      entity={req.entity}
      entities_ns={req.entities_ns}
      chrome={genericChrome}
      open={entityOpState.confirmOpen}
      children={reasonInput}
      {confirmDisabled}
      {onOpenChange}
      {onOpenChangeComplete}
      selectedCount={req.count ?? 0}
      isDeleting={entityOpState.busy}
      {onConfirm}
      {onCancel}
    />
  {/if}
{/if}

<MfaStepUpDialog
  bind:open={entityOpMfa.dialogOpen}
  action={entityOpMfa.pendingAction}
  target_resource={entityOpMfa.pendingTargetResource}
  onauthorized={entityOpMfa.handleAuthorized}
/>
