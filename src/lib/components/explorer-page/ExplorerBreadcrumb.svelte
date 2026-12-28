<script lang="ts">
	/**
	 * ExplorerBreadcrumb — the thin strip on top of the content pane
	 * (R7.2 E1+E2 ratified): the positional breadcrumb LEFT in the platform
	 * visual grammar (ui/breadcrumb primitives, zero style invention) and
	 * the compact quota RIGHT — OneDrive/Drive/Dropbox all put the path
	 * inside the content area, never in the page header (competitive census
	 * piano :961).
	 *
	 * Navigation honesty: every ancestor click writes the SAME state
	 * variable the tree writes (`current_prefix` bindable) — tree selection
	 * and breadcrumb can never disagree because they are the same fact.
	 *
	 * Quota honesty: numbers come from files_usage — the server owns the
	 * math (used/cap/warn level at the 10/5/1 remaining thresholds), the
	 * strip only renders it, compact because it lives in a 36px strip.
	 */
	import * as Breadcrumb from '$lib/components/ui/breadcrumb/index.js';
	import { DynamicIcon } from '@primebrick/ui';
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

	// ── the compact quota ────────────────────────────────────────────────
	type Usage = {
		used_bytes: number;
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
				cap_bytes: Number(parsed.cap_bytes),
				percent_used: Number(parsed.percent_used),
			};
		}
	}

	$effect(() => {
		void refresh_token;
		void loadUsage();
	});

	function formatBytes(bytes: number): string {
		const n = Number(bytes);
		if (n < 1024) return `${n} B`;
		if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
		if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
		return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	}

	// the warn gradient — the server already computed the level against the
	// ratified remaining-space thresholds; the color vocabulary rides the
	// platform tones, zero invention
	const quotaTone = $derived(
		usage?.warn_level === 'critical'
			? 'text-red-600 dark:text-red-400'
			: usage?.warn_level === 'warn'
				? 'text-amber-600 dark:text-amber-400'
				: usage?.warn_level === 'notice'
					? 'text-amber-600/80 dark:text-amber-400/80'
					: 'text-muted-foreground',
	);
	const barTone = $derived(
		usage?.warn_level === 'critical'
			? 'bg-red-500'
			: usage?.warn_level === 'warn' || usage?.warn_level === 'notice'
				? 'bg-amber-500'
				: 'bg-primary',
	);
</script>

<div class="flex h-9 shrink-0 items-center justify-between gap-3 border-b px-3" data-testid="explorer-breadcrumb">
	<!-- Unix-path grammar (user verbatim 2026-12-28): leading slash, the
	     root icon + translated label, segments separated by text slashes,
	     the trailing slash ALWAYS (it says "we are inside that folder" —
	     the same grammar an admin will read browsing the whole S3 root).
	     The visual anatomy replicates the app breadcrumb (slash spans,
	     gap rhythm, size-14 icons). Tone re-ratified 2026-12-28: foreground
	     pieno — the info blue experiment read illegible to the user's eye,
	     never muted chrome though: the path IS the content locator. -->
	<Breadcrumb.Root class="min-w-0 flex-1">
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

	{#if usage && usage.cap_bytes > 0}
		<!-- the compact quota (D2 posizione-c ratificata): mini bar + "used of
		     cap" — the full segmented breakdown lives on the future disk
		     surface; here the strip only ever gets 36px -->
		<div class="flex shrink-0 items-center gap-2" data-testid="explorer-quota">
			<div class="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
				<div class="h-full rounded-full {barTone}" style="width: {Math.min(100, usage.percent_used)}%"></div>
			</div>
			<span class="text-xs tabular-nums {quotaTone}">
				{formatBytes(usage.used_bytes)} {$t('avalon.files.quota.of')} {formatBytes(usage.cap_bytes)}
			</span>
		</div>
	{/if}
</div>
