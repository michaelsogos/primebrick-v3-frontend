<script lang="ts">
	import '../app.css';
	import '$lib/host-bindings';
	import type { Snippet } from 'svelte';
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import * as Tooltip from '@primebrick/ui/components/tooltip';
	import SessionExpiredDialog from '$lib/components/auth/SessionExpiredDialog.svelte';
	import { loadAuthConfig } from '$lib/auth-config-store.svelte';
	import { registerRegexAiSw } from '$lib/ai/sw-manager';
	import { afterNavigate } from '$app/navigation';
	import { rotateTraceRoot } from '$lib/observability/trace-session';

	// Trace-origin rotation: every route journey gets its own trace root, so
	// all backend work caused by one navigation aggregates under one trace in
	// the observability backend. Browser-only by construction (afterNavigate).
	afterNavigate(() => {
		rotateTraceRoot();
	});

	let { children }: { children: Snippet } = $props();

	// Font gate release — app.html clamps visibility behind `pb-fonts-pending`
	// until Inter Variable is usable. load() settles on success AND on failure;
	// either way the gate opens: success paints Inter everywhere, failure paints
	// a consistent system-ui session with no mid-boot swap. No timeout by design:
	// a network stall severe enough to hang a 48KB same-origin font also prevents
	// the multi-MB bundle itself from loading. The browser guard keeps SSR page
	// evaluation safe, and module scripts execute after render-blocking CSS — the
	// fontsource @font-face is already registered when load() looks it up.
	if (browser) {
		const releaseFontGate = () => document.documentElement.classList.remove('pb-fonts-pending');
		if (!document.fonts?.load) {
			releaseFontGate();
		} else {
			document.fonts.load('16px "Inter Variable"').then(releaseFontGate, releaseFontGate);
		}
	}

	// Load public auth config once at app startup so the LoginForm and
	// SessionExpiredDialog know which login methods (form / passkey) to show.
	// Also retire the legacy SmartRegexInput model-cache service worker: its
	// 'transformers-models-v1' store duplicated every byte already cached by
	// Transformers.js ('transformers-cache'). One-time cleanup on app load.
	onMount(() => {
		void loadAuthConfig();
		void registerRegexAiSw();
	});
</script>

<Tooltip.Provider delayDuration={0} skipDelayDuration={0}>
	{@render children()}
	<SessionExpiredDialog />
</Tooltip.Provider>
