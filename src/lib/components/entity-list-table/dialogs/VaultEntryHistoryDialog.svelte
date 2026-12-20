<script lang="ts" generics="TRow extends Record<string, unknown>">
  /**
   * VaultEntryHistoryDialog — the rotation-history drill-in (arch-object-
   * storage lane S-VAULT G3). The immutable append-only revision rows ARE
   * the audit (ratified design): every write is a revision, who wrote it
   * and when — values are never shown because they are sealed at birth
   * and no shape serves them back.
   *
   * The drill-in rides the governed entity list filtered key+scope — the
   * default browse shows the current revision only, this surface lifts the
   * currency filter deliberately (the one place the full chain belongs).
   */
  import { t } from '$lib/i18n';
  import { Button, Dialog, BorderedDialog, Badge } from '@primebrick/ui';
  import { apiFetch } from '$lib/api';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';
  import { pushNotification } from '$lib/errors/app-errors';
  import { actionColorButtonVariant } from '@primebrick/ui';
  import type { ActionChrome } from '../types';

  interface VaultEntryHistoryDialogProps<TRow extends Record<string, unknown>> {
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    row: TRow | null;
    chrome?: ActionChrome;
  }

  interface RevisionRow {
    uuid: string;
    scope: string;
    key: string;
    revision: number;
    current: boolean;
    created_by?: string;
    created_at?: string;
  }

  let {
    open = $bindable(),
    onOpenChange,
    row,
    chrome,
  }: VaultEntryHistoryDialogProps<TRow> = $props();

  let severity = $derived(chrome?.color ?? 'neutral');
  let key = $derived(row ? String((row as Record<string, unknown>).key ?? '') : '');

  let revisions = $state<RevisionRow[]>([]);
  let loading = $state(false);

  $effect(() => {
    if (open && row) {
      void loadHistory();
    } else if (!open) {
      revisions = [];
    }
  });

  async function loadHistory() {
    if (!row) return;
    const scope = String((row as Record<string, unknown>).scope ?? 'global');
    const keyValue = String((row as Record<string, unknown>).key ?? '');
    loading = true;
    try {
      // The backing route of the history row action — the narrow curated
      // read the meta action synthesizes from. Never the generic list:
      // the chain IS the audit, newest first, zero material by construction.
      const res = await apiFetch('/svc/avalon/api/v1/actions/vault_entry_history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify({ entity: { key: keyValue, scope } }),
      });
      if (!res.ok) {
        pushNotification({
          impact: 'HIGH',
          messageKey: 'avalon.vault.history.empty',
          scope: $t('avalon.entities.vault_entry.singular'),
          toast: true,
        });
        return;
      }
      const data = await res.text().then((text) => extJsonParse<{ rows?: RevisionRow[] }>(text));
      revisions = data?.rows ?? [];
    } catch (e) {
      pushNotification({
        impact: 'HIGH',
        message: e instanceof Error ? e.message : String(e),
        scope: $t('avalon.entities.vault_entry.singular'),
        toast: true,
      });
    } finally {
      loading = false;
    }
  }

  function closeDialog() {
    open = false;
    onOpenChange?.(false);
  }

  function formatWhen(iso: string | undefined): string {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
  }
</script>

<BorderedDialog bind:open={open} {onOpenChange} {severity} class="sm:max-w-lg" showCloseButton={false}>
  <Dialog.Header class="pb-4">
    <Dialog.Title>{$t('avalon.vault.history.title', { key })}</Dialog.Title>
    <Dialog.Description>{$t('avalon.vault.history.description')}</Dialog.Description>
  </Dialog.Header>
  <div class="py-2 max-h-96 overflow-y-auto">
    {#if loading}
      <p class="text-sm text-muted-foreground py-4 text-center">{$t('app.common.loading')}</p>
    {:else if revisions.length === 0}
      <p class="text-sm text-muted-foreground py-4 text-center">{$t('avalon.vault.history.empty')}</p>
    {:else}
      <ul class="divide-y divide-border">
        {#each revisions as rev (rev.uuid)}
          <li class="flex items-center gap-3 py-2.5">
            <span class="font-mono text-sm font-medium w-16 shrink-0">
              {$t('avalon.entities.vault_entry.fields.revision')} {rev.revision}
            </span>
            {#if rev.current}
              <Badge variant="outline" class="text-xs border-success/40 bg-success/10 text-success">
                {$t('avalon.vault.history.current_badge')}
              </Badge>
            {/if}
            <span class="text-sm text-muted-foreground truncate flex-1">{rev.created_by ?? ''}</span>
            <span class="text-sm text-muted-foreground shrink-0">{formatWhen(rev.created_at)}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
  <Dialog.Footer class="gap-2 sm:space-x-0">
    <Button
      variant={actionColorButtonVariant(severity)}
      class="hover:scale-105 transition-all"
      onclick={closeDialog}
    >
      {$t('app.common.close')}
    </Button>
  </Dialog.Footer>
</BorderedDialog>
