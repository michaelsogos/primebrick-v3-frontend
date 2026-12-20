<script lang="ts">
  /**
   * /avalon/vault_entries — the applicative-secrets admin home (arch-object-
   * storage lane S-VAULT), a HAND-WRITTEN surface shadowing the host
   * archetype (users-page precedent): the ceremonies this page carries —
   * rotate-from-row with locked scope+key, server-side generation with the
   * display-once reveal, rotation-history drill-in — are UX orchestrations
   * the declarative archetype cannot express.
   *
   * The browse itself stays the standard EntityTablePage machinery: the
   * dict-like shape (one row per key, the current revision) is server-side
   * truth — avalon's vault_entry list defaults to current revisions only.
   *
   * Write IS rotation, one operation (ratified D-V3-1): the create CTA and
   * the row rotate action open the SAME ceremony dialog — bare for birth,
   * row-locked for rotation. Nothing here ever shows a secret value: they
   * are sealed before rest and the browse projections carry no material.
   */
  import EntityTablePage from '$lib/components/entity-table-page/EntityTablePage.svelte';
  import VaultEntryWriteDialog from '$lib/components/entity-list-table/dialogs/VaultEntryWriteDialog.svelte';
  import VaultEntryHistoryDialog from '$lib/components/entity-list-table/dialogs/VaultEntryHistoryDialog.svelte';
  import { entityApiBase } from '$lib/api';
  import type { RowCustomAction } from '@primebrick/core';

  type VaultEntryListRow = {
    uuid: string;
    scope: string;
    key: string;
    revision: number;
    current: boolean;
    created_at?: string;
    created_by?: string;
    updated_at?: string;
    version: number;
  } & Record<string, unknown>;

  const SYNC_CHANNEL = 'primebrick_vault_entry_sync';

  let writeOpen = $state(false);
  let writeRow = $state<VaultEntryListRow | null>(null);
  let historyOpen = $state(false);
  let historyRow = $state<VaultEntryListRow | null>(null);
</script>

<EntityTablePage
  basePath={entityApiBase('vault_entry')}
  storageKeyPrefix="pb:avalon:vault_entries:"
  syncChannel={SYNC_CHANNEL}
  errorScopeKey="app.common.errors.scope.vault_entries_list"
  errorScopeKeyInit="app.common.errors.scope.vault_entries_page_init"
  deletionFilter={false}
  onCreateAction={() => {
    writeRow = null;
    writeOpen = true;
  }}
  customActionHandlers={{
    rotate: (row: VaultEntryListRow) => {
      writeRow = row;
      writeOpen = true;
    },
    history: (row: VaultEntryListRow) => {
      historyRow = row;
      historyOpen = true;
    }
  }}
>
  {#snippet extraDialogs(_uid: string, rowCustomActions: RowCustomAction[] | undefined)}
    {@const rotateAction = rowCustomActions?.find((a) => a.action_name === 'rotate')}
    {@const historyAction = rowCustomActions?.find((a) => a.action_name === 'history')}
    <VaultEntryWriteDialog
      bind:open={writeOpen}
      row={writeRow}
      syncChannel={SYNC_CHANNEL}
      chrome={{ color: rotateAction?.color }}
    />
    <VaultEntryHistoryDialog
      bind:open={historyOpen}
      row={historyRow}
      chrome={{ color: historyAction?.color }}
    />
  {/snippet}
</EntityTablePage>
