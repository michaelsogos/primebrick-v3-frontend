<script lang="ts">
	/**
	 * ExplorerUploadPanel — the launcher bar at the bottom of the tree pane
	 * (R7.2 E5, ratified placement: the Epic/UBI/EA-games launcher pattern —
	 * one byte-weighted total bar, completion ratio, click expands the
	 * per-file rows UPWARD inside the same pane).
	 *
	 * Honesty contract: the bar is byte-weighted, never count-based — five
	 * small files and one big one read exactly what they cost. Completed
	 * rows celebrate and leave; errors NEVER vanish on their own.
	 */
	import { DynamicIcon } from '@primebrick/ui';
	import { t } from '$lib/i18n';
	import type { useUploadQueue } from './useUploadQueue.svelte';

	let {
		queue,
	}: {
		queue: ReturnType<typeof useUploadQueue>;
	} = $props();

	let expanded = $state(false);

	function formatBytes(bytes: number): string {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
		return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	}

	function formatEta(seconds: number | null): string {
		if (seconds == null || !Number.isFinite(seconds)) return '';
		if (seconds < 60) return `${Math.ceil(seconds)} s`;
		return `${Math.floor(seconds / 60)} min ${Math.ceil(seconds % 60)} s`;
	}

	function itemPercent(item: { size_bytes: number; bytes_sent: number }): number {
		if (item.size_bytes <= 0) return 100;
		return Math.round(Math.min(1, item.bytes_sent / item.size_bytes) * 100);
	}

	const hasErrors = $derived(queue.items.some((i) => i.status === 'error'));
	const allDone = $derived(queue.items.length > 0 && queue.items.every((i) => i.status === 'done'));

	// the celebration then the vanish: when everything completes cleanly the
	// panel lingers a breath, then the done rows leave — errors pin it open
	$effect(() => {
		if (allDone && !hasErrors) {
			const timer = setTimeout(() => {
				queue.dismissSettled();
				expanded = false;
			}, 2200);
			return () => clearTimeout(timer);
		}
	});
</script>

{#if queue.totals.visible}
	<div class="shrink-0 border-t bg-background/95" data-testid="explorer-upload-panel">
		<!-- the collapsed launcher row — always visible while the panel lives;
		     clicking anywhere on it toggles the per-file expansion -->
		<button
			type="button"
			class="flex w-full flex-col gap-1 px-3 py-2 text-left hover:bg-muted/40"
			onclick={() => (expanded = !expanded)}
			aria-expanded={expanded}
		>
			<div class="flex items-center justify-between gap-2 text-xs">
				<span class="flex items-center gap-1.5 font-medium">
					<DynamicIcon name={allDone ? 'circle-check' : hasErrors ? 'circle-exclamation-point' : 'upload'} size={14} />
					{#if allDone}
						{$t('avalon.files.upload.state.done')}
					{:else}
						{$t('avalon.files.upload.panel_title')}
					{/if}
				</span>
				<span class="text-muted-foreground tabular-nums">
					{queue.totals.done_count}/{queue.totals.total_count}
				</span>
			</div>
			<div class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
				<div
					class="h-full rounded-full transition-all duration-300 {hasErrors ? 'bg-red-500' : allDone ? 'bg-emerald-500' : 'bg-primary'}"
					style="width: {queue.totals.percent}%"
				></div>
			</div>
			<div class="flex items-center justify-between text-[11px] text-muted-foreground">
				<span>{formatBytes(queue.totals.sent_bytes)} / {formatBytes(queue.totals.total_bytes)}</span>
				<span>
					{#if queue.totals.speed_bps > 0 && !allDone}
						{formatBytes(Math.round(queue.totals.speed_bps))}/s
						{#if queue.totals.eta_seconds != null}
							· ~{formatEta(queue.totals.eta_seconds)}
						{/if}
					{/if}
				</span>
			</div>
		</button>

		{#if expanded}
			<div class="max-h-56 overflow-y-auto border-t px-2 py-1" data-testid="explorer-upload-panel-files">
				{#each queue.items as item (item.id)}
					<div class="flex items-center gap-2 rounded px-1 py-1 text-xs" data-testid="explorer-upload-file-{item.name}">
						<span class="shrink-0">
							{#if item.status === 'done' && item.scan_state === 'invalid'}
								<DynamicIcon name="shield-ban" size={13} class="text-red-500" />
							{:else if item.status === 'done'}
								<DynamicIcon name="circle-check" size={13} class="text-emerald-500" />
							{:else if item.status === 'error'}
								<DynamicIcon name="circle-exclamation-point" size={13} class="text-red-500" />
							{:else if item.status === 'cancelled'}
								<DynamicIcon name="circle-x" size={13} class="text-muted-foreground" />
							{:else}
								<DynamicIcon name="loader-circle" size={13} class="animate-spin text-primary" />
							{/if}
						</span>
						<div class="min-w-0 flex-1">
							<div class="flex items-center justify-between gap-2">
								<span class="truncate">{item.name}</span>
								<span class="shrink-0 text-muted-foreground tabular-nums">{itemPercent(item)}%</span>
							</div>
							<div class="mt-0.5 h-1 w-full overflow-hidden rounded-full bg-muted">
								<div
									class="h-full rounded-full {item.status === 'error' || (item.status === 'done' && item.scan_state === 'invalid') ? 'bg-red-500' : item.status === 'done' ? 'bg-emerald-500' : 'bg-primary'}"
									style="width: {itemPercent(item)}%"
								></div>
							</div>
							{#if item.status === 'error'}
								<div class="mt-0.5 text-[11px] text-red-500">{$t('avalon.files.upload.state.error')}</div>
							{:else if item.status === 'done' && item.scan_state === 'invalid'}
								<!-- the conviction feedback (D1/D3): immediate, explicit, in the upload
								     queue itself — the file never appeared clean even for a heartbeat -->
								<div class="mt-0.5 text-[11px] text-red-500" data-testid="upload-invalid-feedback">{$t('avalon.files.upload.state.invalid')}</div>
							{/if}
						</div>
						<span class="flex shrink-0 items-center gap-1">
							{#if item.status === 'uploading' || item.status === 'queued' || item.status === 'completing'}
								<button
									type="button"
									class="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
									title={$t('avalon.files.upload.cancel')}
									onclick={(e) => {
										e.stopPropagation();
										queue.cancel(item.id);
									}}
								>
									<DynamicIcon name="x" size={12} />
								</button>
							{:else}
								<button
									type="button"
									class="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
									title={$t('avalon.files.upload.dismiss')}
									onclick={(e) => {
										e.stopPropagation();
										queue.dismiss(item.id);
									}}
								>
									<DynamicIcon name="x" size={12} />
								</button>
							{/if}
						</span>
					</div>
				{/each}
			</div>
		{/if}
	</div>
{/if}
