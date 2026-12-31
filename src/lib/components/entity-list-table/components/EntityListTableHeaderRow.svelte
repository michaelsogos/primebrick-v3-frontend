<script lang="ts">
  import { t } from '$lib/i18n';
  import { ArrowUpDown } from '@primebrick/ui/vendor/lucide'
  import { ArrowUp } from '@primebrick/ui/vendor/lucide'
  import { ArrowDown } from '@primebrick/ui/vendor/lucide'
  import { Globe } from '@primebrick/ui/vendor/lucide'
  import { MapPin } from '@primebrick/ui/vendor/lucide'
  import { Columns3 } from '@primebrick/ui/vendor/lucide'
  import * as Table from '$lib/components/ui/table';
  import { Button } from '@primebrick/ui';
  import { DynamicIcon } from '@primebrick/ui';
  import { Checkbox } from '@primebrick/ui';
  import { Tooltip } from '@primebrick/ui';
  import { cn } from '$lib/utils';
  import { stickyCellClassWithCompute, datetimeIanaHeadHighlightClass } from '../utils/cell-styling';
  import type { MetaColumn } from '$lib/entity-list/types';
  import { isColumnSortable } from '$lib/entity-list/types';
  import type { useStickyColumns } from '../composables/useStickyColumns.svelte';

  let {
    rowSelectionEnabled,
    stickyColumnsState,
    rowChromeH,
    checkboxInteractiveClass,
    allOnPageSelected,
    headerIndeterminate,
    toggleAllOnPage,
    shownColumns,
    stickyColumnsGroup,
    visibleKeys,
    sortKey,
    sortDir,
    rowsLoading,
    handleSortClick,
    datetimeIanaModeByKey,
    toggleDatetimeIana,
    actionsEnabled,
    onOpenColumnSelector
  }: EntityListTableHeaderRowProps = $props();

  type EntityListTableHeaderRowProps = {
    rowSelectionEnabled: boolean;
    stickyColumnsState: ReturnType<typeof useStickyColumns>;
    rowChromeH: string;
    checkboxInteractiveClass: string;
    allOnPageSelected: boolean;
    headerIndeterminate: boolean;
    toggleAllOnPage: () => void;
    shownColumns: MetaColumn[];
    stickyColumnsGroup: MetaColumn[];
    visibleKeys: string[];
    sortKey: string | null;
    sortDir: 'asc' | 'desc';
    rowsLoading: boolean;
    handleSortClick: (col: MetaColumn) => void;
    datetimeIanaModeByKey: Record<string, 'browser' | 'record'>;
    toggleDatetimeIana: (col: MetaColumn) => void;
    actionsEnabled: boolean;
    onOpenColumnSelector: () => void;
  };
</script>

<Table.Header class="sticky top-0 z-80 bg-background/90 backdrop-blur-sm supports-backdrop-filter:bg-background/70">
  <Table.Row>
    {#if rowSelectionEnabled}
      <Table.Head
        bind:ref={stickyColumnsState.checkboxHeadRef}
        class="w-10 min-w-10 max-w-10 sticky left-0 z-70 bg-neutral-200 dark:bg-neutral-800 bg-clip-border px-2"
      >
        <div class={cn('flex items-center justify-center', rowChromeH)}>
          <Checkbox
            id="select-all-table-header"
            class={checkboxInteractiveClass}
            checked={allOnPageSelected}
            indeterminate={headerIndeterminate}
            onCheckedChange={() => toggleAllOnPage()}
            aria-label={$t('system.entities.list.select_all')}
          />
        </div>
      </Table.Head>
    {/if}
    {#each shownColumns as col (col.key)}
      {#if stickyColumnsGroup.some((s) => s.key === col.key)}
        <Table.Head
          style="left: {stickyColumnsState.state.stickyLeftOffsets[col.key] ?? 0}px;"
          class={stickyCellClassWithCompute(col.key, stickyColumnsGroup, visibleKeys, true) ??
            (isColumnSortable(col)
              ? rowsLoading
                ? 'relative z-10 select-none opacity-60'
                : 'relative z-10 cursor-pointer select-none'
              : 'relative z-10')}
          onclick={() => handleSortClick(col)}
        >
          <div use:stickyColumnsState.stickyRef={{ key: col.key, isHead: true }}>
            <span class="{col.header_label_hidden ? 'flex w-full items-center justify-center gap-1' : 'inline-flex items-center gap-1'} {sortKey === col.key ? 'text-primary font-semibold' : ''}">
              {#if col.icon}<DynamicIcon name={col.icon} size={14} class="shrink-0 opacity-70" />{/if}
              {#if col.header_label_hidden}<span class="sr-only">{$t(col.label_key)}</span>{:else}{$t(col.label_key)}{/if}
              {#if isColumnSortable(col)}
                {#if sortKey !== col.key}
                  <ArrowUpDown class={rowsLoading ? 'size-3 opacity-30' : 'size-3 opacity-60'} />
                {:else if sortDir === 'asc'}
                  <ArrowUp class={rowsLoading ? 'size-3 opacity-30' : 'size-3'} />
                {:else}
                  <ArrowDown class={rowsLoading ? 'size-3 opacity-30' : 'size-3'} />
                {/if}
              {/if}
            </span>
          </div>
        </Table.Head>
      {:else}
        <Table.Head
          class={cn(
            stickyCellClassWithCompute(col.key, stickyColumnsGroup, visibleKeys, true) ??
              (isColumnSortable(col)
                ? rowsLoading
                  ? 'relative z-10 select-none opacity-60'
                  : 'relative z-10 cursor-pointer select-none'
                : 'relative z-10'),
            datetimeIanaHeadHighlightClass(col, datetimeIanaModeByKey)
          )}
          onclick={(e) => {
            const el = e.target as HTMLElement | null;
            if (el?.closest?.('[data-pb-datetime-iana-toggle]')) return;
            handleSortClick(col);
          }}
        >
          {#if col.datetime_iana_toggle}
            <div class="flex w-full min-w-0 items-center justify-between gap-1">
              <span class="inline-flex min-w-0 items-center gap-1 {sortKey === col.key ? 'text-primary font-semibold' : ''}">
                {#if col.icon}<DynamicIcon name={col.icon} size={14} class="shrink-0 opacity-70" />{/if}
                {#if col.header_label_hidden}<span class="sr-only">{$t(col.label_key)}</span>{:else}{$t(col.label_key)}{/if}
                {#if isColumnSortable(col)}
                  {#if sortKey !== col.key}
                    <ArrowUpDown class={rowsLoading ? 'size-3 opacity-30' : 'size-3 opacity-60'} />
                  {:else if sortDir === 'asc'}
                    <ArrowUp class={rowsLoading ? 'size-3 opacity-30' : 'size-3'} />
                  {:else}
                    <ArrowDown class={rowsLoading ? 'size-3 opacity-30' : 'size-3'} />
                  {/if}
                {/if}
              </span>
              <Tooltip.Root>
                <Tooltip.Trigger>
                  {#snippet child({ props })}
                    <button
                      type="button"
                      {...props}
                      data-pb-datetime-iana-toggle
                      class="inline-flex shrink-0 rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                      aria-label={(datetimeIanaModeByKey[col.key] ?? 'browser') === 'browser'
                        ? $t('system.entities.list.datetime_iana.hint_browser')
                        : $t('system.entities.list.datetime_iana.hint_record')}
                      onclick={(e) => {
                        e.stopPropagation();
                        toggleDatetimeIana(col);
                      }}
                    >
                      {#if (datetimeIanaModeByKey[col.key] ?? 'browser') === 'browser'}
                        <Globe class="size-3.5 opacity-90" />
                      {:else}
                        <MapPin class="size-3.5 opacity-90" />
                      {/if}
                    </button>
                  {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content>
                  {(datetimeIanaModeByKey[col.key] ?? 'browser') === 'browser'
                    ? $t('system.entities.list.datetime_iana.hint_browser')
                    : $t('system.entities.list.datetime_iana.hint_record')}
                </Tooltip.Content>
              </Tooltip.Root>
            </div>
          {:else}
            <span class="{col.header_label_hidden ? 'flex w-full items-center justify-center gap-1' : 'inline-flex items-center gap-1'} {sortKey === col.key ? 'text-primary font-semibold' : ''}">
              {#if col.icon}<DynamicIcon name={col.icon} size={14} class="shrink-0 opacity-70" />{/if}
              {#if col.header_label_hidden}<span class="sr-only">{$t(col.label_key)}</span>{:else}{$t(col.label_key)}{/if}
              {#if isColumnSortable(col)}
                {#if sortKey !== col.key}
                  <ArrowUpDown class={rowsLoading ? 'size-3 opacity-30' : 'size-3 opacity-60'} />
                {:else if sortDir === 'asc'}
                  <ArrowUp class={rowsLoading ? 'size-3 opacity-30' : 'size-3'} />
                {:else}
                  <ArrowDown class={rowsLoading ? 'size-3 opacity-30' : 'size-3'} />
                {/if}
              {/if}
            </span>
          {/if}
        </Table.Head>
      {/if}
    {/each}
    {#if actionsEnabled}
      <Table.Head
        class="w-10 min-w-10 max-w-10 sticky right-0 z-70 bg-neutral-200 dark:bg-neutral-800 bg-clip-border px-2"
      >
        <div class={cn('flex items-center justify-center', rowChromeH)}>
          <Button
            variant="ghost"
            size="icon-sm"
            onclick={onOpenColumnSelector}
            aria-label={$t('system.entities.list.columns')}
            title={$t('system.entities.list.columns')}
            data-testid="elt-column-selector"
          >
            <Columns3 class="size-4" />
          </Button>
        </div>
      </Table.Head>
    {/if}
  </Table.Row>
</Table.Header>
