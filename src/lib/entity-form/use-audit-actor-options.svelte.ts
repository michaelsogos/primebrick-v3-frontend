/**
 * useAuditActorOptions — the ONE options delegate for
 * `options_source:"audit.actors"` filter columns (`created_by` /
 * `updated_by` / `deleted_by`), SERVER-PAGED by construction.
 *
 * Wire contract:
 *   GET {entityApiBase}/audit-actors?page=n&page_size=100&search=q
 *     → { items: [{ value, label }], page, page_size, total }
 *
 * The endpoint serves the DISTINCT writers of the entity's own audit
 * columns — uuid actors label-resolved server-side through
 * `public.user_profiles`, fictitious actors (`system`, `migration-*`,
 * nats subjects) raw. That is the whole point of the source: the vocab
 * is "actors that wrote THIS table", which a `user_profile` entity-ref
 * combo could never offer (fictitious writers have no profile row).
 *
 * PAGED, never GET-ALL (user-ratified doctrine 2026-12-01): in a real
 * company the census grows unboundedly — turnover leaves dead-uuid
 * writers in the table's history forever, and they correctly keep
 * their traces. The combo therefore pages every 100 records, searches
 * SERVER-side (a client filter over a partial page is a lie — the user
 * would conclude a match doesn't exist while it sits on an unloaded
 * page), and appends pages on scroll-endless. This mirrors the
 * canonical `useEntityRefOptions` contract one-for-one.
 *
 * Ordering is server-governed (the census contract): resolved display
 * names A-Z first, then unresolved non-uuid writers, then dead uuids —
 * the people you are looking for are on page 1, the ghosts last.
 *
 * `ensureSelectedLabels(values)` — a selection restored from URL state
 * may sit beyond the loaded pages; the census `search` matches raw
 * values too, so one targeted lookup per missing value resolves the
 * label without ever breaking the paging contract.
 *
 * Failures degrade silently to what is already loaded — the criterion's
 * stored values stay truthful (raw actor strings are the wire contract).
 */
import { apiFetchWithTimeout, entityApiBase } from '$lib/api';
import { extJsonParse } from '$lib/api-ext';
import { defaultSearchGate } from '$lib/entity-list/search-gate';
import type { DeepReadonly } from '@primebrick/ui';
import { SvelteURLSearchParams } from 'svelte/reactivity';

export type AuditActorOption = {
	value: string;
	label: string;
};

const PAGE_SIZE = 100;
const SEARCH_DEBOUNCE_MS = 350;

export interface AuditActorOptionsApi {
	readonly state: DeepReadonly<{
		options: AuditActorOption[];
		loading: boolean;
		loadingMore: boolean;
		total: number;
	}>;
	onSearchInput: (search: string) => void;
	onLoadMore: () => void;
	ensureSelectedLabels: (values: string[]) => void;
}

/** Row enrichment rides the census wire group (never re-derived client-side):
 *  1 = resolved person → user/sky; 2 = fictitious system writer → bot/amber;
 *  3 = orphan uuid → ghost/zinc. The glyph+color say "not a real user"
 *  before a single label is read. */
function actorChrome(group: number): { _icon: string; _icon_color: string } {
	if (group === 2) return { _icon: 'bot', _icon_color: 'amber-500' };
	if (group === 3) return { _icon: 'ghost', _icon_color: 'zinc-400' };
	return { _icon: 'user', _icon_color: 'sky-500' };
}

export function useAuditActorOptions(
	entity: () => string | undefined,
	service: () => string | undefined = () => undefined,
): AuditActorOptionsApi {
	const _state = $state({
		options: [] as AuditActorOption[],
		loading: false,
		loadingMore: false,
		total: 0,
	});

	// Paging state — `search` mirrors the last committed server query so
	// onLoadMore continues the same result set.
	let page = $state(1);
	let search = $state('');
	let debounceTimer: ReturnType<typeof setTimeout> | undefined;
	let seq = 0;

	const base = $derived(entity() ? entityApiBase(entity()!, service()) : undefined);

	async function fetchPage(nextPage: number, q: string, append: boolean) {
		if (!base) return;
		const mySeq = ++seq;
		if (append) _state.loadingMore = true;
		else _state.loading = true;
		try {
			const qs = new SvelteURLSearchParams();
			qs.set('page', String(nextPage));
			qs.set('page_size', String(PAGE_SIZE));
			if (q) qs.set('search', q);
			const res = await apiFetchWithTimeout(`${base}/audit-actors?${qs.toString()}`, undefined, 15_000);
			if (!res.ok || mySeq !== seq) return;
			const data = extJsonParse<{
				items?: { value: string; label?: string; group?: number }[];
				total?: number | string;
			}>(await res.text());
			const mapped = (data.items ?? []).map((i) => ({ value: i.value, label: i.label ?? i.value, ...actorChrome(Number(i.group ?? 1)) }));
			_state.options = append ? [..._state.options, ...mapped] : mapped;
			_state.total = Number(data.total ?? 0);
			page = nextPage;
		} catch {
			// silent degradation — the combobox keeps what it has
		} finally {
			if (mySeq === seq) {
				_state.loading = false;
				_state.loadingMore = false;
			}
		}
	}

	// Boot: entity appears → first page.
	let loadedFor: string | undefined;
	$effect(() => {
		const e = entity();
		const svc = service();
		const loadKey = `${svc ?? ''}:${e ?? ''}`;
		if (!e || !base || loadKey === loadedFor) return;
		loadedFor = loadKey;
		void fetchPage(1, '', false);
	});

	function onSearchInput(q: string) {
		if (!base) return;
		const committed = defaultSearchGate(q) ? q : '';
		// Dedupe on the committed query alone — never on the page counter:
		// after the user has scrolled (page > 1) a repeated same-query input
		// must stay a no-op, or it would refetch page 1 in replace mode and
		// reset the entire list (and the scroll position with it).
		if (committed === search) return;
		clearTimeout(debounceTimer);
		debounceTimer = setTimeout(() => {
			search = committed;
			void fetchPage(1, committed, false);
		}, SEARCH_DEBOUNCE_MS);
	}

	function onLoadMore() {
		if (!base || _state.loadingMore || _state.loading) return;
		if (_state.options.length >= _state.total) return;
		void fetchPage(page + 1, search, true);
	}

	/** Resolve labels for selected actors not present in the loaded pages —
	 *  the census `search` matches raw values too, so one targeted lookup
	 *  per missing value brings the chip's label home without breaking the
	 *  paging contract. */
	function ensureSelectedLabels(values: string[]) {
		if (values.length === 0 || !base) return;
		const missing = values.filter((v) => !_state.options.some((o) => o.value === v));
		for (const v of missing) {
			const qs = new SvelteURLSearchParams();
			qs.set('page', '1');
			qs.set('page_size', '10');
			qs.set('search', v);
			const mySeq = seq;
			void apiFetchWithTimeout(`${base}/audit-actors?${qs.toString()}`, undefined, 15_000)
				.then(async (res) => {
					if (!res.ok || mySeq !== seq) return;
					const data = extJsonParse<{ items?: { value: string; label?: string; group?: number }[] }>(await res.text());
					const found = (data.items ?? [])
						.filter((i) => i.value === v)
						.map((i) => ({ value: i.value, label: i.label ?? i.value, ...actorChrome(Number(i.group ?? 1)) }));
					if (found.length === 0) return;
					_state.options = [
						...found.filter((f) => !_state.options.some((o) => o.value === f.value)),
						..._state.options,
					];
				})
				.catch(() => {});
		}
	}

	return {
		get state() {
			return _state as DeepReadonly<typeof _state>;
		},
		onSearchInput,
		onLoadMore,
		ensureSelectedLabels,
	};
}
