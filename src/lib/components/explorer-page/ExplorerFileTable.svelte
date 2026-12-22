<script lang="ts" generics="TRow extends Record<string, unknown>">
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
	import type { CellArgs } from '$lib/components/entity-list-table/types';
	import type { MetaColumn, SortDir, ViewName } from '$lib/entity-list/types';

	export type ExplorerFileRow = Record<string, unknown> & {
		row_key: string;
		name: string;
		size_bytes: number | null;
		mime: string | null;
		updated_at: string | null;
	};

	let {
		rows,
		rowsLoading = false,
		error = null,
		onRefresh,
		onUpload,
		onNewFolder,
		onDownloadRow,
		onShareRow,
		onDeleteRows,
		readonly = false,
		context_key = '',
	}: {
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
		onDeleteRows?: (rows: ExplorerFileRow[]) => void;
		/** the folder/mode identity — selection is context-scoped (Windows
		 *  doctrine): navigating elsewhere clears it, refreshing never does */
		context_key?: string;
		/** shared-mode read model: no creation gestures, no delete — the only
		 *  operation the foreign-content inbox carries is download (the per-row
		 *  rights design pass is documented open scope) */
		readonly?: boolean;
	} = $props();

	// the synthesized meta — the exact shape the served entity meta would
	// carry, authored here because the drive is NOT an entity-pipeline entity:
	// it is an object-storage bytepath surface whose rows are RPC projections
	const columns: MetaColumn[] = [
		{ key: 'name', label_key: 'avalon.files.column_name', type: 'text', order: 0, sticky: true, sortable: true, searchable: true, filterable: true },
		{ key: 'size_bytes', label_key: 'avalon.files.column_size', type: 'number', order: 1, sortable: true, searchable: false },
		{ key: 'mime', label_key: 'avalon.files.column_type', type: 'text', order: 2, sortable: true, searchable: false },
		{ key: 'updated_at', label_key: 'app.common.modified', type: 'datetime', order: 3, sortable: true, searchable: false },
	];
	const columnKeys = columns.map((c) => c.key);

	// ── the meta-driven operations machine (round-6) — every operation the
	// explorer owns is DECLARED here in the exact shape served meta would
	// carry; the ELT renders and gates the CTAs, the consumer handlers below
	// own the bytepath gestures. `create.single` enabled powers the upload
	// CTA — uploading IS the row-creation op of the listed entity (files);
	// creating a folder is a context operation on the current prefix, never
	// a row of the listing — hence a custom action, not the create CTA.
	const entityActions = [
		{ op: 'create.single', permissions: [], enabled: true },
	];
	const rowCustomActions = $derived([
		{ action_name: 'download', translation_key: 'avalon.files.download', icon: 'download' },
		...(onShareRow ? [{ action_name: 'share', translation_key: 'avalon.files.share.open', icon: 'share-2' }] : []),
		...(onDeleteRows ? [{ action_name: 'delete', translation_key: 'avalon.files.delete', icon: 'trash-2', color: 'destructive' as const }] : []),
	]);
	const bulkCustomActions = $derived(
		readonly
			? []
			: [
					{ action_name: 'new_folder', translation_key: 'avalon.files.new_folder', icon: 'folder-plus', requires_selection: false },
					...(onDeleteRows ? [{ action_name: 'delete_bulk', translation_key: 'avalon.files.delete', icon: 'trash-2', color: 'destructive' as const, requires_selection: true }] : []),
				],
	);
	const customActionHandlers: Record<string, (row: ExplorerFileRow) => void> = {
		download: (row) => onDownloadRow(row),
		share: (row) => onShareRow?.(row),
		delete: (row) => onDeleteRows?.([row]),
	};
	const bulkCustomActionHandlers = {
		new_folder: () => onNewFolder(),
		delete_bulk: () => {
			const selected = rows.filter((r) => selectedKeys.includes(r.row_key));
			if (selected.length > 0) onDeleteRows?.(selected);
		},
	};

	// ---- the client-side list engine — every piece of state the controlled
	// component expects, derived over the folder payload
	let page = $state(1);
	let pageSize = $state(25);
	let search = $state('');
	let searchInKeys = $state<string[] | null>(null);
	let sortKey = $state<string | null>(null);
	let sortDir = $state<SortDir>('asc');
	let visibleKeys = $state<string[]>([...columnKeys]);
	let selectedKeys = $state<string[]>([]);

	// selection is context-scoped — a context switch clears it exactly once
	// per switch (the guard compares, never loops)
	// initialized empty on purpose: the first run syncs the real context —
	// the selection starts empty anyway, so the sync-clear is a no-op
	let last_context = $state('');
	$effect(() => {
		if (context_key !== last_context) {
			last_context = context_key;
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

<EntityListTable
	uid="row_key"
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
	onSearchInKeysChange={(k) => (searchInKeys = k)}
	{sortKey}
	{sortDir}
	{onSortChange}
	{visibleKeys}
	onVisibleKeysChange={(k) => (visibleKeys = k)}
	onResetColumnVisibility={() => (visibleKeys = [...columnKeys])}
	{selectedKeys}
	onSelectedKeysChange={(k) => (selectedKeys = k)}
	{onRefresh}
	rowActionsEnabled={true}
	{entityActions}
	entityCustomActions={rowCustomActions}
	{customActionHandlers}
	entityBulkCustomActions={bulkCustomActions}
	{bulkCustomActionHandlers}
	onCreateAction={readonly ? undefined : onUpload}
	create_cta={{ label_key: 'avalon.files.upload', icon: 'upload' }}
>
	{#snippet cell({ row, column, datetimeIanaModeByKey, sparklineData }: CellArgs<ExplorerFileRow>)}
		{#if column.key === 'size_bytes'}
			<span class="text-muted-foreground">{formatSize(row.size_bytes)}</span>
		{:else}
			<TableCell {row} {column} datetimeIanaModeByKey={datetimeIanaModeByKey ?? {}} {sparklineData} />
		{/if}
	{/snippet}
</EntityListTable>
