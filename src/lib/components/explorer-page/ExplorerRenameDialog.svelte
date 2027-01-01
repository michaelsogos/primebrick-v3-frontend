<script lang="ts">
	/**
	 * ExplorerRenameDialog — the rename dialog, design ratificato verbatim
	 * utente 2027-01-01 notte: "il rename deve essere una dialog, deve
	 * funzionare come un RPC. La dialog deve mostrare una parte di input per
	 * il file name e una parte per l'estensione. Attenzione ai casi strani
	 * tipo .gitignore — è tutto file name senza estensione. I file senza
	 * estensione sono accettati. L'estensione deve essere una combo select
	 * con l'opzione di creare l'estensione che vogliamo — altrimenti tra
	 * quelle riconosciute (canon MIME mapping + icona). Il rename per curare
	 * è semplicemente selezionare l'estensione corretta. Nel caso di mismatch
	 * il rename presenta automaticamente la selezione corretta con un hint —
	 * riconosciuto come un PDF, suggerisci quello" (MAI gergo magic bytes).
	 *
	 * Anatomy (wave B2, ordine verbatim utente: "le 2 input unite come il
	 * SEARCH INPUT e la cta ALL FIELDS nella ELT toolbar"): ONE InputGroup
	 * chrome carries the filename input with the extension ComboSelect as
	 * its embedded trailing element — the ELT search+scope composition. The
	 * extension dot is never the user's typing problem. Split rule: the
	 * LAST dot splits name/extension, EXCEPT a leading dot with nothing
	 * before it (dotfiles: `.gitignore` is all filename, zero extension).
	 * Extensionless files are legitimate — the empty extension is a first-
	 * class option. The combo carries the recognized extensions (the canon
	 * scan format-validation vocabulary, format-validation.ts EXTENSION_FAMILY)
	 * with their bootstrap filetype icons, and free creation onEnter.
	 *
	 * The cure composition is DATA-DRIVEN (wave B2, ordine verbatim: "se il
	 * dato di BLOCCO FILE dice type mismatch, suggerisci il corretto
	 * EXTENSION con la hint del perché"): the explicit `cure_detected_format`
	 * prop is the sheet fast-path; absent it, the dialog probes the file's
	 * block data by itself (files_object_security — the sheet's own read
	 * model) so the row-menu entry shows the same truth. The dialog then
	 * preselects the extension the detected format implies and shows the
	 * human hint — "riconosciuto come PDF/testo", never the machine key,
	 * never the words magic/bytes. A probe arriving late NEVER overrides an
	 * extension the user already chose deliberately (ext_touched).
	 */
	import { t } from '$lib/i18n';
	import { Dialog, BorderedDialog, Button, ComboSelect, InputGroup, DynamicIcon } from '@primebrick/ui';
	import { apiFetch, laneService } from '$lib/api';
	import { extJsonParse, extJsonStringify } from '$lib/api-ext';

	/** The recognized extensions — derived from the scan canon vocabulary
	 *  (avalon format-validation.ts EXTENSION_FAMILY: the extensions the
	 *  platform probes) with the bootstrap filetype icon per extension —
	 *  the same icon family the type column carries. `ext` lowercase never
	 *  dotted; `format` is the canon format family the extension implies —
	 *  the rename-cure preselection keys on it. */
	const RECOGNIZED: { ext: string; format: string; icon: string }[] = [
		{ ext: 'pdf', format: 'pdf', icon: 'bi:filetype-pdf' },
		{ ext: 'txt', format: 'text', icon: 'bi:filetype-txt' },
		{ ext: 'md', format: 'text', icon: 'bi:filetype-md' },
		{ ext: 'csv', format: 'text', icon: 'bi:filetype-csv' },
		{ ext: 'json', format: 'text', icon: 'bi:filetype-json' },
		{ ext: 'xml', format: 'text', icon: 'bi:filetype-xml' },
		{ ext: 'svg', format: 'text', icon: 'bi:filetype-svg' },
		{ ext: 'log', format: 'text', icon: 'bi:filetype-txt' },
		{ ext: 'png', format: 'png', icon: 'bi:filetype-png' },
		{ ext: 'jpg', format: 'jpeg', icon: 'bi:filetype-jpg' },
		{ ext: 'jpeg', format: 'jpeg', icon: 'bi:filetype-jpg' },
		{ ext: 'gif', format: 'gif', icon: 'bi:filetype-gif' },
		{ ext: 'webp', format: 'webp', icon: 'bi:file-earmark-image' },
		{ ext: 'docx', format: 'ooxml_word', icon: 'bi:filetype-docx' },
		{ ext: 'xlsx', format: 'ooxml_sheet', icon: 'bi:filetype-xlsx' },
		{ ext: 'pptx', format: 'ooxml_pres', icon: 'bi:filetype-pptx' },
		{ ext: 'odt', format: 'odf_text', icon: 'bi:file-earmark-word' },
		{ ext: 'ods', format: 'odf_sheet', icon: 'bi:file-earmark-excel' },
		{ ext: 'odp', format: 'odf_pres', icon: 'bi:file-earmark-ppt' },
		{ ext: 'zip', format: 'zip', icon: 'bi:file-earmark-zip' },
		{ ext: '7z', format: '7z', icon: 'bi:file-earmark-zip' },
		{ ext: 'mp4', format: 'mp4', icon: 'bi:filetype-mp4' },
		{ ext: 'mov', format: 'mp4', icon: 'bi:filetype-mov' },
	];

	/** The canon scan format family → the extension that claims it. The
	 *  cure preselection: detected format `ooxml_sheet` means the file IS a
	 *  spreadsheet — the extension that tells the truth is `xlsx`. */
	const FORMAT_EXTENSION: Record<string, string> = {
		pdf: 'pdf',
		png: 'png',
		jpeg: 'jpg',
		gif: 'gif',
		webp: 'webp',
		zip: 'zip',
		'ooxml-word': 'docx',
		'ooxml-sheet': 'xlsx',
		'ooxml-pres': 'pptx',
		'odf-text': 'odt',
		'odf-sheet': 'ods',
		'odf-pres': 'odp',
		'7z': '7z',
		mp4: 'mp4',
		text: 'txt',
	};

	interface Props {
		open: boolean;
		object_name: string;
		/** the assembled rename invocation — receives the final wire name. */
		onConfirm: (new_name: string) => Promise<{ ok: boolean; error_key?: string }>;
		onOpenChange: (open: boolean) => void;
		/** cure composition — the detected canon format family (scan detail
		 *  `detected_format`, hyphenated scan vocabulary). Present = the
		 *  dialog is curing a mismatch: preselect + human hint. When absent
		 *  the dialog probes the file's block data by itself (object_uuid +
		 *  service required) — the mismatch truth belongs to the FILE, never
		 *  to the entry point (ordine verbatim utente 2027-01-01 notte: "se
		 *  il dato di BLOCCO FILE dice type mismatch, suggerisci il corretto
		 *  EXTENSION con la hint del perché"). */
		cure_detected_format?: string | null;
		/** the file identity for the self-probe — the same read-model the
		 *  security sheet consumes (files_object_security). */
		object_uuid?: string;
		service?: string;
	}

	let { open = $bindable(), object_name, onConfirm, onOpenChange, cure_detected_format = null, object_uuid, service }: Props = $props();

	let filename = $state('');
	let extension = $state('');
	let busy = $state(false);
	let error_key = $state<string | null>(null);
	/** the self-probed mismatch truth — arrives async after open when the
	 *  caller carries no explicit cure (the row-menu path). */
	let probed_format = $state<string | null>(null);
	/** the user's own hand on the extension control — a probe arriving late
	 *  NEVER overrides a deliberate human choice. */
	let ext_touched = $state(false);

	/** the effective cure truth — the explicit prop wins (the sheet fast
	 *  path), the self-probe covers every other entry point. */
	const effective_cure = $derived(cure_detected_format ?? probed_format);

	/** The split law — last dot separates, EXCEPT the leading dot of a
	 *  dotfile with nothing before it: `.gitignore` is ALL filename. */
	function splitName(full: string): { base: string; ext: string } {
		const dot = full.lastIndexOf('.');
		if (dot <= 0) return { base: full, ext: '' };
		if (dot === full.length - 1) return { base: full.slice(0, -1), ext: '' };
		return { base: full.slice(0, dot), ext: full.slice(dot + 1).toLowerCase() };
	}

	/** the honest extension a detected format implies — the scan vocabulary
	 *  arrives hyphenated or underscored, the map keys are hyphenated. */
	function honestExtension(format: string | null): string | null {
		if (!format) return null;
		return FORMAT_EXTENSION[format] ?? FORMAT_EXTENSION[format.replace(/_/g, '-')] ?? null;
	}

	/** the self-probe — the SAME read-model the security sheet consumes
	 *  (files_object_security). The mismatch derivation mirrors the sheet
	 *  verbatim: invalid events carrying invalid_class mime_mismatch, the
	 *  detected_format is the truth the scanner measured. */
	async function probeMismatch(uuid: string, svc: string) {
		try {
			const res = await apiFetch(`/svc/${laneService(svc)}/api/v1/actions/files_object_security`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: extJsonStringify({ object_uuid: uuid }),
			});
			if (!res.ok) return;
			const parsed = extJsonParse<{ scan?: { events?: Array<{ result: string; detail: unknown }> } }>(await res.text());
			const ev = (parsed.scan?.events ?? [])
				.filter((e) => e.result === 'invalid')
				.map((e) => e.detail as { invalid_class?: string; detected_format?: string })
				.find((d) => d?.invalid_class === 'mime_mismatch');
			if (!ev?.detected_format) return;
			probed_format = ev.detected_format;
			// late preselection — NEVER over a deliberate human choice.
			if (!ext_touched) {
				const honest = honestExtension(probed_format);
				const current = extension.trim().replace(/^\.+/, '').toLowerCase();
				if (honest && honest !== current) extension = honest;
			}
		} catch {
			// probe failure is silent — the rename works without the cure
			// hint; the security sheet remains the diagnostic surface.
		}
	}

	$effect(() => {
		if (!open) return;
		const parts = splitName(object_name ?? '');
		filename = parts.base;
		extension = parts.ext;
		error_key = null;
		busy = false;
		probed_format = null;
		ext_touched = false;
		// cure preselection — the detected truth overrides the extension half
		// only when the current extension is NOT already the honest one:
		// renaming `scansione.pdf` (which is really text) preselects `txt`.
		if (cure_detected_format) {
			const honest = honestExtension(cure_detected_format);
			if (honest && honest !== parts.ext) extension = honest;
		} else if (object_uuid && service) {
			void probeMismatch(object_uuid, service);
		}
	});

	const comboOptions = $derived(
		RECOGNIZED.map((r) => ({ value: r.ext, label: '.' + r.ext, icon: r.icon })),
	);

	const assembled = $derived(() => {
		const base = filename.trim();
		const ext = extension.trim().replace(/^\.+/, '').toLowerCase();
		return ext ? `${base}.${ext}` : base;
	});

	const cureHintVisible = $derived(!!effective_cure);

	async function confirm() {
		if (busy) return;
		const name = assembled();
		if (!name.trim()) return;
		busy = true;
		error_key = null;
		try {
			const r = await onConfirm(name);
			if (r.ok) {
				onOpenChange(false);
			} else {
				error_key = r.error_key ?? 'avalon.files.rename_collision';
			}
		} finally {
			busy = false;
		}
	}
</script>

<BorderedDialog bind:open {onOpenChange} class="sm:max-w-md" showCloseButton={false}>
	<Dialog.Header class="pb-4">
		<Dialog.Title>{$t('avalon.files.rename_dialog_title')}</Dialog.Title>
	</Dialog.Header>
	<div class="flex flex-col gap-4" data-testid="explorer-rename-dialog">
		{#if cureHintVisible}
			<!-- the cure hint — the human truth of the detection: "recognized as
			     PDF/text", translated, never the machine key, never magic bytes. -->
			<div class="flex items-start gap-2 rounded-md border border-amber-300/60 bg-amber-50/60 px-3 py-2 text-sm dark:border-amber-500/30 dark:bg-amber-950/30" data-testid="rename-cure-hint">
				<DynamicIcon name="shield-question-mark" size={16} class="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
				<span>
					{$t('avalon.files.rename_cure_hint', {
						format: $t(`avalon.files.format.${(effective_cure ?? '').replace(/-/g, '_')}`, {}),
					})}
				</span>
			</div>
		{/if}

		<!-- the united anatomy — ordine verbatim utente 2027-01-01 notte:
		     "le 2 input unite come il SEARCH INPUT e la cta ALL FIELDS nella
		     ELT toolbar". ONE input-group chrome carries the filename input
		     and the extension selector as its embedded trailing element —
		     the same composition the ELT search+scope CTA ratified. -->
		<div class="flex flex-col gap-1.5">
			<span class="text-xs font-medium text-muted-foreground">{$t('avalon.files.rename_filename_label')}</span>
			<InputGroup.Root>
				<InputGroup.Input bind:value={filename} data-testid="rename-filename-input" disabled={busy} />
				<ComboSelect
					variant="embedded"
					mode="single"
					value={extension}
					onChange={(v) => { ext_touched = true; extension = Array.isArray(v) ? (v[0] ?? '') : v; }}
					options={comboOptions}
					valueField="value"
					labelField="label"
					iconField="icon"
					searchable={true}
					placeholder={$t('avalon.files.rename_no_extension')}
					aria-label={$t('avalon.files.rename_extension_label')}
					onCreate={(term) => { ext_touched = true; extension = term.trim().replace(/^\.+/, '').toLowerCase(); }}
				/>
			</InputGroup.Root>
		</div>

		{#if error_key}
			<div class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="rename-error">
				{$t(error_key)}
			</div>
		{/if}
	</div>
	<Dialog.Footer class="gap-2 sm:space-x-0 flex-col sm:flex-row">
		<Button variant="secondary-outline" onclick={() => onOpenChange(false)} disabled={busy} data-testid="rename-cancel">
			{$t('app.common.cancel')}
		</Button>
		<Button onclick={confirm} disabled={busy || !assembled().trim()} data-testid="rename-confirm">
			{$t('avalon.files.rename')}
		</Button>
	</Dialog.Footer>
</BorderedDialog>
