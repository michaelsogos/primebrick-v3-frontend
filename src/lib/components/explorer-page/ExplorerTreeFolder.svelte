<script lang="ts">
	/**
	 * ExplorerTreeFolder — one folder row of the explorer tree. Owns its own
	 * expansion state; the row click selects the folder as the listing filter
	 * — expansion is the primitive's native collapsible toggle, never forced
	 * (force+toggle = permanently closed rows, measured 2026-12-21).
	 * Children mount only while expanded — lazy branches by construction.
	 */
	import { untrack } from 'svelte';
	import { TreeView, menuListHoverNeutral, menuListSelectedSurfaceDropdownClasses } from '@primebrick/ui';
	import ExplorerTreeBranch from './ExplorerTreeBranch.svelte';

	let {
		folder,
		service,
		current_prefix = $bindable(''),
		refresh_token = 0,
	}: {
		folder: { name: string; prefix: string; has_subfolders?: boolean };
		service: string;
		current_prefix?: string;
		refresh_token?: number;
	} = $props();

	// R7.2 E6 — restore-expansion: a folder strictly containing the active
	// prefix mounts OPEN, so the tree always reveals where you are. The
	// initializer captures mount-time only — after that the user's toggle
	// owns the state, never fought (the force+toggle trap of 2026-12-21)
	let open = $state(untrack(() => current_prefix.startsWith(folder.prefix) && current_prefix.length > folder.prefix.length));

	const selected = $derived(current_prefix === folder.prefix);

	function select() {
		current_prefix = folder.prefix;
	}

	// the platform menu-row chrome (same ratification as the roots in
	// ExplorerPage): neutral hover, primary-gradient border when selected
	const chrome = $derived(
		`w-full px-1 py-0.5 text-sm rounded-md border border-transparent ${menuListHoverNeutral}` +
			(selected ? ` ${menuListSelectedSurfaceDropdownClasses}` : ''),
	);
</script>

<div data-testid="tree-folder-{folder.name}" role="treeitem" aria-selected={selected}>
	<!-- the chevron contract (user verbatim round-6): children — and with
	     them the chevron — exist ONLY when the folder carries navigable
	     content (at least one subfolder, proven server-side); a leaf
	     container never fakes the affordance -->
	{#if folder.has_subfolders}
		<TreeView.Folder
			name={folder.name}
			bind:open
			onclick={select}
			{selected}
			class={chrome}
		>
			{#if open}
				<ExplorerTreeBranch prefix={folder.prefix} {service} bind:current_prefix {refresh_token} />
			{/if}
		</TreeView.Folder>
	{:else}
		<!-- leaf row: the open state stays bound so the glyph never starts
		     open — it can never toggle anyway (no expandable content) -->
		<TreeView.Folder name={folder.name} bind:open onclick={select} {selected} class={chrome} />
	{/if}
</div>
