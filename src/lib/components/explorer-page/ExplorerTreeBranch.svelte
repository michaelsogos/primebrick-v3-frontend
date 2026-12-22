<script lang="ts">
	/**
	 * ExplorerTreeBranch — the folder list exactly one level below `prefix`.
	 * Loads lazily when mounted (the parent only mounts it inside an expanded
	 * folder) and reloads when `refresh_token` changes — the invalidation
	 * channel for uploads, deletes and folder creation.
	 */
	import { apiFetch } from '$lib/api';
	import { extJsonParse, extJsonStringify } from '$lib/api-ext';
	import ExplorerTreeFolder from './ExplorerTreeFolder.svelte';

	type Folder = { name: string; prefix: string };

	let {
		prefix,
		service,
		current_prefix = $bindable(''),
		refresh_token = 0,
	}: {
		prefix: string;
		service: string;
		current_prefix?: string;
		refresh_token?: number;
	} = $props();

	let folders = $state<Folder[]>([]);
	let truly_empty = $state(false);

	async function load() {
		const res = await apiFetch(`/svc/${service}/api/v1/actions/files_tree`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: extJsonStringify({ prefix }),
		});
		const body = res.ok ? extJsonParse<{ folders?: Folder[] }>(await res.text()) : null;
		folders = body?.folders ?? [];
		// the "Cartella Vuota!" leaf is honest only for TRULY empty folders
		// (user ratification 2026-12-23): zero subfolders could still mean a
		// file-only folder — the tree never shows files, so emptiness is
		// proven through the listing read, never assumed
		if (folders.length === 0) {
			const lr = await apiFetch(`/svc/${service}/api/v1/actions/files_list`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: extJsonStringify({ prefix }),
			});
			const lbody = lr.ok ? extJsonParse<{ rows?: unknown[] }>(await lr.text()) : null;
			truly_empty = (lbody?.rows ?? []).length === 0;
		} else {
			truly_empty = false;
		}
	}

	$effect(() => {
		void refresh_token;
		void load();
	});
</script>

{#each folders as folder (folder.prefix)}
	<ExplorerTreeFolder {folder} {service} bind:current_prefix {refresh_token} />
{/each}
{#if truly_empty}
	<div data-testid="tree-empty-leaf" role="treeitem" aria-selected="false" aria-disabled="true" class="px-1 py-0.5 pl-7 text-sm italic text-muted-foreground select-none">Cartella Vuota!</div>
{/if}
