import { pushNotification } from '$lib/errors/app-errors';
import { resolveRemoteSheetDecl } from '$lib/shell/modules-shell.svelte';
import type { MetaColumn } from '$lib/entity-list/types';

export type SheetSide = 'left' | 'right';

/**
 * Runtime list of every HOST-REGISTERED panel key — the type below derives
 * from it (single source). Remote-declared sheets (`<module>.<name>`,
 * `nav.sheets[]`) live outside this list: `openSheet` resolves host keys
 * first, then remote declarations via the module discovery payload, and
 * rejects anything else with a notification.
 */
export const SHEET_PANEL_IDS = [
  'shell.errors',
  'shell.versions',
  'shell.aiChat',
  'shell.aiGuide',
  'entity.searchIn',
  'entity.columns',
  'entity.filters',
  'entity.datetimeIana',
  'entity.versionHistory',
  'entity.jsonViewer',
  'entity.mapperViewer',
  'entity.record',
  'entity.dictExtras',
  'entity.sequencePattern',
  'entity.bulkEditor',
  'entity.bulkEditRows',
  'service.record',
  'config.currencySelect',
  'config.protocolSelect',
  'config.phonePrefixSelect',
  'config.regexFlags',
  'config.regexAiChat',
  'config.jsonAiChat',
  'json.aiChat',
  'config.badgeValueEdit',
  'shell.docs',
  'i18n.translationEditor',
  'explorer.security',
  'explorer.preview',
] as const;

export type SheetPanelId = (typeof SHEET_PANEL_IDS)[number];

export type SheetOpenOptions = {
  side?: SheetSide;
  /** Tailwind classes for `Sheet.Content` (width/padding, etc.). */
  contentClass?: string;
  /** When true, keep `panelId/props` after close (rare; defaults false). */
  keepMountedState?: boolean;
  /** When false, the sheet will not have a modal overlay (defaults true). */
  modal?: boolean;
  /**
   * Two-sheet stack (max 2 panes): when a sheet is already open, the
   * current panel slides to the LEFT slot and the new one takes the
   * right slot. Used by drill-down chrome (record → version history,
   * ref-cell drill-through). A stacked `closeSheet` pops the right pane
   * and the left one slides back — non-stacked opens clear the stack.
   */
  stack?: boolean;
};

export type SheetPanelPropsMap = {
  'explorer.security': {
    service: string;
    object_uuid: string;
    object_name?: string;
  };
  'explorer.preview': {
    service: string;
    object_uuid: string;
    object_name?: string;
    mime?: string | null;
  };
  'shell.errors': Record<string, never>;
  'shell.versions': Record<string, never>;
  'shell.aiChat': Record<string, never>;
  'shell.aiGuide': Record<string, never>;
  'entity.searchIn': {
    searchInKeys: string[] | null;
    searchableColumns: import('$lib/entity-list/types').MetaColumn[];
    onSearchInKeysChange: (keys: string[] | null) => void;
    toggleSearchKey: (key: string) => void;
  };
  'entity.columns': {
    stickyColumns: import('$lib/entity-list/types').MetaColumn[];
    nonAuditingColumns: import('$lib/entity-list/types').MetaColumn[];
    auditingColumns: import('$lib/entity-list/types').MetaColumn[];
    visibleKeys: string[];
    toggleColumnKey: (key: string) => void;
    onReorderKeys?: (group: 'sticky' | 'data' | 'auditing', keys: string[]) => void;
    onResetColumnVisibility: () => void;
  };
  'entity.datetimeIana': {
    datetimeIanaColumns: import('$lib/entity-list/types').MetaColumn[];
    modeByKey: Record<string, 'browser' | 'record'>;
    onToggle: (col: import('$lib/entity-list/types').MetaColumn) => void;
    disabled?: boolean;
  };
  'entity.filters': {
    /** Entity name — FiltersPanel resolves audit-actor options for audited columns. */
    entity?: string;
    /** Owning service — required for builtin entities (census map is
     *  last-wins ambiguous; without it audit-actor reads throw by
     *  construction rather than hitting the wrong schema). */
    service?: string;
    filterableColumns?: import('$lib/entity-list/types').MetaColumn[];
    filterValues?: Record<string, unknown>;
    onFilterValuesChange?: (values: Record<string, unknown>) => void;
    onResetFilters?: () => void;
    advancedFilters?: import('$lib/entity-list/types').AdvancedFilter[];
    onAdvancedFiltersChange?: (
      filters: import('$lib/entity-list/types').AdvancedFilter[],
      connector: 'AND' | 'OR'
    ) => void;
  };
  'entity.versionHistory': {
    entity: string;
    translationKey?: string;
    /** Entity-label i18n namespace (`meta.entities_ns`) — `system` for BE-owned entities. */
    entities_ns?: string;
    rowUuid: string;
    columns?: MetaColumn[];
    /** Owning service — required for builtin entities (census map is
     *  last-wins ambiguous; route context threads through or audit
     *  reads the wrong schema). */
    service?: string;
  };
  'entity.jsonViewer': {
    /** The cell's parsed JSON value (null-prototype safe — read-only). */
    value: unknown;
  };
  'entity.mapperViewer': {
    /** The cell's DST mapper document (parsed object or raw JSON text). */
    value: unknown;
    /** The owning wire row — `target_subject` resolves the callable schema. */
    row?: Record<string, unknown>;
    /** Resolved sheet title — the cell passes the column's label. */
    title?: string;
  };
  'entity.record': {
    /** Target entity API name (from `column.ref.entity`). */
    entity: string;
    /** The cell's raw value — the target uid for uuid refs. Absent in
     *  `mode:"create"`. */
    value?: unknown;
    /** The column's ref contract — drives business-key resolution. */
    ref?: import('$lib/entity-list/types').MetaColumn['ref'];
    /** Owning service — required for builtin entities (census map is
     *  last-wins ambiguous; route context threads through or the sheet
     *  fetches the wrong schema). */
    service?: string;
    /** Open straight into edit mode (skips the view→pencil step) — the
     *  ELT Modifica fallback for entities without a `kind:"detail"`
     *  route. Gated on `update.single` by the sheet itself. */
    edit?: boolean;
    /** `create` → the meta-driven sheet surface (`meta.create.surface ===
     *  "sheet"`): no record fetch, empty draft, POST commit, then morphs
     *  into update. Default `update`. */
    mode?: 'create' | 'update';
  };
  /**
   * Dict-row extras — the update-editable columns beyond the inline
   * code+label anatomy, edited in the sheet on saved and pending rows.
   * Values/errors arrive as LIVE getters (the page replaces the row map
   * on every commit — a snapshot goes stale while the sheet is open).
   */
  'entity.dictExtras': {
    values: () => Record<string, unknown>;
    errors: () => Record<string, string[]>;
    onchange: (key: string, value: unknown) => void;
    columns: MetaColumn[];
    columns_map: ReadonlyMap<string, MetaColumn>;
    translation_key: string;
    pending_owner: string;
    title?: string;
    readonly?: boolean;
  };
  /**
   * Bulk editor — the apply-to-all patch sheet for `update.bulk`.
   * `rows` is a frozen SNAPSHOT taken at open time (the "source of
   * truth" the distribution forecast reads — intentionally NOT synced:
   * the editor shows what you selected, refresh lands via onApplied).
   */
  'entity.bulkEditor': {
    entity: string;
    /** Owning service — required for builtin entities (census map is
     *  last-wins ambiguous; route context threads through or the patch
     *  lands on the wrong schema). */
    service?: string;
    /** Served meta — actions gate the submit, columns derive the
     *  editable/immutable/audited partition. */
    meta: import('$lib/entity-list/types').EntityMeta;
    /** The selected rows with their full column projection + `version`. */
    rows: Record<string, unknown>[];
    onApplied?: () => void;
  };
  /**
   * Bulk-editor drill-down — the stacked second pane listing the rows
   * that share one field value (or the immutable/mixed field's rows).
   */
  'entity.bulkEditRows': {
    entity: string;
    uid?: string;
    title: string;
    rows: Record<string, unknown>[];
    /** Display columns for the row summary line (a few, not all). */
    columns: import('$lib/entity-list/types').MetaColumn[];
  };
  'service.record': {
    /** `service_registry` business key — the service code. */
    code: string;
    /**
     * The source wire row that opened the drill (lazy-ref context) — the
     * panel surfaces the arming triple it carries (`trigger`,
     * `schedule_spec`, `run_as`) when present.
     */
    context_row?: Record<string, unknown>;
  };
  'entity.sequencePattern': {
    /** Pattern snapshot — the panel's initial mirror value. */
    get_value: () => string;
    /**
     * Live value feed — subscribes a callback to the input's real `input`
     * events (survives sheet-stack remounts). Returns the unsubscribe.
     */
    on_change?: (cb: (value: string) => void) => () => void;
    /** Splice `insert` at the input's saved caret/selection. */
    insert: (token: string) => void;
    /** Replace the WHOLE pattern — the used-token `-` CTA writes the
     *  token-stripped source through the same live channel. */
    on_write?: (next: string) => void;
    /** Form record — `step`/`start`/`tz` example context when carried. */
    context?: Record<string, unknown>;
  };
  'config.currencySelect': {
    currentCurrency: string;
    onCurrencyChange: (code: string) => void;
  };
  'config.protocolSelect': {
    currentProtocol: string;
    allowedProtocols: string[];
    onProtocolChange: (protocol: string) => void;
  };
  'config.phonePrefixSelect': {
    currentCountry: string;
    allowedCountries?: string[];
    onCountryChange: (country: string) => void;
  };
  'config.regexFlags': {
    current_flags: string;
    config_type: 'string' | 'text' | 'secret' | 'url' | 'email' | 'phone';
    on_flags_change: (flags: string) => void;
  };
  'config.regexAiChat': {
    on_apply_regex: (pattern: string, flags: string) => void;
    config_type: 'string' | 'text' | 'secret' | 'url' | 'email' | 'phone';
    current_regex?: string;
    current_flags?: string;
  };
  'config.jsonAiChat': {
    on_apply_json: (json: string) => void;
    /** Live getter — the builder mutates after each apply, so a snapshot
     *  string would go stale inside the assistant's system prompt. */
    current_json?: string | (() => string);
    /** Row's config_key — needed to auto-generate error_label_key values.
     *  String or live getter (a snapshot goes stale if the user edits the
     *  key field while the sheet is open). */
    config_key?: string | (() => string);
    config_type: import('$lib/api-types').ConfigEntryType;
  };
  'json.aiChat': {
    /** The document's JSON Schema — prompts, explorer topics, validation. */
    schema: Record<string, unknown>;
    /** Human-readable document name used in prompts — e.g. 'filter'. */
    object_label?: string;
    /** Current document text — string or live getter. */
    current_json?: string | (() => string);
    on_apply_json: (json: string) => void;
  };
  'config.badgeValueEdit': {
    /** 'add' = create a new badge value; 'edit' = mutate `value_key` live. */
    mode: 'add' | 'edit';
    /** Existing map key when mode='edit', null for add mode. */
    value_key: string | null;
    /** Row's config_key — scopes the label_key suggestion prefix. */
    config_key: string;
    /** The type-config builder instance — mutations are live (same object
     *  the page reads), so edits appear without a save callback. */
    builder: ReturnType<typeof import('$lib/config/type-config-builder.svelte').useTypeConfigBuilder>;
  };
  'shell.docs': Record<string, never>;
  /**
   * Per-key translation create editor — opened from a `*_key` cell's
   * languages CTA. Writes queue into pending-translations and flush with
   * the owning page's save (create-only; existing rows stay read-only).
   */
  'i18n.translationEditor': {
    /** The i18n key being translated (e.g. `custom.entities.customer_type.rows.vip`). */
    i18n_key: string;
  };
};

type AnyPanelProps = SheetPanelPropsMap[SheetPanelId];

/**
 * Bits-ui `Dialog` can emit `onOpenChange(false)` immediately after a programmatic `open=true`,
 * which would call `closeSheet()` before the panel paints. Ignore close callbacks briefly after
 * `openSheet()` until after the next frames.
 */
let suppressDialogCloseFromHost = false;

export function shouldSuppressSheetDialogClose(): boolean {
  return suppressDialogCloseFromHost;
}

/** A sheet pane slot — the right pane is `panelId/props`, the left
 *  (secondary) is only populated through `stack` opens. */
export type SheetSlot = {
  /** Host registry key OR remote `<module>.<name>` decl key. */
  panelId: string;
  props: Record<string, unknown> | null;
  /** Chrome captured at stack time — restored when the pane slides
   *  back to the right slot. */
  side: SheetSide;
  contentClass: string;
  modal: boolean;
};

type SheetState = {
  open: boolean;
  /** Host registry key OR remote `<module>.<name>` decl key. */
  panelId: string | null;
  props: Record<string, unknown> | null;
  /** Left pane of the two-sheet stack — present only after a `stack`
   *  open while another sheet was showing. */
  secondary: SheetSlot | null;
  side: SheetSide;
  contentClass: string;
  keepMountedState: boolean;
  modal: boolean;
  expanded: boolean;
  /** Remount nonce — bumped on EVERY `openSheet`/`replaceSheet` call so
   *  `SheetHost`'s `{#key}` remounts the panel even when a second open
   *  targets the SAME panelId (props swap on the live component would
   *  otherwise leave mount-captured state — record, editing, heroes —
   *  stale: the panel's "remount per open" invariant). */
  mountNonce: number;
};

export const sheetState = $state<SheetState>({
  open: false,
  panelId: null,
  props: null,
  secondary: null,
  side: 'right',
  contentClass: 'p-0',
  keepMountedState: false,
  modal: true,
  expanded: false,
  mountNonce: 0
});

/**
 * Is `panelId` openable right now? Host registry first, then a remote
 * declaration from the module discovery payload. Anything else gets the
 * standard rejection notification — callers never branch on the result.
 */
export function isSheetPanelKnown(panelId: string): boolean {
  return (
    (SHEET_PANEL_IDS as readonly string[]).includes(panelId) ||
    resolveRemoteSheetDecl(panelId) !== null
  );
}

export function openSheet<T extends SheetPanelId>(
  panelId: T,
  props: SheetPanelPropsMap[T],
  options?: SheetOpenOptions
): void;
export function openSheet(
  panelId: string,
  props?: Record<string, unknown>,
  options?: SheetOpenOptions
): void;
export function openSheet(
  panelId: string,
  props?: Record<string, unknown>,
  options?: SheetOpenOptions
) {
  const isHostPanel = (SHEET_PANEL_IDS as readonly string[]).includes(panelId);
  const remoteDecl = isHostPanel ? null : resolveRemoteSheetDecl(panelId);
  if (!isHostPanel && !remoteDecl) {
    pushNotification({
      impact: 'MEDIUM',
      message: `Unknown sheet panel: ${panelId}`,
      scope: 'Sheets',
      toast: true
    });
    return;
  }
  // Two-sheet stack: the open panel slides left; the new one takes the
  // right slot. A non-stacked open always clears the left pane. When a
  // stack is already open, the ORIGINAL left pane is kept — re-stacking
  // must not overwrite it (e.g. re-clicking the version badge inside the
  // record pane would otherwise swap the record for a second copy of
  // version history and lose the record slot).
  const currentPanelId = sheetState.panelId;
  const stacking = Boolean(options?.stack && sheetState.open && currentPanelId);
  sheetState.secondary = stacking
    ? (sheetState.secondary ?? {
        panelId: currentPanelId as string,
        props: sheetState.props,
        side: sheetState.side,
        contentClass: sheetState.contentClass,
        modal: sheetState.modal
      })
    : null;
  // Declared chrome defaults — the caller's options always win.
  const defaults = remoteDecl?.default_options;
  sheetState.panelId = panelId;
  sheetState.props = (props ?? {}) as Record<string, unknown>;
  sheetState.side = options?.side ?? defaults?.side ?? 'right';
  sheetState.contentClass =
    options?.contentClass ?? defaults?.content_class ?? sheetState.contentClass;
  sheetState.keepMountedState = Boolean(options?.keepMountedState);
  sheetState.modal = options?.modal ?? defaults?.modal ?? true;
  sheetState.expanded = false;
  sheetState.mountNonce++;
  suppressDialogCloseFromHost = true;
  sheetState.open = true;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      suppressDialogCloseFromHost = false;
    });
  });
}

export function replaceSheet<T extends SheetPanelId>(
  panelId: T,
  props: SheetPanelPropsMap[T],
  options?: SheetOpenOptions
): void;
export function replaceSheet(
  panelId: string,
  props?: Record<string, unknown>,
  options?: SheetOpenOptions
): void;
export function replaceSheet(
  panelId: string,
  props?: Record<string, unknown>,
  options?: SheetOpenOptions
) {
  // For now `replace` is identical to `open` (keeps sheet open while switching content).
  openSheet(panelId as SheetPanelId, props as AnyPanelProps, options);
}

/**
 * Dirty-close guard — ONE active registration: the panel hosting a form
 * surface (entity.record in edit mode) sets it on mount and clears it on
 * destroy. `SheetHost`'s close funnel consults it before `closeSheet`:
 * returns `false` → the close vetoes (the surface's confirm dialog is
 * already open). Programmatic `closeSheet()` calls bypass it — a code
 * path reaching it has already settled the discard decision.
 */
let sheetCloseGuard: (() => boolean | Promise<boolean>) | null = null;
export function setSheetCloseGuard(fn: (() => boolean | Promise<boolean>) | null): void {
  sheetCloseGuard = fn;
}
export function getSheetCloseGuard(): (() => boolean | Promise<boolean>) | null {
  return sheetCloseGuard;
}

export function closeSheet() {
  // Stacked close pops the right pane — the left pane slides back to the
  // right slot and the sheet stays open.
  if (sheetState.secondary) {
    sheetState.panelId = sheetState.secondary.panelId;
    sheetState.props = sheetState.secondary.props;
    sheetState.side = sheetState.secondary.side;
    sheetState.contentClass = sheetState.secondary.contentClass;
    sheetState.modal = sheetState.secondary.modal;
    sheetState.secondary = null;
    return;
  }
  sheetState.open = false;
  sheetState.expanded = false;
  if (sheetState.keepMountedState) return;
  // Clear on a microtask so callers can react to the closing panel id.
  queueMicrotask(() => {
    if (sheetState.open) return;
    sheetState.panelId = null;
    sheetState.props = null;
  });
}

/**
 * Expanded mode — a panel that opts in (e.g. the docs viewer) may widen to
 * half the viewport. Expanded implies modal (the underlying page is covered
 * anyway); collapsing restores the standard 384px non-modal behavior.
 */
export function setSheetExpanded(expanded: boolean) {
  sheetState.expanded = expanded;
  sheetState.modal = expanded ? true : sheetState.modal;
}

