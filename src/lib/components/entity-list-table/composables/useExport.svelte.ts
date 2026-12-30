import { apiFetch, entityApiBase, serviceApiPrefix } from '$lib/api';
import { pushNotification } from '$lib/errors/app-errors';
import type { RFC7807Error } from '$lib/errors/rfc7807';
import type { MetaColumn, AdvancedFilter, EntityAction } from '$lib/entity-list/types';
import { findActionEndpoint } from '$lib/entity-list';
import { toDisplayString, type DeepReadonly } from '@primebrick/ui';
import { extJsonParse, extJsonStringify } from '$lib/api-ext';
import { createLogger } from '$lib/observability/logger';

const logger = createLogger('useExport.svelte');

/**
 * useExport — the ASYNC export journey (P9, ratifiche utente 2026-12-28):
 * the click submits the generation to the document pipeline and the answer
 * is an immediate ack, never file bytes. The document arrives through the
 * delivery chain (mail deep-link → authenticated explorer → Downloads) and
 * the user follows it in their personal generation-requests page. The
 * browser-download era and the preview animals (html-copy, browser-pdf,
 * email-html) are dead by ratification — per-file preview is reborn in the
 * explorer, drivex territory.
 */

interface ExportOptions {
  entity: () => string;
  /** Owning service for builtin entities — census map is last-wins
   *  ambiguous for them; route context (`decl.module`) threads through
   *  or the export hits the wrong schema. */
  service?: () => string | undefined;
  uid: () => string;
  /** `meta.actions` — the `export` op dispatches to its declared `endpoint`
   *  when present instead of the `/api/v1/entities/{entity}` convention. */
  actions?: () => EntityAction[] | undefined;
  columns: () => MetaColumn[];
  selectedKeys: () => string[];
  search?: () => string;
  searchInKeys?: () => string[] | null;
  sortKey?: () => string | null;
  sortDir?: () => string;
  filterValues?: () => Record<string, unknown>;
  advancedFilters?: () => AdvancedFilter[];
  deletionFilterMode?: () => string;
  onExportStart?: () => void;
  onExportComplete?: () => void;
  onExportError?: (error: Error) => void;
}

/** Structured-list-filter condition — the canonical `/list` wire shape the
 *  qs parser would produce from bracket notation (`list-filters.ts` dal-pg:
 *  "conditions arrive already structured"). The POST body carries it
 *  natively, no bracket serialization anywhere. */
interface StructuredFilter {
  field: string;
  op: string;
  value?: unknown;
  connector?: string;
}

function buildStructuredFilters(opts: {
  filterValues?: Record<string, unknown>;
  columns: MetaColumn[];
  advancedFilters?: AdvancedFilter[];
}): StructuredFilter[] {
  const out: StructuredFilter[] = [];
  const columns = opts.columns ?? [];
  const filterValues = opts.filterValues ?? {};
  const advancedFilters = Array.isArray(opts.advancedFilters) ? opts.advancedFilters : [];

  for (const [field, value] of Object.entries(filterValues)) {
    if (value === undefined || value === null || value === '') continue;
    const col = columns.find((c) => c.key === field);
    // Governed vocabularies (`options_source`) filter by equality —
    // substring matching would leak across subject boundaries.
    const op = col?.type === 'text' && !col?.options_source ? 'ILIKE' : '=';
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      out.push({ field, op: 'IN', value: value.map(toDisplayString), connector: 'AND' });
    } else {
      out.push({ field, op, value: toDisplayString(value), connector: 'AND' });
    }
  }

  for (const filter of advancedFilters) {
    // Null tests are valueless operators — they serialize as the verbatim
    // op with NO value; the server-side compilation layer owns the SQL
    // normalization.
    if (filter.operator === 'IS NULL' || filter.operator === 'IS NOT NULL') {
      if (!filter.field) continue;
      out.push({ field: filter.field, op: filter.operator });
      continue;
    }
    if (filter.field === undefined || filter.field === null || filter.field === '' ||
        filter.value === undefined || filter.value === null || filter.value === '') {
      continue;
    }
    let operator: string = filter.operator;
    let value: unknown = filter.value;
    if (operator === 'BETWEEN' && typeof value === 'object' && value !== null && 'start' in value && 'end' in value) {
      out.push({ field: filter.field, op: operator, value: { start: toDisplayString((value as { start: unknown }).start), end: toDisplayString((value as { end: unknown }).end) } });
      continue;
    }
    if (Array.isArray(value)) {
      operator = operator === '!=' ? 'NOT IN' : 'IN';
    } else if (operator === 'startsWith') {
      operator = 'ILIKE';
      value = `${toDisplayString(value)}%`;
    } else if (operator === 'endsWith') {
      operator = 'ILIKE';
      value = `%${toDisplayString(value)}`;
    } else if (operator === 'contains') {
      operator = 'ILIKE';
      value = `%${toDisplayString(value)}%`;
    }
    out.push({ field: filter.field, op: operator, value, connector: 'AND' });
  }

  return out;
}

export function useExport(options: ExportOptions) {
  const {
    entity: entityFn,
    service: serviceFn,
    uid: uidFn,
    actions: getActions,
    columns: columnsFn,
    selectedKeys: selectedKeysFn,
    search: searchFn,
    searchInKeys: searchInKeysFn,
    sortKey: sortKeyFn,
    sortDir: sortDirFn,
    filterValues: filterValuesFn,
    advancedFilters: advancedFiltersFn,
    deletionFilterMode: deletionFilterModeFn,
    onExportStart,
    onExportComplete,
    onExportError
  } = options;

  const _state = $state({
    exportOpen: false,
    exportScope: 'selected' as 'selected' | 'all',
    fileType: null as 'xlsx' | 'csv' | null,
    isExporting: false,
    /** The dynamic-disclaimer source (P9 ratifica): how this installation
     *  delivers generated documents, read from blaise at dialog open —
     *  the user must know BEFORE confirming. null while loading, 'unknown'
     *  when unreadable (the disclaimer area hides — never a lied copy). */
    deliveryMode: null as string | null | 'unknown'
  });

  /** Declared `export` endpoint (service-local path → `/svc` prefix) or
   *  the entity convention fallback. */
  function exportBase(entity: string): string {
    const ep = findActionEndpoint(getActions?.(), 'export');
    return ep ? serviceApiPrefix(entity, serviceFn?.()) + ep.path : `${entityApiBase(entity, serviceFn?.())}/export`;
  }

  function openExportDialog() {
    _state.fileType = null;
    _state.exportScope = selectedKeysFn().length > 0 ? 'selected' : 'all';
    _state.deliveryMode = null;
    _state.exportOpen = true;
    // Fire-and-forget mode read — milliseconds in practice; the confirm
    // buttons stay disabled while loading so the disclaimer is never
    // skipped by a fast clicker (ratifica: the user knows BEFORE confirming).
    void (async () => {
      try {
        const res = await apiFetch('/svc/blaise/api/v1/actions/document_delivery_info');
        if (!res.ok) {
          _state.deliveryMode = 'unknown';
          return;
        }
        const data = extJsonParse<{ mode?: string | null }>(await res.text());
        _state.deliveryMode = typeof data.mode === 'string' ? data.mode : 'unknown';
      } catch {
        _state.deliveryMode = 'unknown';
      }
    })();
  }

  function closeExportDialog() {
    _state.exportOpen = false;
    _state.fileType = null;
  }

  function setExportScope(scope: 'selected' | 'all') {
    _state.exportScope = scope;
  }

  function setFileType(type: 'xlsx' | 'csv' | null) {
    _state.fileType = type;
  }

  async function handleExport(fileTypeParam: 'xlsx' | 'csv') {
    try {
      _state.isExporting = true;
      onExportStart?.();

      const entity = entityFn();
      const uid = uidFn();
      const columns = columnsFn();
      const selectedKeys = selectedKeysFn();
      const search = searchFn?.();
      const searchInKeys = searchInKeysFn?.();
      const sortKey = sortKeyFn?.();
      const sortDir = sortDirFn?.();
      const filterValues = filterValuesFn?.();
      const advancedFilters = advancedFiltersFn?.();
      const deletionFilterMode = deletionFilterModeFn?.();

      // The POST body IS the list-contract query state, structured natively
      // — the pipeline replays it server-side AS the requester (same
      // visibility, never more), so the exported rows are exactly the rows
      // the user was looking at.
      const body: Record<string, unknown> = { file_type: fileTypeParam };
      if (search) body.search = search;
      if (searchInKeys) body.search_in = searchInKeys.join(',');
      if (sortKey) body.sort_key = sortKey;
      if (sortDir) body.sort_dir = sortDir;

      const filters = buildStructuredFilters({ filterValues, columns, advancedFilters });
      if (_state.exportScope === 'selected' && selectedKeys.length > 0) {
        filters.push({ field: uid, op: 'IN', value: selectedKeys, connector: 'AND' });
      }
      if (filters.length > 0) body.filters = filters;

      if (deletionFilterMode === 'deleted') {
        body.deleted_records = 'ONLY';
      } else if (deletionFilterMode === 'all') {
        body.deleted_records = 'INCLUDED';
      }
      // 'non_deleted' is default (EXCLUDED), so no key needed

      const response = await apiFetch(exportBase(entity), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify(body)
      });

      if (!response.ok) {
        const errorData = await response.text().then((t) => extJsonParse<unknown>(t));
        throw errorData;
      }

      // 202 ack — the generation is durable in the pipeline. The toast is
      // the platform push machinery (never a handmade toast): impact NONE
      // renders the green success toast, the document journey continues
      // in the requests page and the mail deep-link.
      _state.exportOpen = false;
      _state.fileType = null;
      pushNotification({
        impact: 'NONE',
        messageKey: 'app.common.export_started',
        toast: true
      });
      onExportComplete?.();
    } catch (error) {
      logger.error('Export failed:', error);
      const errorData = error as RFC7807Error;
      pushNotification(errorData);
      onExportError?.(error as Error);
    } finally {
      _state.isExporting = false;
    }
  }

  return {
    get state(): DeepReadonly<typeof _state> { return _state as DeepReadonly<typeof _state>; },
    openExportDialog,
    closeExportDialog,
    handleExport,
    setExportScope,
    setFileType
  };
}
