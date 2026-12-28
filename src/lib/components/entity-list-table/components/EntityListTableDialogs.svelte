<script lang="ts" generics="TRow extends Record<string, unknown>">
  import { ExportDialog, DuplicateDialog } from '../dialogs';
  import type { useDialogs } from '../composables/useDialogs.svelte';
  import type { useRowActions } from '../composables/useRowActions.svelte';
  import type { useBulkActions } from '../composables/useBulkActions.svelte';
  import type { useExport } from '../composables/useExport.svelte';
  import type { ActionChrome } from '../types';

  let {
    dialogs,
    rowActionsComposable,
    bulkActions,
    exportComposable,
    selectedKeys,
    total,
    entity,
    entities_ns,
    translationKey,
    duplicateChrome,
    exportChrome
  }: EntityListTableDialogsProps = $props();

  type EntityListTableDialogsProps = {
    dialogs: ReturnType<typeof useDialogs<TRow>>;
    rowActionsComposable: ReturnType<typeof useRowActions<TRow>>;
    bulkActions: ReturnType<typeof useBulkActions>;
    exportComposable: ReturnType<typeof useExport>;
    selectedKeys: string[];
    total: bigint;
    entity: string;
    /** Entity-label i18n namespace (`meta.entities_ns`) — forwarded to every
     *  dialog so entity keys compose as `<ns>.entities.*`. */
    entities_ns?: string;
    translationKey?: string;
    /** `meta.actions[op]` chrome — meta-driven dialog copy (title verb,
     *  confirm message, busy label, accent severity). */
    duplicateChrome?: ActionChrome;
    /** `meta.actions["export"]` chrome — the op's `color` IS the export
     *  dialog's severity (primary by served default). */
    exportChrome?: ActionChrome;
  };

  async function confirmExportRow() {
    if (!exportComposable.state.fileType) return;
    await exportComposable.handleExport(exportComposable.state.fileType);
    exportComposable.closeExportDialog();
  }

  function cancelExportRow() {
    exportComposable.closeExportDialog();
  }

  async function confirmDuplicate() {
    if (dialogs.state.duplicateScope === 'single' && dialogs.state.singleRowToDuplicate) {
      await rowActionsComposable.confirmDuplicateRow(dialogs.state.singleRowToDuplicate);
    } else if (dialogs.state.duplicateScope === 'selected') {
      await bulkActions.confirmBulkDuplicate();
    }
    dialogs.closeDuplicateDialog();
    dialogs.setSingleRowToDuplicate(null);
  }

  function cancelDuplicate() {
    dialogs.closeDuplicateDialog();
    dialogs.setSingleRowToDuplicate(null);
  }

</script>

<ExportDialog
  open={exportComposable.state.exportOpen}
  onOpenChange={(open) => { if (!open) exportComposable.closeExportDialog(); }}
  selectedCount={selectedKeys.length}
  totalCount={total}
  entity={translationKey ?? entity}
  entities_ns={entities_ns}
  exportScope={exportComposable.state.exportScope}
  onExportScopeChange={(scope) => exportComposable.setExportScope(scope)}
  fileType={exportComposable.state.fileType}
  isExporting={exportComposable.state.isExporting}
  deliveryMode={exportComposable.state.deliveryMode}
  onFileTypeChange={(type) => exportComposable.setFileType(type as 'xlsx' | 'csv')}
  onConfirm={confirmExportRow}
  onCancel={cancelExportRow}
  chrome={exportChrome}
/>

<DuplicateDialog
  open={dialogs.state.duplicateDialogOpen}
  onOpenChange={(open) => { if (!open) dialogs.closeDuplicateDialog(); }}
  duplicateScope={dialogs.state.duplicateScope}
  selectedCount={selectedKeys.length}
  entity={translationKey ?? entity}
  entities_ns={entities_ns}
  chrome={duplicateChrome}
  isDuplicating={rowActionsComposable.state.isDuplicating}
  onConfirm={confirmDuplicate}
  onCancel={cancelDuplicate}
/>
