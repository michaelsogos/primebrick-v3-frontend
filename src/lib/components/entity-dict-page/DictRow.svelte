<script lang="ts">
  /**
   * DictRow — one row of the dict archetype, the ConfigListRow anatomy:
   *
   *   left 6/12:  checkbox + 3-line identity
   *     L1: icon | display_name | tooltip-icon | TAGS — the dict `code` is
   *         a tag (never a field: keys are immutable after creation);
   *         version is NOT a tag.
   *     L2: description — convention-derived `<label_key>.description`,
   *         or an explicit `description[_key]` column; hidden otherwise.
   *     L3: version badge | last update | who — the audit line.
   *   center 4/12: the VALUE field — for dict entities `label_key`
   *     (TranslationKeyCell); the only editable input in the row.
   *   right 2/12: reorder chevrons → taint-undo → the single item CTA —
   *     delete (trash) or restore when deleted. The page itself is the
   *     editor, so no edit/preview/version-history entries; when a dict
   *     entity ever gains >1 item CTA, escalate to the actions menu.
   */
  import { t, formatUiDateTime } from '$lib/i18n';
  import { uiLang } from '$lib/i18n/store.svelte';
  import { Badge, Button, Checkbox, DynamicIcon, SelectableRow, toDisplayString } from '@primebrick/ui';
  import FormFieldDispatcher from '$lib/entity-form/FormFieldDispatcher.svelte';
  import TranslationKeyCell from './TranslationKeyCell.svelte';
  import DictFieldCell from './DictFieldCell.svelte';
  import { Handle as SortableHandle } from '$lib/components/ui/sortable';
  import type { MetaColumn } from '@primebrick/ui';
  import {
    ChevronUp,
    ChevronDown,
    Info,
    SlidersHorizontal,
    Trash2,
    Undo2,
  } from '@primebrick/ui/vendor/lucide';
  import { openSheet } from '$lib/shell/sheets/sheet-manager.svelte';

  let {
    row,
    uid,
    entity,
    service,
    title_text,
    translation_key,
    entities_ns,
    pending_owner,
    display_field,
    editable_columns,
    extras_columns = [],
    columns_map,
    values,
    errors = {},
    tainted = false,
    selected = false,
    pending = false,
    deleted = false,
    can_update = true,
    can_delete = false,
    can_restore = false,
    orderable = false,
    sortable = false,
    reorder_first = false,
    reorder_last = false,
    onchange,
    onrevert,
    ontoggle,
    ondelete,
    onrestore,
    onpendingdelete,
    onmoveup,
    onmovedown,
  }: {
    row: Record<string, unknown>;
    uid: string;
    entity: string;
    /** Owning module code — seq-bound controls resolve the module-local
     *  builtin registry through it (see FormFieldDispatcher). */
    service?: string;
    title_text: string;
    /** meta.translation_key — the label cell's rows vocabulary scope. */
    translation_key: string;
    /** meta.entities_ns — forwarded to the version-history sheet. */
    entities_ns?: string;
    /** Pending-queue owner — translations queued here flush with THIS page's save. */
    pending_owner: string;
    /** meta.display_field — the row's VALUE column (label_key on dicts). */
    display_field?: string;
    editable_columns: MetaColumn[];
    /** Update-editable columns NOT rendered inline — the `entity.dictExtras`
     *  sheet's field set (empty → no extras CTA). Same set on saved and
     *  pending rows. */
    extras_columns?: MetaColumn[];
    columns_map?: ReadonlyMap<string, MetaColumn>;
    values: Record<string, unknown>;
    errors?: Record<string, string[]>;
    tainted?: boolean;
    selected?: boolean;
    /** Confirmed-not-yet-saved row (composer→pending lifecycle): INFO
     *  accent = "da salvare" marking, undo-drop CTA instead of delete. */
    pending?: boolean;
    deleted?: boolean;
    can_update?: boolean;
    can_delete?: boolean;
    can_restore?: boolean;
    orderable?: boolean;
    /** Render the drag grip — only meaningful inside a `Sortable.Item`
     *  subtree (flat orderable dict pages); absent there the grip would
     *  be a dead affordance, so callers pass false in grouped mode. */
    sortable?: boolean;
    reorder_first?: boolean;
    reorder_last?: boolean;
    onchange: (key: string, value: unknown) => void;
    onrevert?: () => void;
    ontoggle?: (checked: boolean) => void;
    ondelete?: () => void;
    onrestore?: () => void;
    /** Pending drop — destructive local delete (zero server request,
     *  the row never existed server-side): Trash2 + destructive tone,
     *  same affordance as `dict-row-delete`, NOT an undo/revert. */
    onpendingdelete?: () => void;
    onmoveup?: () => void;
    onmovedown?: () => void;
  } = $props();

  const row_uid = $derived(toDisplayString(row[uid] ?? ''));

  /** The VALUE column — display_field when it is editable, else the
   *  canonical dict label column (`label_key`); `format:"i18n_key"`
   *  then governs HOW it renders (TranslationKeyCell), not WHICH column. */
  const valueColumn = $derived(
    editable_columns.find((c) => c.key === display_field) ??
      editable_columns.find((c) => c.key === 'label_key'),
  );

  /** L1 icon — rendered ONLY when the entity maps an `icon` column and the
   *  row carries a value; absent column/value → no icon (no default). */
  const rowIcon = $derived(
    columns_map?.has('icon') && row['icon'] ? toDisplayString(row['icon']) : '',
  );

  /** The row's i18n stem — the VALUE column's live value (`label_key` on
   *  keyed dicts). Derived desc/tooltip keys are suffixes on this stem —
   *  the seeded composition convention (`…rows.<code>.description`,
   *  same as `entities.ai_model.qwen3_4b.description`). */
  const labelStem = $derived(toDisplayString(values[display_field ?? 'label_key'] ?? ''));

  /** L2 desc — an explicit `description_key`/`description` column wins
   *  (non-keyed dicts, name_local family); else the derived
   *  `<stem>.description` key, rendered only when it resolves
   *  (missing translation → absent line, no invented content). */
  const desc = $derived.by(() => {
    if (columns_map?.has('description_key')) {
      const k = toDisplayString(row['description_key'] ?? '').trim();
      if (!k) return '';
      const v = $t(k);
      return v === k ? '' : v;
    }
    if (columns_map?.has('description')) {
      return toDisplayString(row['description'] ?? '').trim();
    }
    if (!labelStem) return '';
    const k = `${labelStem}.description`;
    const v = $t(k);
    return v === k ? '' : v;
  });

  /** L1 tooltip icon — explicit `tooltip_key`/`tooltip` column wins; else
   *  the derived `<stem>.tooltip` key; absent → no icon, no fallback to
   *  the desc text (that text already owns LINE 2). */
  const tooltip = $derived.by(() => {
    if (columns_map?.has('tooltip_key')) {
      const k = toDisplayString(row['tooltip_key'] ?? '').trim();
      if (!k) return '';
      const v = $t(k);
      return v === k ? '' : v;
    }
    if (columns_map?.has('tooltip')) {
      return toDisplayString(row['tooltip'] ?? '').trim();
    }
    if (!labelStem) return '';
    const k = `${labelStem}.tooltip`;
    const v = $t(k);
    return v === k ? '' : v;
  });

  const version = $derived(row['version'] as number | undefined);
  const updatedAt = $derived(
    row['updated_at'] ? formatUiDateTime(toDisplayString(row['updated_at']), $uiLang) : '',
  );
  // Same fallback pattern as ConfigListRow: updated_by_name (join) → raw.
  const updatedByName = $derived(
    row['updated_by_name'] && toDisplayString(row['updated_by_name']).trim()
      ? toDisplayString(row['updated_by_name'])
      : row['updated_by'] && toDisplayString(row['updated_by']).trim()
        ? toDisplayString(row['updated_by'])
        : '',
  );

  function openVersionHistory() {
    openSheet('entity.versionHistory', { entity, entities_ns, rowUuid: row_uid });
  }

  /** Extras affordance — a column outside the inline anatomy carries an
   *  inline-row error (e.g. a required extra missing on a pending row):
   *  the CTA turns destructive so the remediation path is visible from
   *  the row, never a silent `canSave` block. */
  const extrasError = $derived(
    extras_columns.some((c) => (errors[c.key]?.length ?? 0) > 0),
  );

  function openExtras() {
    openSheet('entity.dictExtras', {
      columns: extras_columns,
      columns_map: columns_map ?? new Map(),
      // Live getters — the page replaces the row map on every commit;
      // closures over the $props reads always resolve the CURRENT one.
      values: () => values,
      errors: () => errors,
      onchange,
      translation_key,
      pending_owner,
      title: title_text,
      service,
      readonly: !can_update || deleted,
    });
  }
</script>

<SelectableRow
  id={row_uid}
  {selected}
  warning={tainted}
  info={pending}
  on_toggle_select={(_id, checked) => ontoggle?.(checked)}
  class="grid grid-cols-12 items-start gap-4"
>
  <!-- Left 6/12: drag grip | checkbox | 3-line identity -->
  <div class="col-span-6 flex items-start gap-3 min-w-0">
    {#if sortable}
      <span
        data-testid="dict-row-drag"
        class="-ml-1 mt-0.5 shrink-0 {deleted ? 'pointer-events-none opacity-40' : ''}"
      >
        <SortableHandle />
      </span>
    {/if}
    <Checkbox
      checked={selected}
      onCheckedChange={(c) => ontoggle?.(c === true)}
      class="mt-1"
      aria-label={$t('system.entities.list.keys.select')}
    />
    <div class="min-w-0">
      <!-- L1: icon | display_name | tooltip-icon | TAGS -->
      <div class="flex items-center gap-2">
        {#if rowIcon}
          <DynamicIcon name={rowIcon} class="size-4 shrink-0 text-muted-foreground" />
        {/if}
        <p class="truncate font-medium {deleted ? 'line-through opacity-60' : ''}">{title_text}</p>
        {#if tooltip}
          <Info class="size-3.5 shrink-0 text-muted-foreground" title={tooltip} />
        {/if}
        <Badge
          variant="outline"
          class="shrink-0 border-muted-foreground/30 bg-muted/50 font-mono text-xs text-muted-foreground"
          title={toDisplayString(row['code'] ?? '')}
        >
          {row['code']}
        </Badge>
        {#if deleted}
          <Badge variant="destructive" class="shrink-0 text-xs">{$t('app.common.deleted_record')}</Badge>
        {/if}
      </div>
      <!-- L2: desc — hidden when the meta carries no desc column -->
      {#if desc}
        <p class="text-sm text-muted-foreground">{desc}</p>
      {/if}
      <!-- L3: version badge | audit sentence — same anatomy as
           ConfigListRow: primary connectors, italic muted values, who
           only ever rides with when. -->
      {#if version || updatedAt}
        <div class="mt-0.5 flex items-center gap-2">
          {#if version}
            <button
              type="button"
              onclick={openVersionHistory}
              class="inline-flex"
              title={$t('system.entities.version_history.title')}
              aria-label={$t('system.entities.version_history.title')}
            >
              <Badge class="cursor-pointer border border-primary text-xs font-semibold hover:bg-primary/10" variant="outline">
                v{version}
              </Badge>
            </button>
          {/if}
          {#if updatedAt && updatedByName}
            <div class="flex items-center gap-x-2 whitespace-nowrap text-xs">
              <span class="text-primary">{$t('app.common.last_updated_prefix')}</span>
              <span class="italic text-muted-foreground">{updatedAt}</span>
              <span class="text-primary">{$t('app.common.last_updated_by_mid')}</span>
              <span class="italic text-muted-foreground">{updatedByName}</span>
            </div>
          {:else if updatedAt}
            <div class="flex items-center gap-x-2 whitespace-nowrap text-xs">
              <span class="text-primary">{$t('app.common.last_updated_prefix')}</span>
              <span class="italic text-muted-foreground">{updatedAt}</span>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  <!-- Center 4/12: the VALUE field -->
  <div class="col-span-4 min-w-0 flex items-center justify-center" data-dict-cell={valueColumn?.key}>
    {#if valueColumn}
      <div class="w-full min-w-0">
        <DictFieldCell
          column={valueColumn}
          errors={errors[valueColumn.key]}
          required={valueColumn.nullable === false}
        >
          {#snippet control({ id })}
            {#if valueColumn.format === 'i18n_key'}
              <TranslationKeyCell
                column={valueColumn}
                value={toDisplayString(values[valueColumn.key] ?? '')}
                record={values}
                {translation_key}
                {pending_owner}
                readonly={!can_update || deleted}
                {id}
                onchange={(v) => onchange(valueColumn.key, v)}
              />
            {:else}
              <FormFieldDispatcher
                column={valueColumn}
                bind:value={() => values[valueColumn.key], (v) => onchange(valueColumn.key, v)}
                record={values}
                served_record={row}
                columns={columns_map}
                {service}
                readonly={!can_update || deleted}
                controlProps={{
                  id,
                  'aria-invalid': (errors[valueColumn.key]?.length ?? 0) > 0 || undefined,
                  'aria-describedby': errors[valueColumn.key]?.length ? `${id}-error` : undefined,
                }}
              />
            {/if}
          {/snippet}
        </DictFieldCell>
      </div>
    {/if}
  </div>

  <!-- Right 2/12: extras CTA → chevrons → taint-undo → single item CTA.
       `items-start` grid + `pt-7` keeps CTAs aligned with the input row
       when a field error line grows a cell. -->
  <div class="col-span-2 flex items-center justify-end gap-1 pt-7">
    {#if extras_columns.length > 0}
      <Button
        variant="ghost"
        size="icon-sm"
        onclick={openExtras}
        title={$t('system.entities.dict.extras')}
        aria-label={$t('system.entities.dict.extras')}
        data-testid="dict-row-extras"
      >
        <SlidersHorizontal class="size-4 {extrasError ? 'text-destructive' : ''}" />
      </Button>
    {/if}
    {#if orderable}
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={reorder_first || deleted}
        onclick={onmoveup}
        title={$t('app.common.move_up')}
        aria-label={$t('app.common.move_up')}
        data-testid="dict-row-move-up"
      >
        <ChevronUp class="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={reorder_last || deleted}
        onclick={onmovedown}
        title={$t('app.common.move_down')}
        aria-label={$t('app.common.move_down')}
        data-testid="dict-row-move-down"
      >
        <ChevronDown class="size-4" />
      </Button>
    {/if}
    {#if tainted && onrevert}
      <Button
        variant="ghost"
        size="icon-sm"
        onclick={onrevert}
        title={$t('app.common.revert_changes')}
        aria-label={$t('app.common.revert_changes')}
        data-testid="dict-row-revert"
      >
        <Undo2 class="size-4 text-warning" />
      </Button>
    {/if}
    {#if pending}
      {#if onpendingdelete}
        <Button
          variant="ghost"
          size="icon-sm"
          onclick={onpendingdelete}
          title={$t('app.common.discard')}
          aria-label={$t('app.common.discard')}
          data-testid="dict-pending-delete"
        >
          <Trash2 class="size-4 text-destructive" />
        </Button>
      {/if}
    {:else if deleted}
      {#if can_restore}
        <Button
          variant="ghost"
          size="icon-sm"
          onclick={onrestore}
          title={$t('app.common.restore')}
          aria-label={$t('app.common.restore')}
          data-testid="dict-row-restore"
        >
          <DynamicIcon name="trash-arrow-up" class="size-4" />
        </Button>
      {/if}
    {:else if can_delete}
      <Button
        variant="ghost"
        size="icon-sm"
        onclick={ondelete}
        title={$t('app.common.delete')}
        aria-label={$t('app.common.delete')}
        data-testid="dict-row-delete"
      >
        <Trash2 class="size-4 text-destructive" />
      </Button>
    {/if}
  </div>
</SelectableRow>
