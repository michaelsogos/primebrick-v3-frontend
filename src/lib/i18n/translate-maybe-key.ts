/**
 * translateMaybeKey — the ONE canonical boundary for display values that
 * MAY be i18n keys: dict rows store `label_key` as their display field and
 * the ref-option label resolution contract (customer_type.meta.ts) says the
 * renderer translates it — while non-key display values (company dimension
 * names, free-text labels) must render verbatim.
 *
 * The test is PRESENCE, never echo-equality: `t` echoes the key verbatim on
 * a miss (`$dict[key] ?? key` — index.ts), so comparing output to input
 * cannot distinguish a miss from a legitimate self-identical translation.
 * Presence is exact, cheap and truthful for both.
 *
 * Pure function — reactivity belongs to the caller (derive over the `dict`
 * store so language switches re-translate already-loaded labels).
 */
export function translateMaybeKey(d: Record<string, string>, value: string): string {
  if (Object.hasOwn(d, value)) return d[value] as string;
  return value;
}
