<script lang="ts">
	import { CopyButton } from '@primebrick/ui/components/copy-button';
	import type { PasswordCopyButtonProps } from './types.js';
	import { cn } from '$lib/utils.js';
	import { usePasswordCopy } from './password-context.svelte.js';

	let { ref = $bindable(null), class: className, ...rest }: PasswordCopyButtonProps = $props();

	const state = usePasswordCopy();
</script>

<CopyButton
	{...rest}
	bind:ref
	text={state.root.passwordState.value}
	tabindex={-1}
	class={cn(
		'text-muted-foreground absolute top-1/2 right-1.5 z-10 size-9 min-w-0 -translate-y-1/2 hover:!bg-transparent',
		className
	)}
/>
