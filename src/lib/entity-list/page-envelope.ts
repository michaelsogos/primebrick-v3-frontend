/**
 * Paging-protocol deserializer completion — the ext-json wire codec decodes
 * EVERY integer as a native bigint (bigint-safe rows are its raison d'être),
 * but the paging PROTOCOL fields are smallint by domain: no page index, page
 * size, row-window count or page-size option can ever exceed 2^53. The
 * declared contracts (`ListResponse.page/page_size/total: number`, meta
 * `table.page_size_options: number[]`) already say `number` — these helpers
 * finish the deserializer's job at the exact boundary where the protocol
 * enters the client, so the runtime finally matches the declared types.
 *
 * Entity DATA is never touched: rows, version, bigserial values stay bigint
 * exactly as the codec intends. Conversion is applied only when the value
 * IS a bigint — numbers/undefined pass through untouched.
 *
 * Lossless by construction: `extJsonStringify(5n) === extJsonStringify(5)` —
 * the wire never distinguishes, so a smallint-as-number round-trips
 * identically (verified against @primebrick/core ext-json).
 */

/** Convert a bigint to number — anything else passes through unchanged. */
function bigintToNumber<T>(v: T): T {
  return (typeof v === 'bigint' ? Number(v) : v) as T;
}

/**
 * Normalize the paging envelope of a parsed `ListResponse` — `page`,
 * `page_size` and `total` become plain numbers. `rows` is never inspected:
 * entity payloads keep their bigint fidelity end-to-end.
 *
 * Call exactly where a ListResponse is parsed — the infrastructure parse
 * sites are the protocol boundary (useEntityList loadRows, ref-combo paging).
 */
export function normalizePagingEnvelope<T extends { page?: unknown; page_size?: unknown; total?: unknown }>(data: T): T {
  if (data.page !== undefined) data.page = bigintToNumber(data.page);
  if (data.page_size !== undefined) data.page_size = bigintToNumber(data.page_size);
  if (data.total !== undefined) data.total = bigintToNumber(data.total);
  return data;
}

/**
 * Normalize meta `table.page_size_options` — the served array arrives as
 * bigints; the paging controls compare and arithmetic against them with
 * number semantics (`Math.min`, `===`). Applied where the meta config is
 * consumed by the paging surface (EntityTablePage / EntityDictPage — the
 * two structural consumption points).
 */
export function normalizePageSizeOptions<T>(options: T): T {
  if (!Array.isArray(options)) return options;
  return options.map((o) => bigintToNumber(o)) as T;
}
