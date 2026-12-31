<script lang="ts">
	/**
	 * ExplorerPreviewSheet — the read-only file preview surface (ratifiche
	 * 2026-12-31: js-only viewers, OpenXML+OpenDocument only, binary formats
	 * never render, CSV is a TABLE never text, right sheet 960px/full-width).
	 *
	 * THE BYTE CONTRACT: the preview is an owner-scoped read exactly like the
	 * download — files_preview_init mints the same single-use short-lived
	 * ticket, the bytes ride the same download_object serving with the same
	 * scan-clean fail-closed gate underneath. Never a bypass, never a second
	 * serving path. The ticket is consumed ONCE by the preview itself; the
	 * download gesture in the header mints a fresh one on click.
	 *
	 * THE DISPATCH (mime-driven, honest fallbacks):
	 *  - pdf          → iframe native viewer, the ONLY consumer of
	 *                   disposition=inline (browser-sandboxed by construction)
	 *  - raster/svg   → <img> (svg through img is scriptless per browser law)
	 *  - video/audio  → native elements with controls
	 *  - text/code    → escaped <pre>, never innerHTML
	 *  - csv          → papaparse → minimal html TABLE ("è tabella!" ratifica)
	 *  - docx/xlsx/pptx + odt/ods/odp → @silurus/ooxml WASM viewers (MIT,
	 *                   rust parsers compiled to wasm, read-only by design)
	 *  - everything else → honest unsupported surface + download gesture
	 */
	import { onDestroy } from 'svelte';
	import { apiFetch, laneService } from '$lib/api';
	import { extJsonParse, extJsonStringify } from '$lib/api-ext';
	import { t } from '$lib/i18n';
	import { DynamicIcon } from '@primebrick/ui';
	import Papa from 'papaparse';
	import { createLogger } from '$lib/observability/logger';

	const logger = createLogger('explorer-preview');

	let {
		service: moduleName,
		object_uuid,
		object_name,
		mime,
	}: {
		service: string;
		object_uuid: string;
		object_name?: string;
		mime?: string | null;
	} = $props();

	const service = $derived(laneService(moduleName));

	type PreviewKind =
		| 'pdf'
		| 'image'
		| 'video'
		| 'audio'
		| 'csv'
		| 'docx'
		| 'xlsx'
		| 'pptx'
		| 'text'
		| 'unsupported';

	const OFFICE_MIMES: Record<string, 'docx' | 'xlsx' | 'pptx'> = {
		'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
		'application/vnd.oasis.opendocument.text': 'docx',
		'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
		'application/vnd.oasis.opendocument.spreadsheet': 'xlsx',
		'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
		'application/vnd.oasis.opendocument.presentation': 'pptx',
	};
	// extension → office family — the server-side mime sniffer reclassifies
	// every OOXML/ODF container as application/zip (measured 2026-12-31: a
	// docx IS a zip archive, magic-byte sniffing cannot see deeper). The
	// dispatch therefore resolves the family from the file extension when
	// the mime is a bare container type. Read-only rendering: a renamed
	// plain zip simply fails to parse and degrades to the honest error state.
	const OFFICE_EXTS: Record<string, 'docx' | 'xlsx' | 'pptx'> = {
		docx: 'docx',
		odt: 'docx',
		xlsx: 'xlsx',
		ods: 'xlsx',
		pptx: 'pptx',
		odp: 'pptx',
	};
	const CONTAINER_MIMES = new Set(['application/zip', 'application/x-zip-compressed', 'application/octet-stream']);
	const TEXT_MIMES = new Set([
		'application/json',
		'application/xml',
		'application/javascript',
		'application/x-yaml',
		'application/yaml',
		'application/toml',
		'application/sql',
		'image/svg+xml;variant=text',
	]);

	function kindOf(m: string | null | undefined, fileName: string | null | undefined): PreviewKind {
		const base = (m ?? '').split(';')[0].trim().toLowerCase();
		const ext = (fileName ?? '').split('.').pop()?.toLowerCase() ?? '';
		if (!m || CONTAINER_MIMES.has(base)) {
			// container/unknown mime — the extension is the only honest signal
			// left; office families resolve here, everything else stays binary.
			if (OFFICE_EXTS[ext]) return OFFICE_EXTS[ext];
			return 'unsupported';
		}
		if (base === 'application/pdf') return 'pdf';
		if (base === 'text/csv') return 'csv';
		if (OFFICE_MIMES[base]) return OFFICE_MIMES[base];
		if (base.startsWith('image/')) return 'image';
		if (base.startsWith('video/')) return 'video';
		if (base.startsWith('audio/')) return 'audio';
		if (base.startsWith('text/')) {
			// a csv sniffed as text/plain still renders as the ratified table
			// when the extension says so — "CSV non è testo!! è tabella"
			if (ext === 'csv') return 'csv';
			return 'text';
		}
		if (TEXT_MIMES.has(base)) return 'text';
		return 'unsupported';
	}

	const kind = $derived(kindOf(mime, object_name));

	let phase = $state<'loading' | 'ready' | 'error' | 'unsupported'>('loading');
	let ticketUrl = $state<string | null>(null);
	let textContent = $state<string | null>(null);
	let csvRows = $state<string[][]>([]);
	let csvTruncated = $state(false);
	let viewerEl = $state<HTMLElement | null>(null);

	// the live viewer instance — destroyed on unmount/file-change, never leaked
	let activeViewer: { destroy?: () => void } | null = null;

	async function mintTicket(): Promise<string | null> {
		const res = await apiFetch(`/svc/${service}/api/v1/actions/files_preview_init`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: extJsonStringify({ object_uuid }),
		});
		if (!res.ok) return null;
		const j = extJsonParse<{ download_url?: string }>(await res.text());
		return j?.download_url ?? null;
	}

	async function loadBytes(url: string): Promise<ArrayBuffer | null> {
		const res = await fetch(url);
		if (!res.ok) return null;
		return res.arrayBuffer();
	}

	async function bootOfficeViewer(family: 'docx' | 'xlsx' | 'pptx', bytes: ArrayBuffer) {
		// dynamic import per family — the wasm payload loads only when a file
		// of that family is actually previewed, never in the explorer boot cost.
		// OpenDocument opt-in wiring (upstream experimental contract): the ODF
		// adapter is a SEPARATE package entry passed as a viewer-constructor
		// option — odt bytes ride the DOCX viewer, ods the XLSX one, odp the
		// PPTX one. The extension is the discriminator, exactly like upstream.
		const ext = (object_name ?? '').split('.').pop()?.toLowerCase() ?? '';
		if (family === 'docx') {
			const mod = await import('@silurus/ooxml/docx');
			const odfOpts = ext === 'odt' || ext === 'ott' ? { odt: (await import('@silurus/ooxml-opendocument/odt')).odt } : {};
			if (!viewerEl) throw new Error('viewer host missing');
			const v = new mod.DocxScrollViewer(viewerEl, odfOpts);
			activeViewer = v as never;
			await v.load(bytes);
		} else if (family === 'xlsx') {
			const mod = await import('@silurus/ooxml/xlsx');
			const odfOpts = ext === 'ods' || ext === 'ots' ? { ods: (await import('@silurus/ooxml-opendocument/ods')).ods } : {};
			if (!viewerEl) throw new Error('viewer host missing');
			const v = new mod.XlsxViewer(viewerEl, odfOpts);
			activeViewer = v as never;
			await v.load(bytes);
		} else {
			const mod = await import('@silurus/ooxml/pptx');
			const odfOpts = ext === 'odp' || ext === 'otp' ? { odp: (await import('@silurus/ooxml-opendocument/odp')).odp } : {};
			if (!viewerEl) throw new Error('viewer host missing');
			const v = new mod.PptxScrollViewer(viewerEl, odfOpts);
			activeViewer = v as never;
			await v.load(bytes);
		}
	}

	async function boot() {
		phase = 'loading';
		textContent = null;
		csvRows = [];
		csvTruncated = false;
		activeViewer?.destroy?.();
		activeViewer = null;

		if (kind === 'unsupported') {
			phase = 'unsupported';
			return;
		}
		const url = await mintTicket();
		if (!url) {
			phase = 'error';
			return;
		}
		ticketUrl = url;

		if (kind === 'pdf') {
			// the ONLY disposition=inline consumer — the browser's isolated pdf
			// viewer renders inside the iframe; everything else ignores the header
			ticketUrl = `${url}&disposition=inline`;
			phase = 'ready';
			return;
		}
		if (kind === 'image' || kind === 'video' || kind === 'audio') {
			// media elements consume the ticket URL directly — Content-Disposition
			// is a navigation-only header, subresource fetches ignore it by law
			phase = 'ready';
			return;
		}

		const bytes = await loadBytes(url);
		if (bytes === null) {
			phase = 'error';
			return;
		}
		if (kind === 'text') {
			textContent = new TextDecoder('utf-8').decode(bytes);
			phase = 'ready';
			return;
		}
		if (kind === 'csv') {
			const text = new TextDecoder('utf-8').decode(bytes);
			const parsed = Papa.parse<string[]>(text.trim(), { skipEmptyLines: true });
			const rows = parsed.data ?? [];
			const CAP = 500;
			csvTruncated = rows.length > CAP;
			csvRows = rows.slice(0, CAP);
			phase = 'ready';
			return;
		}
		// office families — the viewer host must be painted first (the canvas/
		// container is bound after the phase flips), so flip then boot on tick.
		phase = 'ready';
		await new Promise((r) => setTimeout(r, 0));
		try {
			await bootOfficeViewer(kind, bytes);
		} catch (err) {
			// developer-surface diagnostics through the sanctioned logger —
			// the user copy never carries technical detail (copy-tone doctrine).
			logger.warn('office viewer boot failed:', err);
			phase = 'error';
		}
	}

	$effect(() => {
		// re-boots on file swap — the sheet manager remounts per open by nonce,
		// but a same-mount prop change re-runs the byte pipeline honestly.
		if (!object_uuid) return;
		void boot();
	});

	onDestroy(() => {
		activeViewer?.destroy?.();
		activeViewer = null;
	});

	async function downloadFile() {
		const url = await mintTicket();
		if (!url) return;
		const a = document.createElement('a');
		a.href = url;
		a.download = object_name ?? 'download';
		document.body.appendChild(a);
		a.click();
		a.remove();
	}
</script>

<div class="flex h-full w-full min-h-0 flex-col bg-background" data-testid="file-preview-sheet">
	<div class="flex items-center gap-2 border-b border-border px-4 py-3">
		<DynamicIcon name="eye" class="size-4 shrink-0 text-muted-foreground" />
		<div class="min-w-0 flex-1">
			<div class="truncate text-sm font-semibold" title={object_name ?? ''}>{object_name ?? object_uuid}</div>
			{#if mime}
				<div class="truncate text-xs text-muted-foreground">{mime}</div>
			{/if}
		</div>
		<button
			type="button"
			data-testid="file-preview-download"
			class="flex items-center gap-1.5 rounded border px-2 py-1 text-xs hover:bg-muted"
			onclick={downloadFile}
		>
			<DynamicIcon name="download" class="size-3.5" />
			{$t('avalon.files.download')}
		</button>
	</div>

	<div class="relative min-h-0 flex-1 overflow-hidden">
		{#if phase === 'loading'}
			<div class="flex h-full items-center justify-center text-sm text-muted-foreground" data-testid="file-preview-loading">
				{$t('avalon.files.preview_loading')}
			</div>
		{:else if phase === 'error'}
			<div class="flex h-full flex-col items-center justify-center gap-2 px-6 text-center" data-testid="file-preview-error">
				<DynamicIcon name="triangle-alert" class="size-6 text-amber-500" />
				<div class="text-sm text-muted-foreground">{$t('avalon.files.preview_error')}</div>
			</div>
		{:else if phase === 'unsupported'}
			<div class="flex h-full flex-col items-center justify-center gap-2 px-6 text-center" data-testid="file-preview-unsupported">
				<DynamicIcon name="file-question-mark" class="size-6 text-muted-foreground" />
				<div class="text-sm text-muted-foreground">{$t('avalon.files.preview_unsupported')}</div>
			</div>
		{:else if kind === 'pdf' && ticketUrl}
			<iframe src={ticketUrl} class="h-full w-full border-0" title={object_name ?? 'pdf'} data-testid="file-preview-pdf-frame"></iframe>
		{:else if kind === 'image' && ticketUrl}
			<div class="flex h-full items-center justify-center overflow-auto p-4">
				<img src={ticketUrl} alt={object_name ?? ''} class="max-h-full max-w-full object-contain" data-testid="file-preview-image" />
			</div>
		{:else if kind === 'video' && ticketUrl}
			<div class="flex h-full items-center justify-center bg-black/90 p-2">
				<!-- read-only preview of user files: caption tracks are a content property, never a chrome obligation.
					-->
					<!-- svelte-ignore a11y_media_has_caption -->
				<video src={ticketUrl} controls class="max-h-full max-w-full" data-testid="file-preview-video"></video>
			</div>
		{:else if kind === 'audio' && ticketUrl}
			<div class="flex h-full items-center justify-center p-6">
				<audio src={ticketUrl} controls class="w-full" data-testid="file-preview-audio"></audio>
			</div>
		{:else if kind === 'text' && textContent !== null}
			<pre class="h-full overflow-auto p-4 font-mono text-xs whitespace-pre-wrap break-all" data-testid="file-preview-text">{textContent}</pre>
		{:else if kind === 'csv'}
			<div class="h-full overflow-auto" data-testid="file-preview-csv">
				<table class="w-full border-collapse text-xs">
					<thead class="sticky top-0 bg-muted">
						<tr>
							{#each csvRows[0] ?? [] as cell, ci (ci)}
								<th class="border-b border-border px-2 py-1.5 text-left font-semibold">{cell}</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each csvRows.slice(1) as row, ri (ri)}
							<tr class="odd:bg-muted/30">
								{#each row as cell, ci (ci)}
									<td class="border-b border-border/50 px-2 py-1">{cell}</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
				{#if csvTruncated}
					<div class="px-3 py-2 text-xs text-muted-foreground">{$t('avalon.files.preview_truncated')}</div>
				{/if}
			</div>
		{:else}
			<!-- office families — the silurus viewer owns this host; canvas-rendered,
			     read-only by upstream design, wasm parsers never touching the network -->
			<div class="h-full w-full overflow-hidden" bind:this={viewerEl} data-testid="file-preview-office"></div>
		{/if}
	</div>
</div>
