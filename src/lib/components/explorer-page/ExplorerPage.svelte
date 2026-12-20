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
	import { TreeView } from '@primebrick/ui';
	import { apiFetch } from '$lib/api';
	import { pushNotification } from '$lib/errors/app-errors';
	import { t } from '$lib/i18n';
	import type { CensusRoute } from '$lib/api';
	import ExplorerTreeBranch from './ExplorerTreeBranch.svelte';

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

	async function call<T>(action: string, body: Record<string, unknown>): Promise<T | null> {
		const res = await apiFetch(`/svc/${service}/api/v1/actions/${action}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		});
		if (!res.ok) {
			const err = await res.json().catch(() => null);
			pushNotification(err ?? { impact: 'HIGH', message: `${action} failed (${res.status})` });
			return null;
		}
		return (await res.json()) as T;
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
				const err = await put.json().catch(() => null);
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
					current_prefix = '';
				}}
			>
				{disk.name}
			</button>
		{/if}
		<TreeView.Root class="mt-1">
			<ExplorerTreeBranch prefix="" {service} bind:current_prefix {refresh_token} />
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
				<input
					bind:this={file_input}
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
				<input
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
			{#if loading_list && rows.length === 0}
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
							<tr class="border-b hover:bg-muted {selected_uuid === row.uuid ? 'bg-muted' : ''}">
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
								<td class="px-3 py-2 text-muted-foreground">{row.mime ?? ''}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</div>
	</div>
</div>
