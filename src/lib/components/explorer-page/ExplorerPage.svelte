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
	import { TreeView, Input, DynamicIcon } from '@primebrick/ui';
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

<div class="flex flex-1 min-h-0" data-testid="explorer-page">
	<!-- tree pane — the filter-controller; the roots are the product
	     sections (P2.1 ratified: disks at root level, never technical names) -->
	<aside class="w-64 shrink-0 border-r overflow-y-auto p-2" data-testid="explorer-tree">
		<TreeView.Root>
			<div data-testid="tree-root-personal" role="treeitem" aria-selected={nav_mode === 'disk'}>
				<TreeView.Folder
					name={$t('avalon.nav.files_personal')}
					bind:open={personal_open}
					onclick={selectPersonalRoot}
					class="w-full px-1 py-0.5 text-sm rounded hover:bg-muted {nav_mode === 'disk' && current_prefix === '' ? 'bg-muted font-medium' : ''}"
				>
					{#snippet icon()}
						<DynamicIcon name="folder-user" size={16} />
					{/snippet}
					{#if personal_open}
						<ExplorerTreeBranch prefix="" {service} bind:current_prefix {refresh_token} />
					{/if}
				</TreeView.Folder>
			</div>
			<div data-testid="tree-root-shared" role="treeitem" aria-selected={nav_mode === 'shared'}>
				<TreeView.Folder
					name={$t('avalon.files.shared_with_me')}
					bind:open={shared_open}
					onclick={selectSharedRoot}
					class="w-full px-1 py-0.5 text-sm rounded hover:bg-muted {nav_mode === 'shared' ? 'bg-muted font-medium' : ''}"
				>
					{#snippet icon()}
						<DynamicIcon name="folder-users" size={16} />
					{/snippet}
					{#if shared_open}
						{#each shared_folders as folder (`${folder.namespace_uuid}:${folder.prefix}`)}
							<div data-testid="tree-shared-folder-{folder.name}" role="treeitem" aria-selected="false">
								<TreeView.Folder name={folder.name} class="w-full px-1 py-0.5 text-sm rounded hover:bg-muted">
									{#each sharedFolderFiles(folder) as f (f.object_uuid)}
										<TreeView.File
											name={f.name}
											data-testid="tree-shared-file-{f.name}"
											class="w-full px-1 py-0.5 text-sm rounded hover:bg-muted {selected_uuid === f.object_uuid ? 'bg-muted font-medium' : ''}"
											onclick={() => selectSharedFile(f)}
										/>
									{/each}
								</TreeView.Folder>
							</div>
						{/each}
						{#each shared_direct_files as f (f.object_uuid)}
							<div role="treeitem" aria-selected={selected_uuid === f.object_uuid}>
								<TreeView.File
									name={f.name}
									data-testid="tree-shared-file-{f.name}"
									class="w-full px-1 py-0.5 text-sm rounded hover:bg-muted {selected_uuid === f.object_uuid ? 'bg-muted font-medium' : ''}"
									onclick={() => selectSharedFile(f)}
								/>
							</div>
						{/each}
					{/if}
				</TreeView.Folder>
			</div>
		</TreeView.Root>
	</aside>

	<!-- main pane — toolbar + the current-folder view -->
	<div class="flex flex-1 flex-col min-w-0">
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
				{#if loading_list && shared_rows.length === 0}
					<div class="p-4 text-sm text-muted-foreground">{$t('app.common.loading')}</div>
				{:else if shared_rows.length === 0}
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
							{#each shared_rows as row (row.object_uuid ?? row.name)}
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
</div>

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
