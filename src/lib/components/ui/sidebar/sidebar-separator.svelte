<script lang="ts">
	import { Divider } from '@primebrick/ui';
	import { cn } from "$lib/utils.js";

	let {
		class: className,
	}: {
		class?: string;
	} = $props();
</script>

<Divider
	orientation="horizontal"
	data-sidebar="separator"
	class={cn("w-auto mx-2", className)}
/>
