<script lang="ts">
  import { t } from '$lib/i18n';
  import { uiLang } from '$lib/i18n/store.svelte';
  import { Badge } from '@primebrick/ui';
  import { Button } from '@primebrick/ui';
  import { toDisplayString, formatUiDate, formatUiDateTime } from '@primebrick/ui';
  import { FILTER_OPERATOR_KEY } from '@primebrick/ui';
  import { X as XIcon } from '@primebrick/ui/vendor/lucide';
  import { Eraser as EraserIcon } from '@primebrick/ui/vendor/lucide';
  import type { MetaColumn, AdvancedFilter } from '$lib/entity-list/types';

  interface FilterBarProps {
    hasAppliedFilters: boolean;
    filterValues: Record<string, unknown>;
    advancedFilters: AdvancedFilter[];
    filterableColumns: MetaColumn[];
    onResetFilters: () => void;
    onFilterValuesChange: (values: Record<string, unknown>) => void;
    onAdvancedFiltersChange: (filters: AdvancedFilter[]) => void;
  }

  let {
    hasAppliedFilters,
    filterValues,
    advancedFilters,
    filterableColumns,
    onResetFilters,
    onFilterValuesChange,
    onAdvancedFiltersChange
  }: FilterBarProps = $props();

  function formatBadgeValue(col: MetaColumn, value: unknown): string {
    if (col.type === 'badge' && col.badge?.values) {
      const badgeValue = col.badge.values[value as string];
      if (badgeValue) {
        return badgeValue.label_text ?? (badgeValue.label_key ? $t(badgeValue.label_key) : toDisplayString(value));
      }
    }
    return toDisplayString(value);
  }

  function formatFilterDateValue(isoString: string): string {
    if (!isoString) return "";
    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) return isoString;

      // The shared short helpers — the same vocabulary as table cells,
      // never a hand-rolled long format ("short ovunque", user-ratified).
      const isDateTime = isoString.includes('T') || isoString.includes(':');
      return isDateTime ? formatUiDateTime(date, $uiLang) : formatUiDate(date, $uiLang);
    } catch {
      return isoString;
    }
  }
</script>

{#if hasAppliedFilters}
  <div class="flex flex-wrap items-center gap-2">
    <Button
      variant="ghost"
      size="xs"
      onclick={onResetFilters}
    >
      <EraserIcon class="size-3.5" />
      {$t('app.common.clear_all')}
    </Button>
    <div class="h-6 w-px divider-primary-gradient" aria-hidden="true"></div>
    {#if filterValues && Object.keys(filterValues).length > 0}
      {#each Object.entries(filterValues) as [key, value] (key)}
        {@const col = filterableColumns.find((c) => c.key === key)}
        {#if col}
          {@const operator = col.type === 'text' ? 'contains' as const : '=' as const}
          {@const formattedValue = col.type === 'date' || col.type === 'datetime' ? formatFilterDateValue(String(value)) : formatBadgeValue(col, value)}
          <Badge
            variant="secondary"
            class="gap-1.5 pr-1"
          >
            <span class="text-xs font-bold text-foreground">{$t(col.label_key)}</span>
            <span class="text-xs text-primary">{$t(`system.entities.list.operators.${FILTER_OPERATOR_KEY[operator]}`)}</span>
            <span class="text-xs italic text-muted-foreground">{formattedValue}</span>
            <button
              type="button"
              class="ml-0.5 inline-flex size-4 cursor-pointer items-center justify-center rounded-full hover:bg-muted-foreground/20"
              onclick={() => {
                const next = { ...filterValues };
                delete next[key];
                onFilterValuesChange?.(next);
              }}
              aria-label={$t('app.common.remove')}
            >
              <XIcon class="size-3" />
            </button>
          </Badge>
        {/if}
      {/each}
    {/if}
    {#if advancedFilters && advancedFilters.length > 0}
      {#each advancedFilters as filter (filter.id)}
        {@const col = filterableColumns.find((c) => c.key === filter.field)}
        {#if col}
          {@const formattedValue = (() => {
            if (Array.isArray(filter.value)) {
              return filter.value.map((v) => formatBadgeValue(col, v)).join(", ");
            } else if (filter.operator === "BETWEEN" && typeof filter.value === "object" && filter.value !== null && "start" in filter.value && "end" in filter.value) {
              const startFormatted = formatFilterDateValue(toDisplayString(filter.value.start));
              const endFormatted = formatFilterDateValue(toDisplayString(filter.value.end));
              return `${startFormatted} e ${endFormatted}`;
            } else if (col.type === 'date' || col.type === 'datetime') {
              return formatFilterDateValue(toDisplayString(filter.value));
            } else {
              return formatBadgeValue(col, filter.value);
            }
          })()}
          <Badge
            variant="secondary"
            class="gap-1.5 pr-1"
          >
            <span class="text-xs font-bold text-foreground">{$t(col.label_key)}</span>
            <span class="text-xs text-primary">{$t(`system.entities.list.operators.${FILTER_OPERATOR_KEY[filter.operator]}`)}</span>
            <span class="text-xs italic text-muted-foreground">{formattedValue}</span>
            <button
              type="button"
              class="ml-0.5 inline-flex size-4 cursor-pointer items-center justify-center rounded-full hover:bg-muted-foreground/20"
              onclick={() => {
                const next = advancedFilters.filter((f) => f.id !== filter.id);
                onAdvancedFiltersChange?.(next);
              }}
              aria-label={$t('app.common.remove')}
            >
              <XIcon class="size-3" />
            </button>
          </Badge>
        {/if}
      {/each}
    {/if}
  </div>
{:else}
  <span class="text-xs italic text-muted-foreground/70">{$t('system.entities.list.filter_badge.no_filters_applied')}</span>
{/if}
