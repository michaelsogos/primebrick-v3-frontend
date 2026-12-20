<script lang="ts">
	/**
	 * ExplorerTreeBranch — the folder list exactly one level below `prefix`.
	 * Loads lazily when mounted (the parent only mounts it inside an expanded
	 * folder) and reloads when `refresh_token` changes — the invalidation
	 * channel for uploads, deletes and folder creation.
	 */
	import { apiFetch } from '$lib/api';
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

	async function load() {
		const res = await apiFetch(`/svc/${service}/api/v1/actions/files_tree`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ prefix }),
		});
		const body = res.ok ? ((await res.json()) as { folders?: Folder[] }) : null;
		folders = body?.folders ?? [];
	}

	$effect(() => {
		void refresh_token;
		void load();
	});
</script>

{#each folders as folder (folder.prefix)}
	<ExplorerTreeFolder {folder} {service} bind:current_prefix {refresh_token} />
{/each}
