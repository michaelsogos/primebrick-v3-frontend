<script lang="ts">
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		class: className,
		children,
		...restProps
	}: {
		class?: string;
		children: Snippet;
		[key: string]: unknown;
	} = $props();
</script>

<div class={cn('group relative flex items-start pb-8 last:pb-0', className)} {...restProps}>
	{@render children()}
</div>
