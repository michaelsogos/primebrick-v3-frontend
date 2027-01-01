<script lang="ts">
	/**
	 * ExplorerSecuritySheet — the "Stato di sicurezza" sheet (R7.2 D3
	 * opzione-D ratificata). HOSTED, never remote: the host renders, avalon
	 * serves the files_object_security read-model as data.
	 *
	 * The contract is a mirror, not a narrator: every fact renders the row
	 * as the platform recorded it — the scan evidence per layer (hash
	 * reputation / structural validation / antivirus), the version chain
	 * (how many copies exist and what they weigh), the retention state, the
	 * access shape, the quarantine case when one exists.
	 */
	import { apiFetch, laneService } from '$lib/api';
	import { extJsonParse, extJsonStringify } from '$lib/api-ext';
	import { t } from '$lib/i18n';
	import { DynamicIcon, formatBytes, Button } from '@primebrick/ui';
	import ExplorerRenameDialog from './ExplorerRenameDialog.svelte';

	let {
		service: moduleName,
		object_uuid,
		object_name,
		onChanged,
	}: {
		service: string;
		object_uuid: string;
		object_name?: string;
		/** the parent list invalidation — after a rename-cure the rows must
		 *  re-read their truth, exactly like the explicit rescan gesture. */
		onChanged?: () => void;
	} = $props();

	const service = $derived(laneService(moduleName));

	type ScanEvent = {
		layer: string;
		result: string;
		engine: string;
		signature_version: string | null;
		detail: unknown;
		created_at: string;
	};
	type Security = {
		object_uuid: string;
		key: string;
		scan: {
			state: string | null;
			engine: string | null;
			scanned_at: string | null;
			events: ScanEvent[];
		};
		versions: {
			count: number;
			rows: Array<{ version_seq: number; size_bytes: number; scan_state: string; created_at: string }>;
		};
		retention: {
			retention_until: string | null;
			retention_mode: string | null;
			legal_hold: boolean;
			policy: { shape: string; keep_versions: number | null; keep_interval: string | null } | null;
		};
		access: { visibility: string | null; grants_count: number };
		quarantine: { status: string; reason: string; engine: string | null; signature_version: string | null } | null;
	};

	let data = $state<Security | null>(null);
	let loadError = $state<string | null>(null);

	async function load() {
		// the sheet never hangs: any failure — transport, status, parse — lands
		// in loadError, because `void load()` can never surface a rejection.
		// Wire integers revive as BigInt through extjson — display numerics are
		// coerced Number() at this boundary (dottrina 2026-12-24), because the
		// render arithmetic is number-typed (misura 2027-01-01: il crash
		// "Cannot mix BigInt" che teneva il pannello su Caricamento eterno).
		try {
			const res = await apiFetch(`/svc/${service}/api/v1/actions/files_object_security`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: extJsonStringify({ object_uuid }),
			});
			if (!res.ok) {
				loadError = `files_object_security failed (${res.status})`;
				return;
			}
			const parsed = extJsonParse<Security>(await res.text());
			parsed.versions.rows = parsed.versions.rows.map((v) => ({
				...v,
				version_seq: Number(v.version_seq),
				size_bytes: Number(v.size_bytes),
			}));
			if (parsed.retention.policy?.keep_versions != null) {
				parsed.retention.policy.keep_versions = Number(parsed.retention.policy.keep_versions);
			}
			data = parsed;
		} catch (e) {
			loadError = `files_object_security — ${e instanceof Error ? e.message : 'load failed'}`;
		}
	}

	$effect(() => {
		void load();
	});

	function formatWhen(iso: string | null): string {
		if (!iso) return '—';
		const d = new Date(iso);
		return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
	}

	const stateKey = $derived(data?.scan.state ?? 'pending');
	// the canonical security-state anatomy — the SAME mapping the row badge
	// carries (avalon fileSecurityBadge): never a hand-rolled divergent copy.
	// invalid is the ban shield in red exactly like in the row, filled anatomy.
	const stateIcon = $derived(
		stateKey === 'clean'
			? { name: 'shield-check', cls: 'text-emerald-500' }
			: stateKey === 'infected'
				? { name: 'shield-x', cls: 'text-red-500' }
				: stateKey === 'invalid'
					? { name: 'shield-ban', cls: 'text-red-500' }
					: stateKey === 'error'
						? { name: 'shield-question-mark', cls: 'text-zinc-400' }
						: { name: 'shield-ellipsis', cls: 'text-amber-500' },
	);

	// the layer labels ride the same server-seeded vocabulary — the sheet
	// never authors its own words for machine facts
	function layerLabelKey(layer: string): string {
		return `avalon.files.security.layer.${layer}`;
	}

	// the conviction reason is the SAME humanized composition as the row
	// tooltip — facts carried by the scan-event detail, words from the seeded
	// vocabulary; the raw machine message survives only when no class exists.
	type ScanDetail = { invalid_class?: string; claimed_format?: string; detected_format?: string };
	const conviction = $derived.by(() => {
		const ev = data?.scan.events
			.filter((e) => e.result === 'invalid')
			.map((e) => e.detail as ScanDetail)
			.find((d) => d?.invalid_class);
		if (!ev?.invalid_class) return null;
		return {
			key: `avalon.files.invalid_reason.${ev.invalid_class}`,
			params: {
				claimed: ev.claimed_format ? $t(`avalon.files.format.${ev.claimed_format}`) : '',
				detected: ev.detected_format ? $t(`avalon.files.format.${ev.detected_format}`) : '',
			},
		};
	});

	// the mismatch cure — ordine verbatim utente 2027-01-01 notte: "se è un
	// mismatch basta fare il rename... attenzione il rename non è valido sempre
	// ma solo per lo scan error MISMATCH che appunto necessita della cura".
	// The cure CTA exists ONLY on mime_mismatch convictions; it opens the
	// rename dialog with the honest extension preselected; on success the
	// rescan fires by itself and the sheet re-reads its own truth — the
	// outcome of the re-examination IS the sheet content.
	let rename_open = $state(false);
	const cureDetectedFormat = $derived.by(() => {
		const ev = data?.scan.events
			.filter((e) => e.result === 'invalid')
			.map((e) => e.detail as ScanDetail)
			.find((d) => d?.invalid_class === 'mime_mismatch');
		return ev?.detected_format ?? null;
	});
	const curable = $derived(cureDetectedFormat != null);
	async function confirmCureRename(new_name: string): Promise<{ ok: boolean; error_key?: string }> {
		const res = await apiFetch(`/svc/${service}/api/v1/actions/files_rename/${object_uuid}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: extJsonStringify({ new_name }),
		});
		if (!res.ok) return { ok: false, error_key: 'avalon.files.rename_collision' };
		// rescan by itself — the cured file re-proves its honesty with zero
		// further gestures; then the sheet re-reads and the list re-reads.
		await apiFetch(`/svc/${service}/api/v1/actions/files_rescan`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: extJsonStringify({ object_uuids: [object_uuid] }),
		});
		void load();
		onChanged?.();
		return { ok: true };
	}
</script>

<div class="flex h-full flex-col gap-4 overflow-y-auto p-4" data-testid="explorer-security-sheet">
	{#if loadError}
		<div class="text-sm text-red-500">{loadError}</div>
	{:else if !data}
		<div class="text-sm text-muted-foreground">{$t('app.common.loading')}</div>
	{:else}
		<!-- headline: the file identity + its scan state badge -->
		<div class="flex items-center gap-2">
			<DynamicIcon name={stateIcon.name} size={22} filled class={stateIcon.cls} />
			<div class="min-w-0">
				<div class="truncate text-sm font-semibold">{object_name ?? data.key}</div>
				<div class="text-xs text-muted-foreground">
					{$t(`avalon.files.scan_state.${stateKey}`)}
					{#if data.scan.scanned_at}
						· {formatWhen(data.scan.scanned_at)}
					{/if}
				</div>
			</div>
		</div>

		<!-- scansione — every layer event as recorded, oldest first -->
		<section>
			<h3 class="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{$t('avalon.files.security.scan_section')}</h3>
			{#if data.scan.events.length === 0}
				<div class="text-sm text-muted-foreground">{$t('avalon.files.security.no_scan_events')}</div>
			{:else}
				<div class="flex flex-col gap-1.5">
					{#each data.scan.events as ev, i (i)}
						<div class="rounded-md border px-2.5 py-1.5 text-xs">
							<div class="flex items-center justify-between gap-2">
								<span class="font-medium">{$t(layerLabelKey(ev.layer))}</span>
								<span class={ev.result === 'clean' ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
									{$t(`avalon.files.security.result.${ev.result}`)}
								</span>
							</div>
							<div class="mt-0.5 text-muted-foreground">
								{ev.engine}{#if ev.signature_version} · {ev.signature_version}{/if} · {formatWhen(ev.created_at)}
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</section>

		<!-- copie e versioni — how many copies exist, what they weigh -->
		<section>
			<h3 class="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{$t('avalon.files.security.versions_section')}</h3>
			<div class="text-sm">
				{$t('avalon.files.security.copies_count')}: <span class="font-medium tabular-nums">{data.versions.count}</span>
			</div>
			<div class="mt-1 flex flex-col gap-1">
				{#each data.versions.rows as v (v.version_seq)}
					<div class="flex items-center justify-between rounded border px-2.5 py-1 text-xs">
						<span class="tabular-nums">v{v.version_seq}</span>
						<span class="text-muted-foreground">{formatBytes(v.size_bytes)} · {formatWhen(v.created_at)}</span>
						<span class="text-muted-foreground">{$t(`avalon.files.scan_state.${v.scan_state}`)}</span>
					</div>
				{/each}
			</div>
		</section>

		<!-- cura — the resolution action exists ONLY for the mismatch
		     conviction (never a general rename affordance here): one primary
		     button, the dialog carries the honest extension preselected. -->
		{#if curable}
			<section data-testid="security-cure-section">
				<Button data-testid="security-cure-rename" onclick={() => { rename_open = true; }}>
					{$t('avalon.files.rename_cure_cta')}
				</Button>
			</section>
		{/if}

		<!-- conservazione — retention state as governed -->
		<section>
			<h3 class="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{$t('avalon.files.security.retention_section')}</h3>
			<div class="flex flex-col gap-1 text-sm">
				<div class="flex justify-between">
					<span class="text-muted-foreground">{$t('avalon.files.security.retention_until')}</span>
					<span>{data.retention.retention_until ? formatWhen(data.retention.retention_until) : $t('avalon.files.security.none')}</span>
				</div>
				<div class="flex justify-between">
					<span class="text-muted-foreground">{$t('avalon.files.security.legal_hold')}</span>
					<span>{data.retention.legal_hold ? $t('avalon.files.security.yes') : $t('avalon.files.security.no')}</span>
				</div>
				{#if data.retention.policy}
					<div class="flex justify-between">
						<span class="text-muted-foreground">{$t('avalon.files.security.retention_policy')}</span>
						<span>{data.retention.policy.shape}{#if data.retention.policy.keep_versions} · {data.retention.policy.keep_versions}{/if}</span>
					</div>
				{/if}
			</div>
		</section>

		<!-- accesso — visibility + live grants count -->
		<section>
			<h3 class="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{$t('avalon.files.security.access_section')}</h3>
			<div class="flex flex-col gap-1 text-sm">
				<div class="flex justify-between">
					<span class="text-muted-foreground">{$t('avalon.files.security.visibility')}</span>
					<span>{data.access.visibility ? $t(`avalon.files.visibility.${data.access.visibility}`) : '—'}</span>
				</div>
				<div class="flex justify-between">
					<span class="text-muted-foreground">{$t('avalon.files.security.grants_count')}</span>
					<span class="tabular-nums">{data.access.grants_count}</span>
				</div>
			</div>
		</section>

		<!-- quarantena — only when a case exists -->
		{#if data.quarantine}
			<section>
				<h3 class="mb-1.5 text-xs font-semibold uppercase tracking-wide text-red-500">{$t('avalon.files.security.quarantine_section')}</h3>
				<div class="rounded-md border border-red-500/40 bg-red-500/5 px-2.5 py-1.5 text-xs">
					<div class="flex justify-between">
						<span class="text-muted-foreground">{$t('avalon.files.security.quarantine_status')}</span>
						<span class="font-medium text-red-600 dark:text-red-400">{$t(`avalon.files.security.quarantine.${data.quarantine.status}`)}</span>
					</div>
					{#if conviction}
						<div class="mt-0.5 text-sm">{$t(conviction.key, conviction.params)}</div>
						<div class="mt-0.5 text-xs text-muted-foreground">{data.quarantine.reason}</div>
					{:else}
						<div class="mt-0.5 text-muted-foreground">{data.quarantine.reason}</div>
					{/if}
				</div>
			</section>
		{/if}
	{/if}
</div>

{#if rename_open}
	<ExplorerRenameDialog
		bind:open={rename_open}
		object_name={object_name ?? data?.key ?? ''}
		object_uuid={object_uuid}
		service={moduleName}
		cure_detected_format={cureDetectedFormat}
		onConfirm={confirmCureRename}
		onOpenChange={(o) => { rename_open = o; }}
	/>
{/if}
