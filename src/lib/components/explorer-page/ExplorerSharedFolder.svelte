<script lang="ts">
	/**
	 * ExplorerSharedFolder — one node of the SHARED projection tree. Unlike the
	 * personal branch (lazy RPC per level), the shared tree is fully projected
	 * client-side from the discovery payload — the recursion is pure rendering.
	 * Click = filter the pane to the inherited content of this node (the tree
	 * is only-folders by ratification — files never appear here).
	 *
	 * The chevron/children contract is zero-exception PERFECT: nested folders
	 * exist → chevron + recursion; truly empty (no children AND no files at
	 * this level) → chevron + the italic "Cartella Vuota!" leaf; files but no
	 * subfolders → NO chevron — nothing tree-visible lives inside, the files
	 * are in the pane where files belong.
	 */
	import { TreeView, menuListHoverNeutral, menuListSelectedSurfaceDropdownClasses } from '@primebrick/ui';
	import ExplorerSharedFolder from './ExplorerSharedFolder.svelte';

	export type SharedNode = {
		name: string;
		prefix: string;
		namespace_uuid: string;
		children: SharedNode[];
		/** inherited files exist directly at this level */
		has_files: boolean;
	};

	let {
		node,
		selected_prefix = '',
		onselect,
	}: {
		node: SharedNode;
		selected_prefix?: string;
		onselect: (node: SharedNode) => void;
	} = $props();

	let open = $state(false);

	const selected = $derived(selected_prefix === `${node.namespace_uuid}:${node.prefix}`);
	const chrome = $derived(
		`w-full px-1 py-0.5 text-sm rounded-md border border-transparent ${menuListHoverNeutral}` +
			(selected ? ` ${menuListSelectedSurfaceDropdownClasses}` : ''),
	);
	// the empty leaf is tree content — it earns the chevron exactly like real
	// children do; a files-only node earns NOTHING (zero-exception doctrine)
	const expandable = $derived(node.children.length > 0 || (!node.has_files && node.children.length === 0));
</script>

<div data-testid="tree-shared-folder-{node.name}" role="treeitem" aria-selected={selected}>
	{#if expandable}
		<TreeView.Folder name={node.name} bind:open onclick={() => onselect(node)} {selected} class={chrome}>
			{#if open}
				{#each node.children as child (`${child.namespace_uuid}:${child.prefix}`)}
					<ExplorerSharedFolder node={child} {selected_prefix} {onselect} />
				{/each}
				{#if node.children.length === 0 && !node.has_files}
					<div data-testid="tree-empty-leaf" role="treeitem" aria-selected="false" aria-disabled="true" class="px-1 py-0.5 pl-7 text-sm italic text-muted-foreground select-none">Cartella Vuota!</div>
				{/if}
			{/if}
		</TreeView.Folder>
	{:else}
		<TreeView.Folder name={node.name} onclick={() => onselect(node)} {selected} class={chrome} />
	{/if}
</div>
