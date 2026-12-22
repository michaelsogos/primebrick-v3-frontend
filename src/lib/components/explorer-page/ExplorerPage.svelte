<script lang="ts">
	/**
	 * ExplorerPage — the `explorer` archetype mount (feature-drive-file-explorer).
	 * Host-rendered file explorer: lazy folder tree LEFT as filter-controller,
	 * file listing RIGHT as the current-folder view ("alla Windows Explorer",
	 * P2.2 ratified). Zero remote chunks — the ratified architecture: the host
	 * renders, the service (avalon) serves only the files_* RPC contract.
	 *
	 * Slice-1 honesty ledger: the listing is a plain table wired to files_list —
	 * the full EntityListTable integration (bulk ops, column config, card grid)
	 * is the documented evolution, blocked on permission semantics of generic
	 * entity endpoints (personal users never hold admin entity perms).
	 */
	import {
		TreeView,
		Input,
		DynamicIcon,
		SplitPaneView,
		Divider,
		menuListHoverNeutral,
		menuListSelectedSurfaceDropdownClasses,
	} from '@primebrick/ui';
	import { apiFetch } from '$lib/api';
	import { extJsonParse, extJsonStringify } from '$lib/api-ext';
	import type { RFC7807Error } from '$lib/errors/rfc7807';
	import { pushNotification } from '$lib/errors/app-errors';
	import { t } from '$lib/i18n';
	import type { CensusRoute } from '$lib/api';
	import ExplorerTreeBranch from './ExplorerTreeBranch.svelte';
	import ShareDialog from './ShareDialog.svelte';

	let { decl }: { decl: CensusRoute } = $props();

	const service = $derived(decl.module);

	type Row = {
		uuid: string;
		key: string;
		name: string;
		// ext-json codec doctrine: every integer is always bigint — PG bigint
		// columns never arrive as number, typing them so is a lie that crashes
		// on the first arithmetic touch (measured 2026-12-22: `bytes / 1024`
		// TypeError on files ≥ 1 KiB, small files survive because `<` and
		// template interpolation are cross-type safe)
		size_bytes: bigint | number | null;
		mime: string | null;
		visibility: string;
		updated_at: string | null;
	};
	type SharedItem = {
		kind: string;
		object_uuid?: string;
		namespace_uuid?: string;
		prefix?: string;
		key?: string;
		name: string;
		rights?: string[];
		via?: string;
	};

	let current_prefix = $state('');
	let rows = $state<Row[]>([]);
	let selected_uuid = $state<string | null>(null);
	let loading_list = $state(false);
	let refresh_token = $state(0);
	let new_folder_open = $state(false);
	let new_folder_name = $state('');
	let delete_confirm_open = $state(false);
	let file_input = $state<HTMLInputElement | null>(null);
	let share_target = $state<{ uuid: string; name: string } | null>(null);
	// nav mode: 'disk' is the personal tree browsing; 'shared' is the
	// "Condivisi con me" discovery read-model (S-SHARE Q2=A ratifica).
	let nav_mode = $state<'disk' | 'shared'>('disk');
	let shared_rows = $state<SharedItem[]>([]);
	// the two tree roots (P2.1 ratified: namespaces are DISKS at root level,
	// never the technical disk name) — personal open at first load exactly
	// like the root branch was always mounted before conformance.
	let personal_open = $state(true);
	let shared_open = $state(false);

	// the shared-section filter — the tree is only-folders by ratification
	// (2026-12-23: "nel tree appaiono SOLO LE CARTELLE"), so the shared root
	// and each shared folder are pure FILTERS over the discovery payload:
	// root = everything shared, folder = the inherited content of that grant
	type SharedFilter = { kind: 'root' } | { kind: 'folder'; namespace_uuid: string; prefix: string };
	let shared_filter = $state<SharedFilter>({ kind: 'root' });

	// the SplitPaneView layout — the platform primitive (same engine as the
	// agentic page): tree starts at 300px (user ratification), clamped so it
	// can never vanish nor starve the listing; drag commits live in `sizes`
	const EXPLORER_SPECS = [
		{ min: 15, max: 50 },
		{ min: 45, max: 85 },
	];
	let split_sizes = $state([26, 74]);
	let page_el = $state<HTMLElement | null>(null);
	let width_initialized = false;

	// the tree rows wear the platform menu-row chrome (user ratification:
	// "primary border inset gradient selector used in menus and dropdowns" —
	// the verbatim tokens of menu-row-chrome.ts, zero invention): neutral
	// hover pill, selected = primary-gradient border surface, transparent
	// border at rest so selection never reflows the layout
	function rowChrome(selected: boolean): string {
		const base = `w-full px-1 py-0.5 text-sm rounded-md border border-transparent ${menuListHoverNeutral}`;
		return selected ? `${base} ${menuListSelectedSurfaceDropdownClasses}` : base;
	}

	async function call<T>(action: string, body: Record<string, unknown>): Promise<T | null> {
		const res = await apiFetch(`/svc/${service}/api/v1/actions/${action}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: extJsonStringify(body),
		});
		if (!res.ok) {
			const err = await res.text().then((t) => extJsonParse<RFC7807Error>(t)).catch(() => null);
			pushNotification(err ?? { impact: 'HIGH', message: `${action} failed (${res.status})` });
			return null;
		}
		return extJsonParse<T>(await res.text());
	}

	async function loadList() {
		loading_list = true;
		try {
			const r = await call<{ rows: Row[] }>('files_list', { prefix: current_prefix });
			rows = r?.rows ?? [];
		} finally {
			loading_list = false;
		}
	}

	async function loadShared() {
		const r = await call<{ items: SharedItem[] }>('files_shared_with_me', {});
		shared_rows = r?.items ?? [];
	}

	// the root gestures — the ratified filter-controller at disk level.
	// selection never touches expansion: the collapsible toggle is the
	// primitive's native semantics (click toggles) — forcing open here
	// would be undone by the internal toggle firing after the handler
	// (measured 2026-12-21: force+toggle = permanently closed rows)
	function selectPersonalRoot() {
		nav_mode = 'disk';
		current_prefix = '';
		selected_uuid = null;
		invalidate();
	}

	function selectSharedRoot() {
		nav_mode = 'shared';
		shared_filter = { kind: 'root' };
		selected_uuid = null;
	}

	function selectSharedFolder(folder: SharedItem) {
		nav_mode = 'shared';
		shared_filter = { kind: 'folder', namespace_uuid: folder.namespace_uuid ?? '', prefix: folder.prefix ?? '' };
		selected_uuid = null;
	}

	// shared leaf selection mirrors the listing-row click exactly (the tree
	// is the same discovery read-model projected as a tree, never new semantics)
	function selectSharedFile(item: SharedItem) {
		nav_mode = 'shared';
		selected_uuid = item.object_uuid ?? null;
	}

	// the second root's children projected from the flat discovery payload:
	// folder grants become folder nodes carrying their inherited files
	// (namespace+prefix containment), direct file grants are root-level leaves
	const shared_folders = $derived(shared_rows.filter((r) => r.kind === 'folder'));
	const shared_direct_files = $derived(shared_rows.filter((r) => r.kind === 'file' && r.via === 'direct'));
	function sharedFolderFiles(folder: SharedItem): SharedItem[] {
		return shared_rows.filter(
			(r) =>
				r.kind === 'file' &&
				r.via !== 'direct' &&
				r.namespace_uuid === folder.namespace_uuid &&
				typeof r.key === 'string' &&
				typeof folder.prefix === 'string' &&
				r.key.startsWith(folder.prefix),
		);
	}

	// the listing is the filter applied to the discovery payload — the tree
	// never carries files, it only decides WHAT the pane loads (P2.3 binding)
	const shared_view_rows = $derived(
		shared_filter.kind === 'root'
			? shared_rows
			: shared_rows.filter(
					(r) =>
						r.kind === 'file' &&
						r.via !== 'direct' &&
						r.namespace_uuid === (shared_filter as { namespace_uuid: string }).namespace_uuid &&
						typeof r.key === 'string' &&
						r.key.startsWith((shared_filter as { prefix: string }).prefix),
				),
	);

	function invalidate() {
		refresh_token += 1;
		void loadList();
		void loadShared();
	}

	// first load: the shared root's children — the tree is fully populated
	// from the start, never on first-click discovery (the listing's first
	// load is covered by the filter-controller effect below)
	$effect(() => {
		void loadShared();
	});

	// the 300px starting width (user ratification) translated into the pane
	// percentage of the real container — measured once at mount, then the
	// user's drag owns the sizes
	$effect(() => {
		if (!page_el || width_initialized) return;
		const w = page_el.clientWidth;
		if (w <= 0) return;
		width_initialized = true;
		const pct = Math.min(50, Math.max(15, (300 / w) * 100));
		split_sizes = [pct, 100 - pct];
	});

	// the filter-controller binding: changing the tree selection reloads the
	// listing — and any personal-tree selection is by construction a return
	// to disk mode (only the personal branch ever writes current_prefix)
	$effect(() => {
		void current_prefix;
		nav_mode = 'disk';
		selected_uuid = null;
		void loadList();
	});

	async function onUploadFiles(files: FileList | null) {
		if (!files || files.length === 0) return;
		for (const file of Array.from(files)) {
			const init = await call<{ upload_url: string }>('files_upload_init', {
				prefix: current_prefix,
				name: file.name,
				mime: file.type || 'application/octet-stream',
				size_bytes: file.size,
			});
			if (!init?.upload_url) continue;
			const put = await apiFetch(init.upload_url, { method: 'PUT', body: file });
			if (!put.ok) {
				const err = await put.text().then((t) => extJsonParse<RFC7807Error>(t)).catch(() => null);
				pushNotification(err ?? { impact: 'HIGH', message: `upload failed (${put.status})` });
			}
		}
		if (file_input) file_input.value = '';
		invalidate();
	}

	async function createFolder() {
		const name = new_folder_name.trim();
		if (!name) return;
		const r = await call('files_create_folder', { prefix: current_prefix, name });
		if (r) {
			new_folder_open = false;
			new_folder_name = '';
			invalidate();
		}
	}

	async function downloadSelected() {
		if (!selected_uuid) return;
		const r = await call<{ download_url: string; name: string }>('files_download_init', { object_uuid: selected_uuid });
		if (!r?.download_url) return;
		const a = document.createElement('a');
		a.href = r.download_url;
		a.download = r.name;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}

	async function deleteSelected() {
		if (!selected_uuid) return;
		const r = await call('files_delete', { object_uuid: selected_uuid });
		if (r) {
			delete_confirm_open = false;
			selected_uuid = null;
			invalidate();
		}
	}

	function formatSize(bytes: bigint | number | null): string {
		if (bytes == null) return '';
		// display-only conversion: file sizes fit Number safe range by many
		// orders of magnitude; bigint arithmetic would still need Number for
		// toFixed — the formatting boundary is the honest conversion point
		const n = Number(bytes);
		if (n < 1024) return `${n} B`;
		if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
		return `${(n / (1024 * 1024)).toFixed(1)} MB`;
	}
</script>

<div class="flex flex-1 min-h-0" data-testid="explorer-page" bind:this={page_el}>
	<SplitPaneView bind:sizes={split_sizes} specs={EXPLORER_SPECS} panes={[treePane, contentPane]} class="flex-1" />
</div>

{#snippet treePane()}
	<aside class="h-full w-full overflow-y-auto overflow-x-hidden p-2" data-testid="explorer-tree">
		<TreeView.Root>
			<!-- virtual spaces ALWAYS ON TOP (user ratification 2026-12-23):
			     smart sections first, the divider, then the real disks -->
			<div data-testid="tree-root-shared" role="treeitem" aria-selected={nav_mode === 'shared' && shared_filter.kind === 'root'}>
				<TreeView.Folder
					name={$t('avalon.files.shared_with_me')}
					bind:open={shared_open}
					onclick={selectSharedRoot}
					selected={nav_mode === 'shared' && shared_filter.kind === 'root'}
					class={rowChrome(nav_mode === 'shared' && shared_filter.kind === 'root')}
				>
					{#snippet icon()}
						<DynamicIcon name="folder-users" size={20} />
					{/snippet}
					{#if shared_open}
						<!-- ONLY FOLDERS in the tree, always — a file is not a filter
						     and can never be a tree node (user ratification 2026-12-23);
						     shared folder nodes are pure filters over the pane -->
						{#each shared_folders as folder (`${folder.namespace_uuid}:${folder.prefix}`)}
							<div
								data-testid="tree-shared-folder-{folder.name}"
								role="treeitem"
								aria-selected={nav_mode === 'shared' && shared_filter.kind === 'folder' && shared_filter.namespace_uuid === folder.namespace_uuid && shared_filter.prefix === folder.prefix}
							>
								<TreeView.Folder
									name={folder.name}
									onclick={() => selectSharedFolder(folder)}
									class={rowChrome(nav_mode === 'shared' && shared_filter.kind === 'folder' && shared_filter.namespace_uuid === folder.namespace_uuid && shared_filter.prefix === folder.prefix)}
								/>
							</div>
						{/each}
					{/if}
				</TreeView.Folder>
			</div>

			<Divider orientation="horizontal" tone="muted" data-testid="tree-section-divider" class="my-1.5" />

			<div data-testid="tree-root-personal" role="treeitem" aria-selected={nav_mode === 'disk'}>
				<TreeView.Folder
					name={$t('avalon.nav.files_personal')}
					bind:open={personal_open}
					onclick={selectPersonalRoot}
					selected={nav_mode === 'disk' && current_prefix === ''}
					class={rowChrome(nav_mode === 'disk' && current_prefix === '')}
				>
					{#snippet icon()}
						<DynamicIcon name="folder-user" size={20} />
					{/snippet}
					{#if personal_open}
						<ExplorerTreeBranch prefix="" {service} bind:current_prefix {refresh_token} />
					{/if}
				</TreeView.Folder>
			</div>
		</TreeView.Root>
	</aside>
{/snippet}

{#snippet contentPane()}
	<div class="flex h-full flex-1 flex-col min-w-0">
		<div class="flex items-center gap-2 border-b px-3 py-2">
			<button
				type="button"
				data-testid="explorer-new-folder"
				class="px-2 py-1 text-sm rounded border hover:bg-muted"
				onclick={() => {
					new_folder_open = !new_folder_open;
				}}
			>
				{$t('avalon.files.new_folder')}
			</button>
			<label class="px-2 py-1 text-sm rounded border hover:bg-muted cursor-pointer" data-testid="explorer-upload">
				{$t('avalon.files.upload')}
				<Input
					bind:ref={file_input}
					type="file"
					multiple
					class="hidden"
					data-testid="explorer-upload-input"
					onchange={(e) => onUploadFiles(e.currentTarget.files)}
				/>
			</label>
			<button
				type="button"
				data-testid="explorer-download"
				class="px-2 py-1 text-sm rounded border hover:bg-muted disabled:opacity-40"
				disabled={!selected_uuid}
				onclick={downloadSelected}
			>
				{$t('avalon.files.download')}
			</button>
			<button
				type="button"
				data-testid="explorer-delete"
				class="px-2 py-1 text-sm rounded border hover:bg-muted disabled:opacity-40"
				disabled={!selected_uuid}
				onclick={() => {
					delete_confirm_open = true;
				}}
			>
				{$t('avalon.files.delete')}
			</button>
		</div>

		{#if new_folder_open}
			<div class="flex items-center gap-2 border-b px-3 py-2 bg-muted/40">
				<Input
					type="text"
					data-testid="explorer-new-folder-name"
					class="px-2 py-1 text-sm rounded border bg-background"
					placeholder={$t('avalon.files.new_folder_placeholder')}
					bind:value={new_folder_name}
				/>
				<button
					type="button"
					data-testid="explorer-new-folder-confirm"
					class="px-2 py-1 text-sm rounded border hover:bg-muted"
					onclick={createFolder}
				>
					{$t('avalon.files.create')}
				</button>
			</div>
		{/if}

		{#if delete_confirm_open}
			<div class="flex items-center gap-2 border-b px-3 py-2 bg-destructive/10">
				<span class="text-sm">{$t('avalon.files.delete_confirm')}</span>
				<button
					type="button"
					data-testid="explorer-delete-confirm"
					class="px-2 py-1 text-sm rounded border border-destructive hover:bg-destructive/20"
					onclick={deleteSelected}
				>
					{$t('avalon.files.delete')}
				</button>
			</div>
		{/if}

		<div class="flex-1 overflow-y-auto" data-testid="explorer-listing">
			{#if nav_mode === 'shared'}
				{#if loading_list && shared_view_rows.length === 0}
					<div class="p-4 text-sm text-muted-foreground">{$t('app.common.loading')}</div>
				{:else if shared_view_rows.length === 0}
					<div class="p-4 text-sm text-muted-foreground">{$t('avalon.files.shared_empty')}</div>
				{:else}
					<table class="w-full text-sm">
						<thead>
							<tr class="border-b text-left text-muted-foreground">
								<th class="px-3 py-2 font-medium">{$t('avalon.files.column_name')}</th>
								<th class="px-3 py-2 font-medium w-48">{$t('avalon.files.column_rights')}</th>
							</tr>
						</thead>
						<tbody>
							{#each shared_view_rows as row (row.object_uuid ?? row.name)}
								<tr class="border-b hover:bg-muted {selected_uuid === row.object_uuid ? 'bg-muted' : ''}">
									<td class="px-1 py-1">
										<button
											type="button"
											class="w-full text-left px-2 py-1 rounded-sm"
											onclick={() => {
												selected_uuid = row.object_uuid ?? null;
											}}
										>
											{row.name}
										</button>
									</td>
									<td class="px-3 py-2 text-muted-foreground">{(row.rights ?? []).join(', ')}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				{/if}
			{:else if loading_list && rows.length === 0}
				<div class="p-4 text-sm text-muted-foreground">{$t('app.common.loading')}</div>
			{:else if rows.length === 0}
				<div class="p-4 text-sm text-muted-foreground">{$t('avalon.files.empty')}</div>
			{:else}
				<table class="w-full text-sm">
					<thead>
						<tr class="border-b text-left text-muted-foreground">
							<th class="px-3 py-2 font-medium">{$t('avalon.files.column_name')}</th>
							<th class="px-3 py-2 font-medium w-28">{$t('avalon.files.column_size')}</th>
							<th class="px-3 py-2 font-medium w-48">{$t('avalon.files.column_type')}</th>
						</tr>
					</thead>
					<tbody>
						{#each rows as row (row.uuid)}
							<tr class="border-b hover:bg-muted {selected_uuid === row.uuid ? 'bg-muted' : ''}" data-testid="row-{row.name}">
								<td class="px-1 py-1">
									<button
										type="button"
										class="w-full text-left px-2 py-1 rounded-sm"
										onclick={() => {
											selected_uuid = row.uuid;
										}}
									>
										{row.name}
									</button>
								</td>
								<td class="px-3 py-2 text-muted-foreground">{formatSize(row.size_bytes)}</td>
								<td class="px-3 py-2 text-muted-foreground">
									<span class="flex items-center justify-between gap-1">
										{row.mime ?? ''}
										<button
											type="button"
											data-testid="share-open-{row.name}"
											class="px-1.5 py-0.5 text-xs rounded border hover:bg-background"
											onclick={() => {
												share_target = { uuid: row.uuid, name: row.name };
											}}
										>
											{$t('avalon.files.share.open')}
										</button>
									</span>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</div>
	</div>
{/snippet}

{#if share_target}
	<ShareDialog
		{service}
		target={share_target}
		onclose={() => {
			share_target = null;
			invalidate();
		}}
	/>
{/if}
