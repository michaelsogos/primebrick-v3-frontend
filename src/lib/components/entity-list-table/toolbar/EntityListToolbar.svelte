<script lang="ts">
  import { t } from '$lib/i18n';
  import { SearchBar, ViewModeToggle, FilterPresetToolbar } from '.';
  import { Divider, DeletionFilterToggle } from '@primebrick/ui';
  import { Columns3 } from '@primebrick/ui/vendor/lucide'
  import { Funnel, Plus } from '@primebrick/ui/vendor/lucide';
  import { Button } from '@primebrick/ui';
  import { RefreshButton } from '@primebrick/ui';
  import { Toolbar } from '@primebrick/ui';
  import { DynamicIcon } from '@primebrick/ui';
  import type { EntityCustomAction, FilterPreset, MetaColumn, ViewName } from '$lib/entity-list/types';
  import { actionChromeButtonProps } from '@primebrick/ui';

  interface ToolbarProps {
    search: string;
    onSearchInput: (value: string) => void;
    searchInKeys: string[] | null;
    searchableColumns: MetaColumn[];
    onSearchInKeysChange: (keys: string[] | null) => void;
    toggleSearchKey: (key: string) => void;
    viewMode: ViewName;
    onViewModeChange: (mode: ViewName) => void;
    deletionFilterMode: 'non_deleted' | 'deleted' | 'all';
    onDeletionFilterModeChange: (mode: 'non_deleted' | 'deleted' | 'all') => void;
    hasSoftDelete?: boolean;
    rowsLoading: boolean;
    refreshDisabled: boolean;
    onRefresh: () => void;
    filterableColumns: MetaColumn[];
    /** Funnel CTA handler — toggle semantics owned by the sheet-sync
     *  composable (open/close + live props; no parallel boolean state). */
    onToggleFilters: () => void;
    onColumnSelectorClick: () => void;
    onCreateAction?: () => void;
    /** Create CTA chrome — `label_key` overrides the generic "New" copy;
     *  `icon` is the AUTHORED override (meta action `create.single` or an
     *  explicit page prop). Absent → the generic `+` default below.
     *  Route/nav icons never reach this prop — a page icon is not an
     *  action icon. */
    create_cta?: { label_key?: string; icon?: string };
    /** First-toolbar entity-level custom CTAs (`meta.table.entity_custom_actions`)
     *  — selection-independent actions rendered beside the create CTA. */
    entityLevelCustomActions?: EntityCustomAction[];
    onEntityLevelCustomAction?: (action: EntityCustomAction) => void;
    /** Declared toolbar filter presets (`meta.table.filter_presets`). */
    filterPresets?: readonly FilterPreset[];
    /** Active option id per preset (`preset.id → option.id`). */
    presetSelections?: Record<string, string>;
    onPresetChange?: (presetId: string, optionId: string) => void;
  }

  let {
    search,
    onSearchInput,
    searchInKeys,
    searchableColumns,
    onSearchInKeysChange,
    toggleSearchKey,
    viewMode,
    onViewModeChange,
    deletionFilterMode,
    onDeletionFilterModeChange,
    hasSoftDelete = true,
    rowsLoading,
    refreshDisabled,
    onRefresh,
    filterableColumns,
    onToggleFilters,
    onColumnSelectorClick,
    onCreateAction,
    create_cta,
    entityLevelCustomActions = [],
    onEntityLevelCustomAction,
    filterPresets = [],
    presetSelections = {},
    onPresetChange
  }: ToolbarProps = $props();
</script>

<Toolbar card={false}>
  {#snippet left()}
  <div class="flex min-w-0 flex-1 basis-0 items-center gap-2 sm:min-w-[260px] sm:max-w-[520px]">
    <SearchBar
      data_testid="entity-search"
      search={search}
      onSearchInput={onSearchInput}
      searchInKeys={searchInKeys}
      searchableColumns={searchableColumns}
      onSearchInKeysChange={onSearchInKeysChange}
      toggleSearchKey={toggleSearchKey}
    />
  </div>
  {/snippet}

  <div class="flex items-center justify-end gap-2">
    <ViewModeToggle
      viewMode={viewMode}
      onViewModeChange={onViewModeChange}
    />
    <Divider />

    {#if hasSoftDelete}
      <DeletionFilterToggle
        deletionFilterMode={deletionFilterMode}
        onDeletionFilterModeChange={onDeletionFilterModeChange}
        test_id="entity-deletion-filter"
      />
      <Divider />
    {/if}

    {#each filterPresets as preset (preset.id)}
      <FilterPresetToolbar
        {preset}
        selected={presetSelections[preset.id] ?? preset.default_option}
        onSelect={(optionId) => onPresetChange?.(preset.id, optionId)}
      />
      <Divider />
    {/each}

    <Button
      variant="ghost"
      size="sm"
      type="button"
      onclick={onColumnSelectorClick}
      aria-label={$t('system.entities.list.columns')}
      title={$t('system.entities.list.columns')}
      data-testid="elt-toolbar-column-selector"
    >
      <Columns3 class="size-4" />
      <span class="hidden @4xl:inline">{$t('system.entities.list.columns')}</span>
    </Button>

    {#if filterableColumns.length > 0}
      <Button
        variant="ghost"
        size="sm"
        type="button"
        onclick={onToggleFilters}
        aria-label={$t('system.entities.list.filters')}
        title={$t('system.entities.list.filters')}
      >
        <Funnel class="size-4" />
        <span class="hidden @4xl:inline">{$t('system.entities.list.filters')}</span>
      </Button>
    {/if}

    <RefreshButton
      onclick={onRefresh}
      loading={rowsLoading}
      disabled={rowsLoading || refreshDisabled}
    />

    {#if onCreateAction || entityLevelCustomActions.length > 0}
      <Divider />
    {/if}
    {#each entityLevelCustomActions as action (action.action_name)}
      <Button
        {...actionChromeButtonProps(action, 'outline')}
        size="sm"
        type="button"
        data-testid={`entity-custom-action-${action.action_name}`}
        onclick={() => onEntityLevelCustomAction?.(action)}
        aria-label={$t(action.translation_key)}
        title={$t(action.translation_key)}
      >
        {#if action.icon}
          <DynamicIcon name={action.icon} size={16} />
        {/if}
        <span class="hidden @4xl:inline">{$t(action.translation_key)}</span>
      </Button>
    {/each}
    {#if onCreateAction}
      <Button
        variant="default"
        size="sm"
        type="button"
        data-testid="entity-create-cta"
        onclick={onCreateAction}
        aria-label={$t(create_cta?.label_key ?? 'system.entities.list.new')}
        title={$t(create_cta?.label_key ?? 'system.entities.list.new')}
      >
        {#if create_cta?.icon}
          <DynamicIcon name={create_cta.icon} size={16} />
        {:else}
          <Plus size={16} />
        {/if}
        <span class="hidden @4xl:inline">{$t(create_cta?.label_key ?? 'system.entities.list.new')}</span>
      </Button>
    {/if}
  </div>
</Toolbar>
