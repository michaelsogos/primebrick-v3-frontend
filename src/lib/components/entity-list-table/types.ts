import type { Snippet } from 'svelte';
import type { MetaColumn, SortDir, ViewName, AdvancedFilter, EntityAction, RowCustomAction, BulkCustomAction, EntityCustomAction, DeletionFilterMode, FilterPreset } from '$lib/entity-list/types';

export type CellArgs<TRow extends Record<string, unknown>> = {
  row: TRow;
  column: MetaColumn;
  /**
   * Live IANA datetime view state owned by the table — provided so a `cell`
   * override can forward them to the standard `TableCell` fallback. Present
   * since remote pages supply cells from a separate Svelte bundle whose
   * `bind:` props cannot flow back to the host table.
   */
  datetimeIanaModeByKey?: Record<string, 'browser' | 'record'>;
  datetimeIanaRenderTick?: number;
  /**
   * Batch-loaded sparkline buckets (`column.key → {by_key, bucket_unit}`) —
   * fed to `type:"sparkline"` cells by the default `TableCell`; a `cell`
   * override may forward it verbatim.
   */
  sparklineData?: Record<string, { by_key: Record<string, unknown[]>; bucket_unit?: string }>;
};

export type ColumnOrderState = {
  sticky?: string[];
  data?: string[];
  auditing?: string[];
};

/**
 * Row-CTA capability contract derived from `meta.actions` + filtered
 * `meta.table.row_custom_actions` — drives the per-row dropdown menu
 * (`EntityListTable.effectiveRowActions` → views → `TableRow`).
 */
export type EntityRowActions = {
  edit?: boolean;
  duplicate?: boolean;
  delete?: boolean;
  restore?: boolean;
  versionHistory?: boolean;
  custom_actions?: RowCustomAction[];
  /** CTA chrome overrides from `meta.actions[op]` (label_key/icon/color)
   *  — cosmetics only; logic stays standard (e.g. soft-delete-as-disable
   *  renders "Deactivate"+exec-stop). */
  edit_chrome?: ActionChrome;
  delete_chrome?: ActionChrome;
  restore_chrome?: ActionChrome;
  duplicate_chrome?: ActionChrome;
};

export type ActionChrome = Pick<EntityAction, 'label_key' | 'icon' | 'color' | 'variant' | 'confirm_key' | 'busy_key'>;

export type ViewMode = 'table' | 'cards' | 'cards_list';

export type ToolbarMode = 'filters' | 'bulk';

export type { DeletionFilterMode };

/**
 * Main props interface for EntityListTable component
 */
export type EntityListTableProps<TRow extends Record<string, unknown>> = {
  /** Meta column key whose values uniquely identify a row in the list (uuid, id, …). */
  uid: string;
  /** Entity type for API calls (e.g., 'customer', 'product') */
  entity?: string;
  /** Owning service for builtin entities — they mount on EVERY service,
   *  so the entity→service census map is last-wins ambiguous. The route
   *  context (`decl.module`) threads it through or side paths (row ops,
   *  audit, sheets, export) land on the wrong schema. */
  service?: string;
  /**
   * Snake_case singular translation key prefix for dynamic i18n keys.
   * Used by dialogs and version history to build keys like
   * `entities.${translationKey}.plural` and `entities.${translationKey}.fields.${field}`.
   * MUST be snake_case singular (no uppercase letters) — enforced at runtime
   * by `isSnakeCaseSingular()` in the meta-loading code.
   * Defaults to `entity` when not provided.
   */
  translationKey?: string;
  /**
   * Entity-label i18n namespace from the served `meta.entities_ns` —
   * `job` for service-owned entities, `system` for BE/core-owned entities.
   * Dialogs/panels compose `<entities_ns>.entities.<tk>.*`; CORE shared
   * vocabulary (`system.entities.list.*`, `system.entities.page_title.*`)
   * stays `system`. Defaults to `system` when absent.
   */
  entities_ns?: string;
  /** `meta.display_field`/`display_name` — threaded to the op invoker so
   *  confirm dialogs expand the record-identity template (auto-wired). */
  display_field?: string;
  display_name?: string;
  /**
   * Columns to render/select in the UI — the full root-level `columns` array
   * from the entity meta (ordered via `orderedColumns`). Sticky/audited
   * grouping is derived internally from the `sticky` / `audited` flags.
   */
  columns: MetaColumn[];
  /** Session-scoped (sessionStorage) storage key for per-group column ordering. */
  columnOrderStorageKey?: string;
  defaultSort?: { key: string; dir: SortDir };
  /** Initial view mode from `meta.table.default_view` (defaults to 'table'). */
  defaultView?: ViewName;
  pageSizeOptions?: number[];
  selectionLabelKey?: string;
  selectionLabelSingularKey?: string;
  selectionLabelText?: string;
  selectionLabelSingularText?: string;
  rows: TRow[];
  total: bigint;
  metaLoading: boolean;
  rowsLoading: boolean;
  error: string | null;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  search: string;
  onSearchInput: (value: string) => void;
  searchInKeys: string[] | null;
  onSearchInKeysChange: (keys: string[] | null) => void;
  sortKey: string | null;
  sortDir: SortDir;
  onSortChange: (key: string | null, dir: SortDir) => void;
  visibleKeys: string[];
  onVisibleKeysChange: (keys: string[]) => void;
  onResetColumnVisibility: (view: ViewName) => void;
  selectedKeys: string[];
  onSelectedKeysChange: (keys: string[]) => void;
  rowSelectionEnabled?: boolean;
  onRefresh: () => void;
  refreshDisabled?: boolean;
  rowActionsEnabled?: boolean;
  rowActions?: Snippet<[ { row: TRow } ]>;
  /**
   * Table-specific custom row CTA display config from
   * `meta.table.row_custom_actions`. Standard ops (edit/delete/….) are derived
   * from `entityActions` only — no parallel boolean flags.
   */
  entityCustomActions?: RowCustomAction[];
  /** Bulk-bar custom CTAs from `meta.table.bulk_custom_actions` — endpoint
   *  dispatch rides `meta.actions` (entity_op-declared routes). */
  entityBulkCustomActions?: BulkCustomAction[];
  /** First-toolbar entity-level custom CTAs from `meta.table.entity_custom_actions`
   *  — selection-independent actions rendered beside the create CTA (e.g.
   *  `new_folder` on the drive explorer). Endpoint dispatch rides
   *  `meta.actions` exactly like the other channels. */
  entityLevelCustomActions?: EntityCustomAction[];
  /**
   * Derived capability contract from `meta.actions`. When provided, standard
   * row/bulk CTAs are additionally gated on the op existing, being `enabled`,
   * and the user satisfying its `permissions`.
   */
  entityActions?: EntityAction[];
  customActionHandlers?: Record<string, (row: TRow) => void>;
  /** Consumer-owned handlers for bulk custom actions — consulted BEFORE the
   *  endpoint dispatch (the mirror of `customActionHandlers` for rows):
   *  consumers whose operations are not entity CRUD (e.g. the drive explorer
   *  bytepath RPCs) declare the action in meta and own the gesture. */
  bulkCustomActionHandlers?: Record<string, (action: BulkCustomAction) => void>;
  /** Consumer-owned handlers for entity-level custom actions — consulted
   *  BEFORE the endpoint dispatch (the exact mirror of the row/bulk
   *  consumer-first doctrine): consumers whose operations are not entity
   *  CRUD declare the action in meta and own the gesture. */
  entityLevelCustomActionHandlers?: Record<string, (action: EntityCustomAction) => void>;
  onCreateAction?: () => void;
  /** Meta-driven create CTA (route census `kind:"create"`) — `label_key`/`icon`
   *  override the generic "New" label in the toolbar button. */
  create_cta?: { label_key?: string; icon?: string };
  onEditAction?: (row: TRow) => void;
  /** Row dblclick override — `EntityTablePage` wires `entity.record`
   *  (update mode) for entities whose record surface is the sheet (no
   *  `kind:"detail"` census route). Absent → the built-in default opens
   *  the detail route in a new tab. */
  onRowDblClick?: (row: TRow) => void;
  filterValues?: Record<string, unknown>;
  onFilterValuesChange?: (values: Record<string, unknown>) => void;
  onResetFilters?: () => void;
  advancedFilters?: AdvancedFilter[];
  onAdvancedFiltersChange?: (filters: AdvancedFilter[], connector: 'AND' | 'OR') => void;
  deletionFilterMode?: 'non_deleted' | 'deleted' | 'all';
  onDeletionFilterModeChange?: (mode: 'non_deleted' | 'deleted' | 'all') => void;
  /** Declared toolbar filter presets (`meta.table.filter_presets`). */
  filterPresets?: readonly FilterPreset[];
  /** Active option id per preset (`preset.id → option.id`) — resolved by the list engine. */
  presetSelections?: Record<string, string>;
  onPresetChange?: (presetId: string, optionId: string) => void;
  /** Batch-loaded sparkline buckets: `column.key → {by_key, bucket_unit}` — fed to `type:"sparkline"` cells. */
  sparklineData?: Record<string, { by_key: Record<string, unknown[]>; bucket_unit?: string }>;
  /** Two-way with parent when the route uses `{#snippet cell}` and must mirror IANA datetime formatting. */
  datetimeIanaModeByKey?: Record<string, 'browser' | 'record'>;
  datetimeIanaRenderTick?: number;
  cell?: Snippet<[CellArgs<TRow>]>;
  metaLoadingView?: Snippet;
  rowsLoadingView?: Snippet;
  emptyView?: Snippet;
  errorView?: Snippet;
  loadingMessage?: string;
  noRecordsMessage?: string;
};
