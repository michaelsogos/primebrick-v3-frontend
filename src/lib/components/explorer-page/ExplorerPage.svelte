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
	import { TreeView, Input } from '@primebrick/ui';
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
		size_bytes: number | null;
		mime: string | null;
		visibility: string;
		updated_at: string | null;
	};
	type Disk = { uuid: string; name: string };

	let current_prefix = $state('');
	let disk = $state<Disk | null>(null);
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
	let shared_rows = $state<Array<{ kind: string; object_uuid?: string; name: string; rights?: string[] }>>([]);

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

	async function loadDisk() {
		const r = await call<{ disk: Disk }>('files_tree', { prefix: '' });
		if (r?.disk) disk = r.disk;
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
		loading_list = true;
		try {
			const r = await call<{ items: Array<{ kind: string; object_uuid?: string; name: string; rights?: string[] }> }>('files_shared_with_me', {});
			shared_rows = r?.items ?? [];
		} finally {
			loading_list = false;
		}
	}

	function openShared() {
		nav_mode = 'shared';
		selected_uuid = null;
		void loadShared();
	}

	function backToDisk() {
		nav_mode = 'disk';
		selected_uuid = null;
		invalidate();
	}

	function invalidate() {
		refresh_token += 1;
		void loadList();
	}

	$effect(() => {
		void loadDisk();
	});

	// the filter-controller binding: changing the tree selection reloads the listing
	$effect(() => {
		void current_prefix;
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

	function formatSize(bytes: number | null): string {
		if (bytes == null) return '';
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	}
</script>

<div class="flex flex-1 min-h-0" data-testid="explorer-page">
	<!-- tree pane — the filter-controller -->
	<aside class="w-64 shrink-0 border-r overflow-y-auto p-2" data-testid="explorer-tree">
		{#if disk}
			<button
				type="button"
				data-testid="tree-disk-{disk.uuid}"
				class="flex w-full place-items-center gap-1 px-1 py-0.5 text-sm rounded hover:bg-muted {current_prefix === '' ? 'bg-muted font-medium' : ''}"
				onclick={() => {
					backToDisk();
					current_prefix = '';
				}}
			>
				{disk.name}
			</button>
		{/if}
		<TreeView.Root class="mt-1">
			<ExplorerTreeBranch prefix="" {service} bind:current_prefix {refresh_token} />
		</TreeView.Root>
		<button
			type="button"
			data-testid="explorer-nav-shared"
			class="mt-3 flex w-full place-items-center gap-1 px-1 py-0.5 text-sm rounded hover:bg-muted border-t pt-2 {nav_mode === 'shared' ? 'bg-muted font-medium' : ''}"
			onclick={openShared}
		>
			{$t('avalon.files.shared_with_me')}
		</button>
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
