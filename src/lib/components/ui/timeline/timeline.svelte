<script lang="ts">
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		class: className,
		children
	}: {
		class?: string;
		children: Snippet;
	} = $props();
</script>

<div class={cn('relative flex flex-col', className)}>
	<!-- standards-exempt: raw-divider — structural timeline spine connecting event nodes, not a separator -->
	<div class="absolute left-[11.5px] top-0 bottom-0 w-px bg-border"></div>
	{@render children()}
</div>
