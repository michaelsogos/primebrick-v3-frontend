<script lang="ts">
	import { Divider } from '@primebrick/ui';
	import { cn } from "$lib/utils.js";
	import type { HTMLAttributes } from "svelte/elements";

	let {
		class: className,
		...restProps
	}: HTMLAttributes<HTMLDivElement> = $props();
</script>

<Divider
	orientation="horizontal"
	tone="muted"
	data-slot="dropdown-menu-separator"
	class={cn("my-1 mx-2", className)}
	{...restProps}
/>
