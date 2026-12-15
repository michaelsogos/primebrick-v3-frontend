import type { MetaColumn } from '$lib/entity-list/types';
import type { CellArgs } from '../types';
import type { Snippet } from 'svelte';
import type { UiLang } from '$lib/i18n/languages';
import { isBlankish as isBlankishUtil } from '../utils';
import { getAuditableDisplayValue, isAuditableColumn, isAuditableFieldEmpty } from './auditable-fields';

export const isBlankish = (value: unknown): boolean => isBlankishUtil(value);

export function getAuditFieldValue<TRow extends Record<string, unknown>>(
  row: TRow,
  col: MetaColumn,
  uiLang: UiLang,
  formatListCellValueFn: (col: MetaColumn, raw: unknown, lang: UiLang, row?: Record<string, unknown>) => string,
  auditingColumns?: MetaColumn[]
): string {
  // Note: datetime/date formatting is handled in TableCell.svelte template
  // before calling this function (sequential logic: snippet, boolean, badge, datetime)
  // This function is only called in the {:else} case for non-formatted fields.
  // Auditable `*_by` columns keep their resolved `_name` sibling; every other
  // column goes through the injected cell formatter (locale numbers/dates),
  // with the row so `uom.field` siblings resolve.
  if (isAuditableColumn(col.key, auditingColumns) && col.key.endsWith('_by')) {
    return getAuditableDisplayValue(row, col, auditingColumns);
  }
  const raw = row[col.key];
  if (isBlankish(raw)) return '-';
  return formatListCellValueFn(col, raw, uiLang, row);
}

export function isCardFieldEmpty<TRow extends Record<string, unknown>>(
  row: TRow,
  col: MetaColumn,
  uiLang: UiLang,
  datetimeIanaModeByKey: Record<string, 'browser' | 'record'>,
  cell: Snippet<[CellArgs<TRow>]> | undefined,
  formatDatetimeCellDisplayFn: (col: MetaColumn, row: Record<string, unknown>, lang: UiLang, mode: 'browser' | 'record') => { text: string; iana: string | null },
  formatListCellValueFn: (col: MetaColumn, raw: unknown, lang: UiLang) => string,
  isDatetimeIanaRecordModeFn: (col: MetaColumn, datetimeIanaModeByKey: Record<string, 'browser' | 'record'>) => boolean,
  auditingColumns?: MetaColumn[]
): boolean {
  // Use the centralized utility for auditable fields
  if (isAuditableColumn(col.key, auditingColumns)) {
    return isAuditableFieldEmpty(row, col, auditingColumns);
  }

  // `type:"sparkline"` is a VIRTUAL column — no row field exists, so the
  // raw-value checks below would always report it empty. SparklineBars
  // renders its own `—` placeholder when no buckets were loaded.
  if (col.type === 'sparkline') return false;

  // Existing logic for non-auditable fields
  const r = row as Record<string, unknown>;
  const raw = r[col.key];

  // A masked secured field is NOT empty: the prop is absent from the wire
  // by protection (the actor lacks `fieldsecurity.*.read`), not because the
  // field has no value. TableCell owns the shield-lock rendering — reporting
  // empty here would draw the "empty field" affordance over a protected
  // value, which is exactly the ambiguity the FLE contract forbids.
  if (col.secured === true && !(col.key in r)) return false;

  if (col.type === 'datetime' && col.datetime_iana_toggle) {
    const mode = datetimeIanaModeByKey[col.key] ?? 'browser';
    const parts = formatDatetimeCellDisplayFn(col, r, uiLang, mode);
    const textEmpty = parts.text.trim().length === 0;
    // In record mode we may show an IANA badge even if the datetime text is empty; treat as non-empty.
    if (isDatetimeIanaRecordModeFn(col, datetimeIanaModeByKey) && parts.iana && parts.iana.trim().length > 0) return false;
    return textEmpty;
  }

  if (cell) {
    return isBlankish(raw);
  }

  if (isBlankish(raw)) return true;

  const formatted = formatListCellValueFn(col, raw, uiLang).trim();
  return formatted.length === 0;
}
