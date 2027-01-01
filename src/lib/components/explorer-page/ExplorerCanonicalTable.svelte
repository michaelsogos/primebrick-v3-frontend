<script lang="ts">
	/**
	 * ExplorerCanonicalTable — the explorer's disk-mode listing as the canonical
	 * composition (feature-drive-file-explorer R8-ter, user verbatim 2026-12-27:
	 * "la entity component funziona esattamente come le LT nelle pagine, né più
	 * né meno, senza machinery, senza adapter, è tutto meta-driven derivato").
	 *
	 * THE SHAPE: the exact EntityTablePage composition — useEntityList once per
	 * mount, init onMount, every machine state/handler bound straight into
	 * EntityListTable props. What the fork did by hand (search/sort/pagination/
	 * persistence/deletion) is machine work here; what genuinely belongs to the
	 * drive (upload picker, new folder, download/share/security RPC orchestration,
	 * size/mime/shadow cell rendering) stays consumer-owned through the canonical
	 * injection points: onCreateAction, entityLevelCustomActionHandlers,
	 * customActionHandlers, the cell snippet.
	 *
	 * THE FOLDER SCOPE (R8-quater, machine-native): the current folder is a
	 * fixedFilters entry on the calculated folder_path column. The machine
	 * re-reads opts.fixedFilters at every refreshRows (useEntityList.svelte.ts:540),
	 * so the contract is: this component owns the array, rewrites its contents
	 * when the tree position changes, then scatters refreshRows — zero remount,
	 * zero new machinery. Selection is context-scoped (Windows doctrine):
	 * navigating elsewhere clears it.
	 */
	import { untrack, onMount } from 'svelte';
	import { EntityListTable } from '$lib/components/entity-list-table';
	import { TableCell } from '$lib/components/entity-list-table/table';
	import { toDisplayString } from '@primebrick/ui';
	import { t } from '$lib/i18n';
	import { entitiesNs } from '$lib/utils/entity-meta';
	import { normalizePageSizeOptions } from '$lib/entity-list/page-envelope';
	import { isSnakeCaseSingular } from '$lib/entity-list';
	import { useEntityList, type FixedFilter } from '$lib/composables/useEntityList.svelte';
	import type { CellArgs } from '$lib/components/entity-list-table/types';

	export type ExplorerCanonicalRow = Record<string, unknown> & {
		uuid: string;
		name: string;
		size_bytes: bigint | number | null;
		mime: string | null;
		updated_at: string | null;
	};

	let {
		service,
		prefix,
		onUpload,
		onNewFolder,
		onDownloadRow,
		onShareRow,
		onSecurityRow,
		onPreviewRow,
		onRescanRows,
		empty_text,
	}: {
		/** lane-aware service id (laneService already applied by the page) —
		 *  the basePath rides /svc/<service>/api/v1/entities/file exactly like
		 *  every cross-service canonical page. */
		service: string;
		/** the tree position — the folder scope. Reactive: the page writes it
		 *  on every navigation, this component re-filters through the machine. */
		prefix: string;
		onUpload: () => void;
		onNewFolder: () => void;
		onDownloadRow: (row: ExplorerCanonicalRow) => void;
		onShareRow?: (row: ExplorerCanonicalRow) => void;
		onSecurityRow?: (row: ExplorerCanonicalRow) => void;
		onPreviewRow?: (row: ExplorerCanonicalRow) => void;
		/** D2 ratificata 2027-01-01 — the user-driven rescan gesture, ONE prop
		 *  for both surfaces exactly like the controlled-table sibling: the row
		 *  menu passes a one-element array, the selection toolbar the selection. */
		onRescanRows?: (rows: ExplorerCanonicalRow[]) => void;
		empty_text?: string;
	} = $props();

	// the folder-scope array — ONE stable reference the machine re-reads at
	// every refresh; contents mutate on navigation, the reference never does
	// (that is the reactivity contract the machine honors by construction).
	const folderFilters: FixedFilter[] = [{ field: 'folder_path', op: '=', value: untrack(() => prefix) }];

	const list = untrack(() =>
		useEntityList<ExplorerCanonicalRow>({
			basePath: `/svc/${service}/api/v1/entities/file`,
			storageKeyPrefix: 'pb:explorer:files:',
			fixedFilters: folderFilters,
			// the file entity serves the soft-delete lifecycle canonically
			// (FilesService delete/restore/bulk through the machine contract)
			deletionFilter: true,
			t: $t,
		}),
	);

	onMount(() => {
		void list.init();
	});

	// the folder-scope reactivity (R8-quater): tree navigation writes prefix —
	// rewrite the filter contents, clear the selection (context-scoped, the
	// Windows doctrine the fork already honored), scatter the machine refresh.
	// The initial run is skipped: the constructor already carries the entry
	// position, refreshing again would double the first load.
	let scopeAppliedFor = untrack(() => prefix);
	$effect(() => {
		if (prefix === scopeAppliedFor) return;
		scopeAppliedFor = prefix;
		folderFilters[0].value = prefix;
		list.onSelectedKeysChange([]);
		void list.refreshRows();
	});

	/** parent-facing refresh — upload bursts and share-dialog closure scatter
	 *  it through the page, exactly like the fork's invalidate() but machine-shaped. */
	export function refresh() {
		void list.refreshRows();
	}

	const meta = $derived(list.meta);
	const entity = $derived(meta?.entity ?? 'file');
	const uid = $derived(meta?.uid ?? 'uuid');
	const translationKey = $derived(
		meta?.translation_key && isSnakeCaseSingular(meta.translation_key) ? meta.translation_key : entity,
	);

	// consumer gesture handlers — the machine fires these for the custom
	// action names BEFORE any endpoint dispatch (consumer-first doctrine):
	// the bytepath RPC orchestration is page-owned, exactly like the fork.
	const customActionHandlers: Record<string, (row: ExplorerCanonicalRow) => void> = {
		download: (row) => onDownloadRow(row),
		share: (row) => onShareRow?.(row),
		security_state: (row) => onSecurityRow?.(row),
		preview: (row) => onPreviewRow?.(row),
		rescan: (row) => onRescanRows?.([row]),
	};
	// the selection-toolbar surface of the same gesture — the machine owns the
	// selection, the handler maps keys back to rows through the live listing
	const bulkRescanHandler = $derived<Record<string, () => void> | undefined>(
		onRescanRows
			? {
					rescan: () => {
						// the file entity's uid IS uuid — the selection keys carry
						// exactly those values, zero indirection
						const chosen = list.rows.filter((r) => list.selectedKeys.includes(r.uuid));
						if (chosen.length) onRescanRows(chosen);
					},
				}
			: undefined,
	);
	const entityLevelCustomActionHandlers = {
		new_folder: () => onNewFolder(),
	};

	// the create CTA chrome is read off the served create.single entry — the
	// files_upload_init entity_op claim owns label/icon; the click is the
	// upload picker, never an entity create (a file's only birth is multipart)
	const createCta = $derived.by(() => {
		const entry = (meta?.actions ?? []).find((a) => a.op === 'create.single');
		return entry?.label_key ? { label_key: entry.label_key, icon: entry.icon } : undefined;
	});

	function formatSize(bytes: bigint | number | null): string {
		if (bytes == null) return '';
		// display-only conversion: file sizes fit Number safe range by many
		// orders of magnitude — the formatting boundary is the honest point
		const n = Number(bytes);
		if (n < 1024) return `${n} B`;
		if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
		return `${(n / (1024 * 1024)).toFixed(1)} MB`;
	}
</script>

<div class="flex h-full min-h-0 flex-1 flex-col">
	<EntityListTable
		{entity}
		{service}
		{translationKey}
		entities_ns={entitiesNs(meta)}
		display_field={meta?.display_field}
		display_name={meta?.display_name}
		{uid}
		columnOrderStorageKey={list.columnOrderStorageKey}
		columns={list.columns}
		rowActionsEnabled={true}
		entityCustomActions={meta?.table?.row_custom_actions}
		entityBulkCustomActions={meta?.table?.bulk_custom_actions}
		bulkCustomActionHandlers={bulkRescanHandler}
		entityLevelCustomActions={meta?.table?.entity_custom_actions}
		entityActions={meta?.actions}
		{customActionHandlers}
		{entityLevelCustomActionHandlers}
		onCreateAction={onUpload}
		create_cta={createCta}
		defaultView={list.viewMode}
		defaultSort={meta?.table?.default_sort}
		pageSizeOptions={normalizePageSizeOptions(meta?.table?.page_size_options)}
		rows={list.rows}
		total={list.total}
		metaLoading={list.metaLoading}
		rowsLoading={list.rowsLoading}
		error={list.error}
		page={list.page}
		pageSize={list.pageSize}
		onPageChange={list.onPageChange}
		onPageSizeChange={list.onPageSizeChange}
		search={list.search}
		onSearchInput={list.onSearchInput}
		searchInKeys={list.searchInKeys}
		onSearchInKeysChange={list.onSearchInKeysChange}
		sortKey={list.sortKey}
		sortDir={list.sortDir}
		onSortChange={list.onSortChange}
		visibleKeys={list.visibleKeys}
		onVisibleKeysChange={list.onVisibleKeysChange}
		onResetColumnVisibility={list.onResetColumnVisibility}
		selectedKeys={list.selectedKeys}
		onSelectedKeysChange={list.onSelectedKeysChange}
		filterValues={list.filterValues}
		onFilterValuesChange={list.onFilterValuesChange}
		advancedFilters={list.advancedFilters}
		onAdvancedFiltersChange={list.onAdvancedFiltersChange}
		onResetFilters={list.onResetFilters}
		deletionFilterMode={list.deletionFilterMode}
		onDeletionFilterModeChange={list.onDeletionFilterModeChange}
		filterPresets={list.filterPresets}
		presetSelections={list.presetSelections}
		onPresetChange={list.onPresetChange}
		sparklineData={list.sparklineData}
		onRefresh={() => void list.refreshRows()}
		noRecordsMessage={empty_text}
	>
		{#snippet cell({ row, column, datetimeIanaModeByKey, sparklineData }: CellArgs<ExplorerCanonicalRow>)}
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
						<!-- D3 verbatim: the row CARRIES the specific reason — humanized
						     from the structured wire facts in the user's language -->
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
