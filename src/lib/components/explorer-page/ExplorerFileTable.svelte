<script lang="ts">
	/**
	 * ExplorerFileTable — the meta-driven EntityListTable as the explorer's
	 * folder view (P2.3 binding: "la ELT e' la vista"; user verbatim
	 * 2026-12-23: "aggiungi la cazzo di ELT — e' tutta meta driven").
	 *
	 * THE ADAPTER DOCTRINE: the EntityListTable is a CONTROLLED component —
	 * it never fetches; the parent feeds rows/total/page state and receives
	 * every mutation as a callback. The documented slice-1 blocker ("personal
	 * users never hold admin entity perms for generic entity endpoints") only
	 * ever applied to the ENTITY PIPELINE path (EntityTablePage + useEntityList
	 * hitting /api/v1/entities/<entity>) — it is dissolved here by
	 * construction: the drive rows flow from the files_* RPC contract into
	 * the controlled props, and the meta (columns) is SYNTHESIZED client-side
	 * exactly as the served meta would shape it. No entity endpoint is ever
	 * touched, no admin permission is ever needed.
	 *
	 * At personal scale (hundreds/thousands of rows per folder — the ratified
	 * scale doctrine) the list engine runs client-side: search, sort and
	 * pagination are pure derivations over the current folder payload, the
	 * same algebra the backend already applies when slicing pages.
	 */
	import { EntityListTable } from '$lib/components/entity-list-table';
	import { TableCell } from '$lib/components/entity-list-table/table';
	import { toDisplayString } from '@primebrick/ui';
	import { t } from '$lib/i18n';
	import type { CellArgs } from '$lib/components/entity-list-table/types';
	import type { MetaColumn, SortDir, RowCustomAction, BulkCustomAction, EntityCustomAction, EntityAction } from '$lib/entity-list/types';

	export type ExplorerFileRow = Record<string, unknown> & {
		row_key: string;
		name: string;
		size_bytes: number | null;
		mime: string | null;
		updated_at: string | null;
	};

	let {
		meta,
		rows,
		rowsLoading = false,
		error = null,
		onRefresh,
		onUpload,
		onNewFolder,
		onDownloadRow,
		onShareRow,
		onSecurityRow,
	onPreviewRow,
		onRescanRows,
		readonly = false,
		context_key = '',
		empty_text,
	}: {
		/** the SERVER-AUTHORED entity meta — avalon's file entity as served by
		 *  GET /api/v1/entities/file/meta. The ONLY vocabulary source: columns,
		 *  actions, custom actions all derive from it; nothing is authored in
		 *  this component. */
		meta: Record<string, unknown> | null;
		rows: ExplorerFileRow[];
		rowsLoading?: boolean;
		error?: string | null;
		onRefresh: () => void;
		/** the operations — owned by the page (bytepath RPCs), declared in the
		 *  synthesized meta below and fired by the ELT machine itself (round-6
		 *  ratification: operations live INSIDE the meta-driven chrome, the
		 *  slice-1 action bar is dead) */
		onUpload: () => void;
		onNewFolder: () => void;
		onDownloadRow: (row: ExplorerFileRow) => void;
		onShareRow?: (row: ExplorerFileRow) => void;
		/** R7.2 D3 — the "Stato di sicurezza" gesture: always available, even on
		 *  non-clean rows, because it is the way to understand WHY */
		onSecurityRow?: (row: ExplorerFileRow) => void;
		onPreviewRow?: (row: ExplorerFileRow) => void;
		/** D2 ratificata 2027-01-01 — the user-driven rescan gesture. ONE prop
		 *  serves both surfaces: the row menu passes a one-element array, the
		 *  selection toolbar passes every selected row — the backend processes
		 *  them serially either way, outcomes explicit per file. */
		onRescanRows?: (rows: ExplorerFileRow[]) => void;
		/** the folder/mode identity — selection is context-scoped (Windows
		 *  doctrine): navigating elsewhere clears it, refreshing never does */
		context_key?: string;
		/** shared-mode read model: no creation gestures, no delete — the only
		 *  operation the foreign-content inbox carries is download (the per-row
		 *  rights design pass is documented open scope) */
		readonly?: boolean;
		/** the zero-state copy — the drive's server-served vocabulary
		 *  (avalon.files.empty / shared_empty per mode), forwarded to the
		 *  machine's noRecordsMessage: the canonical empty surface renders
		 *  the drive's words, never the generic entity default (R9-A1) */
		empty_text?: string;
	} = $props();

	// the synthesized meta — the exact shape the served entity meta would
	// carry, authored here because the drive is NOT an entity-pipeline entity:
	// it is an object-storage bytepath surface whose rows are RPC projections
	// ── the SERVER-META derivation — zero authored vocabulary ─────────────
	// everything the ELT renders flows from the served meta: columns,
	// standard actions (create.single = upload via crud_action claim,
	// delete.single/delete.bulk), row custom actions (download, share) and
	// bulk custom actions (new_folder). The consumer handlers below own the
	// gestures — that is consumption wiring, never meta authoring.
	type ServedColumn = MetaColumn & { default_visible?: boolean };
	const columns = $derived(((meta?.columns as ServedColumn[] | undefined) ?? []) as MetaColumn[]);
	const columnKeys = $derived(columns.map((c) => c.key));
	// the actions pass through WHOLE — endpoint, label_key, icon, color,
	// confirm_key are the machine's dispatch+chrome vocabulary: narrowing
	// them away forces the entity-convention fallback URL, which for the
	// drive (a bytepath surface, never an entity pipeline) simply 404s
	const entityActions = $derived(
		((meta?.actions as EntityAction[] | undefined) ?? []).filter(
			(a) => !readonly || (!a.op.startsWith('delete') && !a.op.startsWith('create') && !a.op.startsWith('update')),
		),
	);
	const rowCustomActions = $derived(
		(((meta?.table as { row_custom_actions?: unknown[] } | undefined)?.row_custom_actions ?? []) as RowCustomAction[]).filter(
			(a) => !readonly || a.action_name === 'download' || a.action_name === 'preview',
		),
	);
	// the selection-toolbar handlers — consumer-first doctrine exactly like the
	// row menu: the machine asks BEFORE endpoint-dispatching, the explorer owns
	// the bytepath RPC. selectedKeys are row_key values = object uuids.
	const bulkRescanHandler = $derived<Record<string, (action: BulkCustomAction) => void> | undefined>(
		onRescanRows
			? {
					rescan: () => {
						const chosen = rows.filter((r) => selectedKeys.includes(r.row_key));
						if (chosen.length) onRescanRows(chosen);
					},
				}
			: undefined,
	);
	// the create CTA chrome is read off the served create.single entry — the
	// files_upload_init entity_op declaration owns label/icon; nothing here
	// authors them (falling back to the machine default while meta loads)
	const createCta = $derived.by(() => {
		const entry = ((meta?.actions as { op: string; label_key?: string; icon?: string }[] | undefined) ?? []).find(
			(a) => a.op === 'create.single',
		);
		return entry?.label_key ? { label_key: entry.label_key, icon: entry.icon } : undefined;
	});
	const bulkCustomActions = $derived(
		(((meta?.table as { bulk_custom_actions?: unknown[] } | undefined)?.bulk_custom_actions ?? []) as BulkCustomAction[]).filter(
			() => !readonly,
		),
	);
	// entity-level first-toolbar channel (R10) — synthesized server-side from
	// the entity_op routes declaring placement "entity" (files_create_folder);
	// readonly surfaces never offer creation gestures
	const entityLevelCustomActions = $derived(
		(((meta?.table as { entity_custom_actions?: unknown[] } | undefined)?.entity_custom_actions ?? []) as EntityCustomAction[]).filter(
			() => !readonly,
		),
	);
	// consumer gesture handlers — the machine fires these for the custom
	// action names; page-owned bytepath orchestration, exactly like before
	const customActionHandlers: Record<string, (row: ExplorerFileRow) => void> = {
		download: (row) => onDownloadRow(row),
		share: (row) => onShareRow?.(row),
		security_state: (row) => onSecurityRow?.(row),
		preview: (row) => onPreviewRow?.(row),
		rescan: (row) => onRescanRows?.([row]),
	};
	const entityLevelCustomActionHandlers = {
		new_folder: () => onNewFolder(),
	};
	// ── controlled-table state — owned here, fed down as props ────────────
	let page = $state(1);
	let pageSize = $state(25);
	let search = $state('');
	let searchInKeys = $state<string[]>([]);
	let sortKey = $state<string | null>(null);
	let sortDir = $state<'asc' | 'desc'>('asc');
	let selectedKeys = $state<string[]>([]);
	// column visibility initializes from the SERVED default_visible facts —
	// the meta arrives async, so initialization fires once per column-set
	// identity; user toggles afterwards are owned by the user, never clobbered
	let visibleKeys = $state<string[]>([]);
	let visibleInitFor = '';
	$effect(() => {
		const fp = columnKeys.join('|');
		if (fp && fp !== visibleInitFor) {
			visibleInitFor = fp;
			visibleKeys = columns.filter((c) => (c as { default_visible?: boolean }).default_visible !== false).map((c) => c.key);
		}
	});
	// selection is context-scoped: navigating clears it, refreshing does not
	let selectionContext = '';
	$effect(() => {
		if (context_key !== selectionContext) {
			selectionContext = context_key;
			selectedKeys = [];
		}
	});

	const searched = $derived.by(() => {
		const needle = search.trim().toLocaleLowerCase();
		if (!needle) return rows;
		return rows.filter((r) => r.name.toLocaleLowerCase().includes(needle));
	});

	const sorted = $derived.by(() => {
		if (!sortKey) return searched;
		const key = sortKey;
		const dir = sortDir === 'asc' ? 1 : -1;
		return [...searched].sort((a, b) => {
			const av = a[key];
			const bv = b[key];
			if (av == null && bv == null) return 0;
			if (av == null) return 1;
			if (bv == null) return -1;
			if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
			return String(av).localeCompare(String(bv)) * dir;
		});
	});

	const total = $derived(BigInt(sorted.length));
	const pageRows = $derived(sorted.slice((page - 1) * pageSize, page * pageSize));

	// folder switches and searches invalidate the page position — the user
	// never lands on an empty page 3 of a 1-page folder
	$effect(() => {
		const maxPage = Math.max(1, Math.ceil(sorted.length / pageSize));
		if (page > maxPage) page = maxPage;
	});
	$effect(() => {
		void search;
		page = 1;
	});


	// R7.2 D3 — the shadow-row visual: a non-clean row reads DISABLED at row
	// level (the user verbatim: "il colore del testo delle celle della row da
	// il senso di disabled"). The machine owns no row-class injection point,
	// so the treatment rides an index-zipped post-render pass: the DOM order
	// of tbody rows IS the pageRows order by construction, the effect runs
	// after every render, the zip is exact. pointer-events stay ON — the
	// security sheet is precisely how you understand why the file is off
	let tableWrap = $state<HTMLElement | null>(null);
	$effect(() => {
		const rowsNow = pageRows;
		void rowsLoading;
		if (!tableWrap) return;
		const trs = tableWrap.querySelectorAll<HTMLElement>('tbody tr');
		trs.forEach((tr, i) => {
			const row = rowsNow[i] as Record<string, unknown> | undefined;
			const state = row ? String((row as { scan_state?: unknown }).scan_state ?? 'clean') : 'clean';
			tr.classList.toggle('opacity-50', state !== 'clean');
			tr.dataset.scanState = state;
		});
	});

	function formatSize(bytes: number | null): string {
		if (bytes == null) return '';
		// display-only conversion: file sizes fit Number safe range by many
		// orders of magnitude — the formatting boundary is the honest point
		const n = Number(bytes);
		if (n < 1024) return `${n} B`;
		if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
		return `${(n / (1024 * 1024)).toFixed(1)} MB`;
	}

	function onSortChange(key: string | null, dir: SortDir) {
		sortKey = key;
		sortDir = dir;
	}
</script>

<div class="flex h-full min-h-0 flex-1 flex-col" bind:this={tableWrap}>
<EntityListTable
	uid="row_key"
	entity="file"
	translationKey="file"
	entities_ns="avalon"
	{columns}
	rows={pageRows}
	{total}
	metaLoading={false}
	{rowsLoading}
	{error}
	{page}
	{pageSize}
	onPageChange={(p) => (page = p)}
	onPageSizeChange={(s) => {
		pageSize = s;
		page = 1;
	}}
	{search}
	onSearchInput={(v) => (search = v)}
	{searchInKeys}
	onSearchInKeysChange={(k) => (searchInKeys = k ?? [])}
	noRecordsMessage={empty_text}
	{sortKey}
	{sortDir}
	{onSortChange}
	{visibleKeys}
	onVisibleKeysChange={(k) => (visibleKeys = k)}
	onResetColumnVisibility={() =>
		(visibleKeys = columns.filter((c) => (c as { default_visible?: boolean }).default_visible !== false).map((c) => c.key))}
	{selectedKeys}
	onSelectedKeysChange={(k) => (selectedKeys = k)}
	{onRefresh}
	rowActionsEnabled={true}
	{entityActions}
	entityCustomActions={rowCustomActions}
	{customActionHandlers}
	entityBulkCustomActions={bulkCustomActions}
	bulkCustomActionHandlers={bulkRescanHandler}
	{entityLevelCustomActions}
	{entityLevelCustomActionHandlers}
	onCreateAction={readonly ? undefined : onUpload}
	create_cta={createCta}
	service="avalon"
>
	{#snippet cell({ row, column, datetimeIanaModeByKey, sparklineData }: CellArgs<ExplorerFileRow>)}
		{@const scanState = toDisplayString((row as Record<string, unknown>).scan_state ?? 'clean')}
		{@const shadow = scanState !== 'clean'}
		{#if column.key === 'name'}
			{@const scanClass = toDisplayString((row as Record<string, unknown>).scan_class ?? '')}
			{@const claimedRaw = toDisplayString((row as Record<string, unknown>).scan_claimed_format ?? '')}
			{@const detectedRaw = toDisplayString((row as Record<string, unknown>).scan_detected_format ?? '')}
			{@const claimedKey = claimedRaw ? `avalon.files.format.${claimedRaw.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}` : ''}
			{@const detectedKey = detectedRaw ? `avalon.files.format.${detectedRaw.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}` : ''}
			{@const claimed = claimedKey && $t(claimedKey) !== claimedKey ? $t(claimedKey) : claimedRaw}
			{@const detected = detectedKey && $t(detectedKey) !== detectedKey ? $t(detectedKey) : detectedRaw}
			<div class="flex min-w-0 flex-col">
				<span class={shadow ? 'truncate text-muted-foreground/50' : 'truncate'}>
					<TableCell {row} {column} datetimeIanaModeByKey={datetimeIanaModeByKey ?? {}} {sparklineData} />
				</span>
				{#if scanState === 'invalid' && scanClass}
					<!-- D3 verbatim: the row CARRIES the specific reason — humanized from
					     the structured facts, in the user's language, never wire jargon.
					     The security sheet remains the deep-dive; this line is why the
					     file is off, readable without opening anything. -->
					<span class="truncate text-[11px] text-red-500/90" data-testid="row-invalid-reason">
						{$t(`avalon.files.invalid_reason.${scanClass}`, { claimed, detected })}
					</span>
				{/if}
			</div>
		{:else if column.key === 'size_bytes'}
			<span class={shadow ? 'text-muted-foreground/50' : 'text-muted-foreground'}>{formatSize(row.size_bytes)}</span>
		{:else if column.key === 'mime'}
			<!-- mime humanization (R7.2, mime-loss repair): the server-seeded
			     avalon.files.mime.* vocabulary wins; an unknown type renders
			     its raw mime — honest fallback, never octet-stream noise
			     when the sniff pipeline resolved something better -->
			{@const mimeRaw = toDisplayString((row as Record<string, unknown>).mime ?? '')}
			{@const mimeKey = mimeRaw ? `avalon.files.mime.${mimeRaw.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}` : ''}
			<span class={shadow ? 'text-muted-foreground/50' : ''}>{mimeKey && $t(mimeKey) !== mimeKey ? $t(mimeKey) : mimeRaw}</span>
		{:else if shadow}
			<!-- shadow rows (R7.2 D3): a non-clean file is censused but not
			     servable — the whole row reads disabled, the sheet explains why -->
			<span class="text-muted-foreground/50">
				<TableCell {row} {column} datetimeIanaModeByKey={datetimeIanaModeByKey ?? {}} {sparklineData} />
			</span>
		{:else}
			<TableCell {row} {column} datetimeIanaModeByKey={datetimeIanaModeByKey ?? {}} {sparklineData} />
		{/if}
	{/snippet}
</EntityListTable>
</div>
