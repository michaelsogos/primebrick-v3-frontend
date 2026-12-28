<script lang="ts">
	/**
	 * ExplorerBreadcrumb — the toolbar strip on top of the content pane
	 * (R7.2 E1+E2 ratified; toolbar reframe ratified verbatim 2026-12-28:
	 * "sta diventando una toolbar, la prima linea della pagina — ha bisogno
	 * del suo spazio e del suo colore"): the positional breadcrumb LEFT in
	 * the platform visual grammar and the full quota breakdown RIGHT — the
	 * canonical StorageBreakdownBar, never a hand-rolled mini-bar.
	 *
	 * Navigation honesty: every ancestor click writes the SAME state
	 * variable the tree writes (`current_prefix` bindable) — tree selection
	 * and breadcrumb can never disagree because they are the same fact.
	 *
	 * Quota honesty (ratified verbatim 2026-12-28): numbers come from
	 * files_usage — the server owns the math. The breakdown is the honest
	 * one the server already serves: live_bytes (the files as they are
	 * today) + history_bytes (the old versions retention keeps alive) —
	 * the sum IS used_bytes by construction. Colors: two blues, the white
	 * track is the available space. The 10/5/1 thresholds are ALERTING
	 * (the mails), not a color gradient — the monitoring is binary: when
	 * the first threshold hits (warn_level ≠ none) BOTH segments flip to
	 * the red mirror pair. No amber anywhere — it was never ratified.
	 */
	import * as Breadcrumb from '$lib/components/ui/breadcrumb/index.js';
	import { DynamicIcon, StorageBreakdownBar, Toolbar, formatBytes } from '@primebrick/ui';
	import { apiFetch, laneService } from '$lib/api';
	import { extJsonParse, extJsonStringify } from '$lib/api-ext';
	import { t } from '$lib/i18n';

	let {
		service: moduleName,
		nav_mode,
		current_prefix = $bindable(''),
		shared_label = null,
		onsharedroot,
		refresh_token = 0,
	}: {
		service: string;
		nav_mode: 'disk' | 'shared';
		current_prefix?: string;
		/** the shared-mode folder label when a shared folder is the filter */
		shared_label?: string | null;
		onsharedroot?: () => void;
		refresh_token?: number;
	} = $props();

	const service = $derived(laneService(moduleName));

	// ── the path segments ────────────────────────────────────────────────
	// prefixes always end with '/'; the segments are the cumulative folder
	// chain — clicking one navigates exactly there
	type Segment = { label: string; prefix: string };
	const segments = $derived.by((): Segment[] => {
		const clean = current_prefix.replace(/\/+$/, '');
		if (!clean) return [];
		const parts = clean.split('/');
		const out: Segment[] = [];
		let acc = '';
		for (const p of parts) {
			acc += `${p}/`;
			out.push({ label: p, prefix: acc });
		}
		return out;
	});

	// ── the quota breakdown ──────────────────────────────────────────────
	type Usage = {
		used_bytes: number;
		live_bytes: number;
		history_bytes: number;
		cap_bytes: number;
		percent_used: number;
		warn_level: string;
	};
	let usage = $state<Usage | null>(null);

	async function loadUsage() {
		const res = await apiFetch(`/svc/${service}/api/v1/actions/files_usage`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: extJsonStringify({}),
		});
		if (!res.ok) return;
		const parsed = extJsonParse<Usage>(await res.text());
		// ext-json codec doctrine: every integer crosses as bigint — the
		// numeric boundary converts ONCE here, because downstream math
		// (Math.min, arithmetic) throws on bigint, never silently
		if (parsed) {
			usage = {
				...parsed,
				used_bytes: Number(parsed.used_bytes),
				live_bytes: Number(parsed.live_bytes),
				history_bytes: Number(parsed.history_bytes),
				cap_bytes: Number(parsed.cap_bytes),
				percent_used: Number(parsed.percent_used),
			};
		}
	}

	$effect(() => {
		void refresh_token;
		void loadUsage();
	});

	// the ratified color pairs (user verbatim 2026-12-28): files-current in
	// one blue, version-history in another blue; at the first alerting
	// threshold both flip red — darker/lighter mirroring the two blues.
	// The bar renders what it is told — the threshold logic lives HERE in
	// the domain caller, never in the primitive.
	const BLUE = { current: '#2563eb', history: '#93c5fd' } as const;
	const RED = { current: '#b91c1c', history: '#fca5a5' } as const;
	const quotaSegments = $derived.by(() => {
		if (!usage) return [];
		const warn = usage.warn_level !== 'none';
		const pair = warn ? RED : BLUE;
		return [
			{
				key: 'current',
				label: $t('avalon.files.quota.seg_current'),
				bytes: usage.live_bytes,
				color: pair.current,
			},
			{
				key: 'history',
				label: $t('avalon.files.quota.seg_history'),
				bytes: usage.history_bytes,
				color: pair.history,
			},
		];
	});
	const quotaUsedText = $derived(
		usage ? `${formatBytes(usage.used_bytes)} ${$t('avalon.files.quota.of')} ${formatBytes(usage.cap_bytes)}` : '',
	);
</script>

<!-- the strip IS a toolbar (user verbatim 2026-12-28): the canonical ui
     Toolbar primitive carries it — bare chrome, the same bg-muted/30 the
     EntityListTable toolbars wear. Height follows the breakdown anatomy,
     the 36px one-liner is dead. Proportion ratified: breadcrumb 80 /
     breakdown 20, falling back to 70/30 when 20 reads too small. -->
<Toolbar card={false} class="shrink-0 gap-3 rounded-none border-b px-3 items-start" data-testid="explorer-strip">
	{#snippet left()}
		<!-- Unix-path grammar (user verbatim 2026-12-28): leading slash, the
		     root icon + translated label, segments separated by text slashes,
		     the trailing slash ALWAYS (it says "we are inside that folder" —
		     the same grammar an admin will read browsing the whole S3 root).
		     The visual anatomy replicates the app breadcrumb (slash spans,
		     gap rhythm, size-14 icons). Tone re-ratified 2026-12-28: foreground
		     pieno — the info blue experiment read illegible to the user's eye,
		     never muted chrome though: the path IS the content locator. -->
		<Breadcrumb.Root class="min-w-0 flex-1" data-testid="explorer-breadcrumb">
			<Breadcrumb.List class="flex-nowrap text-foreground gap-x-1.5">
				<Breadcrumb.Separator aria-hidden="true" class="text-foreground/50">
					<span>/</span>
				</Breadcrumb.Separator>
				<Breadcrumb.Item data-testid="explorer-breadcrumb-segment-0">
					{#if segments.length === 0 && !shared_label}
						<Breadcrumb.Page class="inline-flex items-center gap-1 text-foreground">
							<DynamicIcon name={nav_mode === 'shared' ? 'folder-users' : 'folder-user'} size={14} class="shrink-0" />
							<span class="truncate">{nav_mode === 'shared' ? $t('avalon.files.shared_with_me') : $t('avalon.nav.files_personal')}</span>
						</Breadcrumb.Page>
					{:else}
						<button
							type="button"
							class="inline-flex items-center gap-1 hover:underline transition-colors cursor-pointer"
							onclick={() => {
								if (nav_mode === 'shared') onsharedroot?.();
								else current_prefix = '';
							}}
						>
							<DynamicIcon name={nav_mode === 'shared' ? 'folder-users' : 'folder-user'} size={14} class="shrink-0" />
							<span class="truncate">{nav_mode === 'shared' ? $t('avalon.files.shared_with_me') : $t('avalon.nav.files_personal')}</span>
						</button>
					{/if}
				</Breadcrumb.Item>
				{#if nav_mode === 'shared' && shared_label}
					<Breadcrumb.Separator aria-hidden="true" class="text-foreground/50">
						<span>/</span>
					</Breadcrumb.Separator>
					<Breadcrumb.Item data-testid="explorer-breadcrumb-segment-1">
						<Breadcrumb.Page class="text-foreground">{shared_label}</Breadcrumb.Page>
					</Breadcrumb.Item>
				{:else}
					{#each segments as seg, i (seg.prefix)}
						<Breadcrumb.Separator aria-hidden="true" class="text-foreground/50">
							<span>/</span>
						</Breadcrumb.Separator>
						<Breadcrumb.Item data-testid="explorer-breadcrumb-segment-{i + 1}">
							{#if i === segments.length - 1}
								<Breadcrumb.Page class="text-foreground">{seg.label}</Breadcrumb.Page>
							{:else}
								<button
									type="button"
									class="hover:underline transition-colors cursor-pointer"
									onclick={() => (current_prefix = seg.prefix)}
								>
									{seg.label}
								</button>
							{/if}
						</Breadcrumb.Item>
					{/each}
				{/if}
				<Breadcrumb.Separator aria-hidden="true" class="text-foreground/50">
					<span>/</span>
				</Breadcrumb.Separator>
			</Breadcrumb.List>
		</Breadcrumb.Root>
	{/snippet}

	{#if usage && usage.cap_bytes > 0}
		<!-- the quota zone — 20% of the strip width (80/20 ratified), the
		     full canonical anatomy: used-of-quota above, the stacked bar,
		     the legend below. -->
		<div class="w-[20%] min-w-[240px] shrink-0 py-0.5" data-testid="explorer-quota">
			<StorageBreakdownBar
				hide_zero_segments={false}
				collapsible_legend
				legend_toggle_label={$t('avalon.files.quota.legend_toggle')}
				usage={usage.used_bytes}
				quota={usage.cap_bytes}
				segments={quotaSegments}
				used_text={quotaUsedText}
			/>
		</div>
	{/if}
</Toolbar>
