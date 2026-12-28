<script lang="ts">
  import { t } from '$lib/i18n';
  import { Button } from '@primebrick/ui';
  import { Dialog } from '@primebrick/ui';
  import { BorderedDialog } from '@primebrick/ui';
  import { Choicebox } from '@primebrick/ui';
  import { actionColorButtonVariant } from '@primebrick/ui';
  import BsFiletypeXlsx from '~icons/bi/filetype-xlsx';
  import BsFiletypeCsv from '~icons/bi/filetype-csv';
  import { getEntitiesNsContext } from '../context';
  import type { ActionChrome } from '../types';

  interface ExportDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    selectedCount: number;
    totalCount: bigint;
    entity: string;
    /** Entity-label i18n namespace from `meta.entities_ns` — defaults to the table context / `system`. */
    entities_ns?: string;
    exportScope: 'selected' | 'all';
    onExportScopeChange: (scope: 'selected' | 'all') => void;
    fileType: string | null;
    isExporting: boolean;
    /** How this installation delivers generated documents (P9 dynamic
     *  disclaimer — read from blaise at dialog open). null while loading:
     *  the confirm buttons stay disabled so the user always knows BEFORE
     *  confirming; 'unknown' hides the disclaimer, never a lied copy. */
    deliveryMode?: string | null;
    onFileTypeChange: (type: string) => void;
    onConfirm: () => void;
    onCancel: () => void;
    /** `meta.actions["export"]` chrome — the op's `color` IS the dialog
     *  severity; export defaults `primary` by design. */
    chrome?: ActionChrome;
  }

  let {
    open = $bindable(),
    onOpenChange,
    selectedCount,
    totalCount,
    entity,
    entities_ns,
    exportScope,
    onExportScopeChange,
    fileType,
    isExporting,
    deliveryMode = null,
    onFileTypeChange,
    onConfirm,
    onCancel,
    chrome
  }: ExportDialogProps = $props();

  const ns = $derived(entities_ns ?? getEntitiesNsContext());
  let severity = $derived(chrome?.color ?? 'primary');
  /** The disclaimer copy per delivery mode — dynamic by ratification
   *  (2026-12-28): the dialog is never redesigned for a mode change,
   *  the copy follows the configuration. `fe-download` honestly says the
   *  download starts by itself; no copy only when the mode is unreadable. */
  const disclaimerKey = $derived(
    deliveryMode === 'email-link'
      ? 'app.common.export_delivery_email_link'
      : deliveryMode === 'email-attachment'
        ? 'app.common.export_delivery_email_attachment'
        : deliveryMode === 'fe-download'
          ? 'app.common.export_delivery_fe_download'
          : null
  );
  /** Confirm stays disabled while the mode is loading — milliseconds in
   *  practice, but the ratified semantics is the user knows BEFORE they
   *  confirm. Once known (or honestly unknown) the dialog unblocks. */
  const confirmDisabled = $derived(isExporting || deliveryMode === null);
</script>

<BorderedDialog bind:open={open} {onOpenChange} {severity} class="sm:max-w-md" showCloseButton={false}>
  <Dialog.Header class="pb-4">
    <Dialog.Title>{$t('app.common.export_confirm_title')}</Dialog.Title>
    <Dialog.Description>
      {#if selectedCount > 0}
        {$t('app.common.export_confirm')} {selectedCount} {$t(`${ns}.entities.${entity}.plural`)}?
      {:else}
        {$t('app.common.export_confirm')} {totalCount} {$t(`${ns}.entities.${entity}.plural`)}?
      {/if}
    </Dialog.Description>
  </Dialog.Header>
  {#if disclaimerKey}
    <div class="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground" data-testid="export-delivery-disclaimer">
      {$t(disclaimerKey)}
    </div>
  {/if}
  {#if selectedCount > 0}
    <div class="py-4">
      <Choicebox.Root bind:value={exportScope} onValueChange={(v) => onExportScopeChange(v as 'selected' | 'all')}>
        <Choicebox.Item value="selected">
          <Choicebox.Title>Solo i {selectedCount} elementi selezionati</Choicebox.Title>
          <Choicebox.Description>Esporta solo gli elementi selezionati nella tabella</Choicebox.Description>
          <Choicebox.Indicator />
        </Choicebox.Item>
        <Choicebox.Item value="all">
          <Choicebox.Title>Tutti i {totalCount} elementi</Choicebox.Title>
          <Choicebox.Description>Esporta tutti gli elementi della tabella (con filtri correnti)</Choicebox.Description>
          <Choicebox.Indicator />
        </Choicebox.Item>
      </Choicebox.Root>
    </div>
  {/if}
  <Dialog.Footer class="gap-2 sm:space-x-0 flex-col sm:flex-row">
    <Button
      variant="secondary-outline"
      class="hover:scale-105 transition-all"
      onclick={onCancel}
      disabled={isExporting}
    >
      {$t('app.common.cancel')}
    </Button>
    <div class="flex gap-2 w-full sm:w-auto">
      <Button
        variant={actionColorButtonVariant(severity)}
        class="hover:scale-105 transition-all flex-1 sm:flex-none"
        onclick={() => { onFileTypeChange('xlsx'); onConfirm(); }}
        disabled={confirmDisabled}
        data-testid="export-confirm-xlsx"
      >
        {#if isExporting && fileType === 'xlsx'}
          {$t('app.common.exporting')}
        {:else}
          <BsFiletypeXlsx class="size-5" />
          {$t('app.common.export_excel')}
        {/if}
      </Button>
      <Button
        variant={actionColorButtonVariant(severity)}
        class="hover:scale-105 transition-all flex-1 sm:flex-none"
        onclick={() => { onFileTypeChange('csv'); onConfirm(); }}
        disabled={confirmDisabled}
        data-testid="export-confirm-csv"
      >
        {#if isExporting && fileType === 'csv'}
          {$t('app.common.exporting')}
        {:else}
          <BsFiletypeCsv class="size-5" />
          {$t('app.common.export_csv')}
        {/if}
      </Button>
    </div>
  </Dialog.Footer>
</BorderedDialog>
