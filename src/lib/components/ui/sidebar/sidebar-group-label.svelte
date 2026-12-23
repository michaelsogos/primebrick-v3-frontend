<script lang="ts">
	import { Divider } from '@primebrick/ui';
	import { cn } from "$lib/utils.js";
	import type { WithElementRef } from '@primebrick/ui/vendor/bits-ui';
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";

	let {
		ref = $bindable(null),
		children,
		child,
		class: className,
		collapsed_divider = true,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLElement>> & {
		child?: Snippet<[{ props: Record<string, unknown> }]>;
		collapsed_divider?: boolean;
	} = $props();

	const mergedProps = $derived({
		class: cn(
			"text-sidebar-foreground/70 ring-sidebar-ring flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium outline-hidden transition-[margin,opa] duration-200 ease-linear focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0",
			"group-data-[collapsible=icon]:-mt-2 group-data-[collapsible=icon]:h-5 group-data-[collapsible=icon]:pointer-events-none",
			className
		),
		"data-sidebar": "group-label",
		...restProps,
	});
</script>

{#if child}
	{@render child({ props: mergedProps })}
{:else}
	<div bind:this={ref} {...mergedProps}>
		<span class="contents group-data-[collapsible=icon]:hidden">
			{@render children?.()}
		</span>
		{#if collapsed_divider}<Divider orientation="horizontal" data-testid="sidebar-group-divider" class="hidden w-auto flex-1 group-data-[collapsible=icon]:-mx-2 group-data-[collapsible=icon]:block" />{/if}
	</div>
{/if}
