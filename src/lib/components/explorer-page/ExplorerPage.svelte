<script lang="ts">
	/**
	 * ExplorerPage — the `explorer` archetype mount (feature-drive-file-explorer).
	 * Host-rendered file explorer: lazy folder tree LEFT as filter-controller,
	 * file listing RIGHT as the current-folder view ("alla Windows Explorer",
	 * P2.2 ratified). Zero remote chunks — the ratified architecture: the host
	 * renders, the service (avalon) serves only the files_* RPC contract.
	 *
	 * Slice F (R8, 2026-12-30): the disk listing rides the canonical entity
	 * machine — the file entity first-class server-side (slice S), the fork dead.
	 */
	import { untrack } from 'svelte';
	import {
		TreeView,
		Input,
		SplitPaneView,
		FolderUserGradientIcon,
		FolderUsersGradientIcon,
		Divider,
		menuListHoverNeutral,
		menuListSelectedSurfaceDropdownClasses,
		toDisplayString,
	} from '@primebrick/ui';
	import { SvelteMap } from 'svelte/reactivity';
	import { apiFetch, laneService } from '$lib/api';
	import { extJsonParse, extJsonStringify } from '$lib/api-ext';
	import type { RFC7807Error } from '$lib/errors/rfc7807';
	import { pushNotification } from '$lib/errors/app-errors';
	import ExplorerRenameDialog from './ExplorerRenameDialog.svelte';
	import { t } from '$lib/i18n';
	import { page } from '$app/state';
	import type { CensusRoute } from '$lib/api';
	import ExplorerTreeBranch from './ExplorerTreeBranch.svelte';
	import ExplorerSharedFolder, { type SharedNode } from './ExplorerSharedFolder.svelte';
	import ExplorerFileTable, { type ExplorerFileRow } from './ExplorerFileTable.svelte';
	import ExplorerCanonicalTable from './ExplorerCanonicalTable.svelte';
	// the row gestures use only what both row shapes share (uuid/object_uuid/scan_state
	// arrive as Record unknowns, name is the one typed field) — the minimal contract
	// makes the handlers assignable to BOTH the canonical and the shared-mode table.
	type ExplorerActionRow = Record<string, unknown> & { name: string };
	import ShareDialog from './ShareDialog.svelte';
	import ExplorerBreadcrumb from './ExplorerBreadcrumb.svelte';
	import ExplorerUploadPanel from './ExplorerUploadPanel.svelte';
	import { useUploadQueue } from './useUploadQueue.svelte';
	import { openSheet } from '$lib/shell/sheets/sheet-manager.svelte';

	let { decl }: { decl: CensusRoute } = $props();

	// laneService: the single lane-aware interception (api.ts) — in a lane
	// vite boot every /svc construction for this module rides the lane
	// instance; absent the lane env it is the identity, byte-identical.
	const service = $derived(laneService(decl.module));

	type SharedItem = {
		kind: string;
		object_uuid?: string;
		namespace_uuid?: string;
		prefix?: string;
		key?: string;
		name: string;
		rights?: string[];
		via?: string;
	};

	// Deep-link entry state (T7 ratifica 2026-12-24): `?path=Downloads/foo.pdf`
	// lands the explorer in the file's own folder — one click from the
	// generation-log cell or the notification mail to the file view. A trailing
	// slash means the path IS the folder; otherwise the folder is the dirname.
	// One-time entry read by construction: the URL param seeds the initial
	// navigation state, then the tree owns it.
	const deep_link_path = page.url.searchParams.get('path');
	// R7.2 E6 — the navigation position persists in sessionStorage (per-tab,
	// exactly like every file manager): F5 never loses the folder again.
	// Precedence contract (ratified): the ?path= deep-link ALWAYS wins — it
	// is explicit intent and becomes the new persisted position; absent the
	// link the last position restores; a corrupt payload falls to the root
	// without ever breaking.
	const NAV_STORAGE_KEY = 'primebrick.explorer.nav';
	type PersistedNav = { mode: 'disk' | 'shared'; prefix: string; shared_filter?: SharedFilter };
	function restorePersistedNav(): PersistedNav | null {
		try {
			const raw = sessionStorage.getItem(NAV_STORAGE_KEY);
			if (!raw) return null;
			const parsed = extJsonParse<unknown>(raw) as Partial<PersistedNav> | null;
			if (!parsed || (parsed.mode !== 'disk' && parsed.mode !== 'shared') || typeof parsed.prefix !== 'string') return null;
			return { mode: parsed.mode, prefix: parsed.prefix, shared_filter: parsed.shared_filter };
		} catch {
			return null;
		}
	}
	const restored_nav = deep_link_path ? null : restorePersistedNav();
	let current_prefix = $state(
		deep_link_path
			? deep_link_path.endsWith('/')
				? deep_link_path
				: deep_link_path.includes('/')
					? deep_link_path.slice(0, deep_link_path.lastIndexOf('/') + 1)
					: ''
			: (restored_nav?.prefix ?? ''),
	);
	let refresh_token = $state(0);
	let new_folder_open = $state(false);
	let new_folder_name = $state('');
	// the delete confirm operates on the machine selection — one row from the
	// row menu or many from the bulk action (round-6: the machine owns selection)
	let file_input = $state<HTMLInputElement | null>(null);
	let share_target = $state<{ uuid: string; name: string } | null>(null);
	// the canonical table instance — upload bursts and share closure scatter
	// its refresh through the exported machine-shaped hook (slice F)
	let canonicalTable = $state<{ refresh: () => void } | null>(null);
	// nav mode: 'disk' is the personal tree browsing; 'shared' is the
	// "Condivisi con me" discovery read-model (S-SHARE Q2=A ratifica).
	let nav_mode = $state<'disk' | 'shared'>(restored_nav?.mode ?? 'disk');
	let shared_rows = $state<SharedItem[]>([]);
	// the two tree roots (P2.1 ratified: namespaces are DISKS at root level,
	// never the technical disk name) — personal open at first load exactly
	// like the root branch was always mounted before conformance.
	let personal_open = $state(true);
	let shared_open = $state(false);

	// the shared-section filter — the tree is only-folders by ratification
	// (2026-12-23: "nel tree appaiono SOLO LE CARTELLE"), so the shared root
	// and each shared folder are pure FILTERS over the discovery payload:
	// root = everything shared, folder = the inherited content of that grant
	type SharedFilter = { kind: 'root' } | { kind: 'folder'; namespace_uuid: string; prefix: string };
	let shared_filter = $state<SharedFilter>(restored_nav?.mode === 'shared' && restored_nav.shared_filter ? restored_nav.shared_filter : { kind: 'root' });

	// the SplitPaneView layout — the platform primitive (same engine as the
	// agentic page): tree starts at 300px (user ratification), clamped so it
	// can never vanish nor starve the listing; drag commits live in `sizes`
	const EXPLORER_SPECS = [
		{ min: 15, max: 50 },
		{ min: 45, max: 85 },
	];
	let split_sizes = $state([26, 74]);
	let page_el = $state<HTMLElement | null>(null);
	let width_initialized = false;

	// the tree rows wear the platform menu-row chrome (user ratification:
	// "primary border inset gradient selector used in menus and dropdowns" —
	// the verbatim tokens of menu-row-chrome.ts, zero invention): neutral
	// hover pill, selected = primary-gradient border surface, transparent
	// border at rest so selection never reflows the layout
	function rowChrome(selected: boolean): string {
		const base = `w-full px-2 py-1.5 text-sm rounded-md border border-transparent ${menuListHoverNeutral}`;
		return selected ? `${base} ${menuListSelectedSurfaceDropdownClasses}` : base;
	}

	// the SERVER-AUTHORED entity truth — the explorer consumes the meta
	// avalon serves for the file entity; no vocabulary is ever authored here
	let serverMeta = $state<Record<string, unknown> | null>(null);
	let serverMetaError = $state<string | null>(null);
	async function loadServerMeta() {
		const res = await apiFetch(`/svc/${service}/api/v1/entities/file/meta`);
		if (!res.ok) {
			serverMetaError = `meta load failed (${res.status})`;
			return;
		}
		serverMeta = (await res.text().then((t) => extJsonParse<Record<string, unknown>>(t))) ?? null;
	}

	async function call<T>(action: string, body: Record<string, unknown>): Promise<T | null> {
		const res = await apiFetch(`/svc/${service}/api/v1/actions/${action}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: extJsonStringify(body),
		});
		if (!res.ok) {
			const err = await res.text().then((t) => extJsonParse<RFC7807Error>(t)).catch(() => null);
			pushNotification(err ?? { impact: 'HIGH', message: `${action} failed (${res.status})` });
			return null;
		}
		return extJsonParse<T>(await res.text());
	}


	async function loadShared() {
		const r = await call<{ items: SharedItem[] }>('files_shared_with_me', {});
		shared_rows = r?.items ?? [];
	}

	// the root gestures — the ratified filter-controller at disk level.
	// selection never touches expansion: the collapsible toggle is the
	// primitive's native semantics (click toggles) — forcing open here
	// would be undone by the internal toggle firing after the handler
	// (measured 2026-12-21: force+toggle = permanently closed rows)
	function selectPersonalRoot() {
		nav_mode = 'disk';
		current_prefix = '';
		invalidate();
	}

	function selectSharedRoot() {
		nav_mode = 'shared';
		shared_filter = { kind: 'root' };
	}

	function selectSharedFolder(folder: { namespace_uuid?: string; prefix?: string }) {
		nav_mode = 'shared';
		shared_filter = { kind: 'folder', namespace_uuid: folder.namespace_uuid ?? '', prefix: folder.prefix ?? '' };
	}


	// the shared projection — PERFECT nesting, zero exceptions (user
	// ratification 2026-12-23): the flat discovery payload projects into a
	// real folder trie. Folder grants are the root nodes of their own trees;
	// every inherited file contributes its intermediate segments as nested
	// folder nodes (never itself — files are not filters); grants nested
	// inside other grants nest by prefix containment. Empty grants project
	// too — they carry the "Cartella Vuota!" leaf through the node contract
	function projectSharedTree(rows: SharedItem[]): SharedNode[] {
		const grants = rows.filter((r) => r.kind === 'folder' && typeof r.prefix === 'string' && typeof r.namespace_uuid === 'string');
		const inherited = rows.filter((r) => r.kind === 'file' && r.via !== 'direct' && typeof r.key === 'string');
		const roots: SharedNode[] = [];
		const byKey = new SvelteMap<string, SharedNode>();
		function ensureNode(namespace_uuid: string, prefix: string): SharedNode {
			const id = `${namespace_uuid}:${prefix}`;
			const existing = byKey.get(id);
			if (existing) return existing;
			const segments = prefix.split('/').filter(Boolean);
			const node: SharedNode = {
				name: segments[segments.length - 1] ?? prefix,
				prefix,
				namespace_uuid,
				children: [],
				has_files: false,
			};
			byKey.set(id, node);
			return node;
		}
		// every grant is a node; containment decides parentage — the parent is
		// the longest other-prefix (same namespace) that strictly contains it
		for (const g of grants) {
			ensureNode(g.namespace_uuid as string, g.prefix as string);
		}
		for (const f of inherited) {
			const ownerGrant = grants
				.filter((g) => g.namespace_uuid === f.namespace_uuid && (f.key as string).startsWith(g.prefix as string))
				.sort((a, b) => (b.prefix as string).length - (a.prefix as string).length)[0];
			if (!ownerGrant) continue;
			const rel = (f.key as string).slice((ownerGrant.prefix as string).length);
			const segs = rel.split('/').filter(Boolean);
			// intermediate segments (all but the filename) are nested folders
			let acc = ownerGrant.prefix as string;
			for (let i = 0; i < segs.length - 1; i++) {
				acc = `${acc}${segs[i]}/`;
				ensureNode(ownerGrant.namespace_uuid as string, acc);
			}
			// the file lives directly inside its own directory — content proof
			const dir = acc;
			const dirNode = byKey.get(`${ownerGrant.namespace_uuid}:${dir}`) ?? (dir === ownerGrant.prefix ? byKey.get(`${ownerGrant.namespace_uuid}:${ownerGrant.prefix}`) : undefined);
			if (dirNode) dirNode.has_files = true;
			// files directly at the grant root mark the grant node too
			if (segs.length === 1) {
				const rootNode = byKey.get(`${ownerGrant.namespace_uuid}:${ownerGrant.prefix}`);
				if (rootNode) rootNode.has_files = true;
			}
		}
		// parentage resolution: sort nodes deepest-first is unnecessary — the
		// parent of every node is the longest strictly-containing other prefix
		const all = [...byKey.values()];
		for (const node of all) {
			const parent = all
				.filter((c) => c !== node && c.namespace_uuid === node.namespace_uuid && node.prefix.startsWith(c.prefix) && c.prefix !== node.prefix)
				.sort((a, b) => b.prefix.length - a.prefix.length)[0];
			if (parent) parent.children.push(node);
			else roots.push(node);
		}
		const sortRec = (nodes: SharedNode[]) => {
			nodes.sort((a, b) => a.name.localeCompare(b.name));
			for (const n of nodes) sortRec(n.children);
		};
		sortRec(roots);
		return roots;
	}
	const shared_tree = $derived(projectSharedTree(shared_rows));

	// the listing is the filter applied to the discovery payload — the tree
	// never carries files, it only decides WHAT the pane loads (P2.3 binding)
	const shared_view_rows = $derived(
		shared_filter.kind === 'root'
			? shared_rows
			: shared_rows.filter(
					(r) =>
						r.kind === 'file' &&
						r.via !== 'direct' &&
						r.namespace_uuid === (shared_filter as { namespace_uuid: string }).namespace_uuid &&
						typeof r.key === 'string' &&
						r.key.startsWith((shared_filter as { prefix: string }).prefix),
				),
	);


	// the ELT adapter normalization — ONE row shape for both worlds: personal
	// rows carry uuid, shared rows carry object_uuid; the controlled table
	// keys on row_key, everything else passes through (snake_case raw shapes,
	// never field-by-field rebuilding beyond the real key conversion)
	function normalizeFileRows(input: Record<string, unknown>[]): ExplorerFileRow[] {
		return input.map((r) => ({
			...r,
			row_key: toDisplayString(r.uuid ?? r.object_uuid ?? r.key ?? r.name),
			name: toDisplayString(r.name),
			size_bytes: (r.size_bytes as number | null) ?? null,
			mime: (r.mime as string | null) ?? null,
			updated_at: (r.updated_at as string | null) ?? null,
		})) as ExplorerFileRow[];
	}
	const elt_rows = $derived(normalizeFileRows(shared_view_rows as unknown as Record<string, unknown>[]));

	function invalidate() {
		refresh_token += 1;
		canonicalTable?.refresh();
		void loadShared();
	}

	// first load: the shared root's children — the tree is fully populated
	// from the start, never on first-click discovery (the listing's first
	// load is covered by the filter-controller effect below)
	$effect(() => {
		void loadShared();
	});
	// the server meta loads once per page lifecycle — the table vocabulary
	// derives from it exclusively (never handcrafted)
	$effect(() => {
		void loadServerMeta();
	});

	// the 300px starting width (user ratification) translated into the pane
	// percentage of the real container — measured once at mount, then the
	// user's drag owns the sizes AND THEY PERSIST (ratification 2026-12-23:
	// "la voglio ovviamente") — the canonical platform pattern censused in
	// nimue agentic-layout.ts: snake_case JSON in localStorage, validated
	// against the pane specs at restore, never trusted blind
	const SPLIT_STORAGE_KEY = 'primebrick.explorer.split_sizes';
	function restorePersistedSizes(): number[] | null {
		try {
			const raw = localStorage.getItem(SPLIT_STORAGE_KEY);
			if (!raw) return null;
			const parsed = extJsonParse<unknown>(raw) as { sizes?: unknown };
			const sizes = parsed?.sizes;
			if (!Array.isArray(sizes) || sizes.length !== 2) return null;
			const [a, b] = sizes;
			if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) return null;
			if (a < EXPLORER_SPECS[0].min - 1 || a > EXPLORER_SPECS[0].max + 1) return null;
			if (Math.abs(a + b - 100) > 2) return null;
			return [a, b];
		} catch {
			return null;
		}
	}
	function persistSizes(sizes: number[]) {
		try {
			localStorage.setItem(SPLIT_STORAGE_KEY, extJsonStringify({ sizes }));
		} catch {
			// storage full/blocked never breaks the layout — persistence is progressive enhancement
		}
	}
	$effect(() => {
		if (!page_el || width_initialized) return;
		const w = page_el.clientWidth;
		if (w <= 0) return;
		width_initialized = true;
		const persisted = restorePersistedSizes();
		if (persisted) {
			split_sizes = persisted;
			return;
		}
		const pct = Math.min(50, Math.max(15, (300 / w) * 100));
		split_sizes = [pct, 100 - pct];
	});

	// the filter-controller binding: changing the tree selection reloads the
	// listing — and any personal-tree selection is by construction a return
	// to disk mode (only the personal branch ever writes current_prefix)
	// the disk-mode forcing fires only on a REAL navigation (a tree click
	// writing current_prefix) — never on the initial run, where it would
	// clobber the shared-mode session restore before it can live
	let prev_prefix = untrack(() => current_prefix);
	$effect(() => {
		if (current_prefix !== prev_prefix) {
			prev_prefix = current_prefix;
			nav_mode = 'disk';
		}
		// the disk listing reacts through the canonical table's prefix prop —
		// zero manual reload wiring here (slice F: the machine owns the rows path)
	});

	// R7.2 E6 — the position persists on every navigation: the payload is
	// small, the write is fire-and-forget, sessionStorage quota never enters
	// the picture at this size
	$effect(() => {
		try {
			sessionStorage.setItem(
				NAV_STORAGE_KEY,
				extJsonStringify({
					mode: nav_mode,
					prefix: current_prefix,
					shared_filter: nav_mode === 'shared' ? shared_filter : undefined,
				} satisfies PersistedNav),
			);
		} catch {
			// storage blocked never breaks navigation — persistence is enhancement
		}
	});

	// R7.2 E5 — the upload engine: ONE multipart queue, never two pipelines.
	// The picker and the drop zone feed the same enqueue; the launcher panel
	// renders the queue state; the listing invalidates exactly when a burst
	// settles (not per-file — a 20-file drop is one refresh)
	const uploadQueue = useUploadQueue(untrack(() => decl.module), () => invalidate());

	function onUploadFiles(files: FileList | null) {
		if (!files || files.length === 0) return;
		uploadQueue.enqueue(files, current_prefix);
		if (file_input) file_input.value = '';
	}

	// the drop zone contract (ratified D5): the WHOLE content surface is
	// droppable — what the OS file manager drags in behaves exactly like the
	// picker. The veil tells you WHERE the files land before you let go
	let drag_depth = $state(0);
	const drag_active = $derived(drag_depth > 0);
	function onDragEnter(e: DragEvent) {
		if (!e.dataTransfer?.types.includes('Files')) return;
		e.preventDefault();
		drag_depth += 1;
	}
	function onDragOver(e: DragEvent) {
		if (!e.dataTransfer?.types.includes('Files')) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
	}
	function onDragLeave(e: DragEvent) {
		if (!e.dataTransfer?.types.includes('Files')) return;
		drag_depth = Math.max(0, drag_depth - 1);
	}
	function onDrop(e: DragEvent) {
		if (!e.dataTransfer?.types.includes('Files')) return;
		e.preventDefault();
		drag_depth = 0;
		if (nav_mode === 'shared') return;
		const files = e.dataTransfer.files;
		if (files.length > 0) uploadQueue.enqueue(files, current_prefix);
	}

	// R7.2 D3 — the "Stato di sicurezza" gesture opens the hosted sheet;
	// the sheet itself fetches the files_object_security read-model
	function securityRow(row: ExplorerActionRow) {
		openSheet('explorer.security', {
			service: decl.module,
			object_uuid: toDisplayString(row.uuid ?? row.object_uuid),
			object_name: row.name,
			onChanged: () => invalidate(),
		});
	}

	async function createFolder() {
		const name = new_folder_name.trim();
		if (!name) return;
		const r = await call('files_create_folder', { prefix: current_prefix, name });
		if (r) {
			new_folder_open = false;
			new_folder_name = '';
			invalidate();
		}
	}

	// round-6: every operation is row-scoped and fired by the ELT machine —
	// the meta declares the action, the machine renders the gesture, these
	// handlers own the bytepath RPCs
	function rowShadowed(row: ExplorerActionRow): boolean {
		const state = toDisplayString((row as Record<string, unknown>).scan_state ?? 'clean');
		if (state === 'clean') return false;
		pushNotification({ impact: 'MEDIUM', message: $t('avalon.files.security.byte_action_blocked') });
		return true;
	}

	async function downloadRow(row: ExplorerActionRow) {
		if (rowShadowed(row)) return;
		const r = await call<{ download_url: string; name: string }>('files_download_init', { object_uuid: toDisplayString(row.uuid ?? row.object_uuid) });
		if (!r?.download_url) return;
		const a = document.createElement('a');
		a.href = r.download_url;
		a.download = r.name;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}

	function shareRow(row: ExplorerActionRow) {
		if (rowShadowed(row)) return;
		share_target = { uuid: toDisplayString(row.uuid ?? row.object_uuid), name: row.name };
	}

	// rename — design ratificato verbatim utente 2027-01-01 notte: DIALOG mai
	// inline editing, RPC files_rename, la cura mismatch preseleziona
	// l'estensione onesta con hint umano. Il gate rowShadowed NON si applica:
	// rinominare un convict e' esattamente la cura, mai un gesto vietato.
	let rename_target = $state<{ uuid: string; name: string; cure_detected_format: string | null } | null>(null);
	function renameRow(row: ExplorerActionRow) {
		rename_target = {
			uuid: toDisplayString(row.uuid ?? row.object_uuid),
			name: String(row.name ?? ''),
			cure_detected_format: null,
		};
	}
	function renameCureRow(row: ExplorerActionRow, detectedFormat: string | null) {
		rename_target = {
			uuid: toDisplayString(row.uuid ?? row.object_uuid),
			name: String(row.name ?? ''),
			cure_detected_format: detectedFormat,
		};
	}
	async function confirmRename(new_name: string): Promise<{ ok: boolean; error_key?: string }> {
		if (!rename_target) return { ok: false };
		const r = await call<{ renamed: boolean; key: string; name: string }>(`files_rename/${rename_target.uuid}`, {
			new_name,
		});
		if (!r?.renamed) return { ok: false, error_key: 'avalon.files.rename_collision' };
		pushNotification({ impact: 'NONE', message: $t('avalon.files.rename') + ': ' + r.name });
		invalidate();
		// la riscansione automatica segue la stessa legge di invalidazione
		// della scansione stessa: il verdetto misura contenuto contro
		// estensione dichiarata — un rename che CAMBIA l'estensione invalida
		// sempre il verdetto (la cura mismatch lo chiude, un rename pulito
		// che cambia estensione crea un nuovo claim da misurare). Mai legata
		// al punto di ingresso (ordine verbatim: la cura è del file).
		const extOf = (n: string) => { const d = n.lastIndexOf('.'); return d > 0 && d < n.length - 1 ? n.slice(d + 1).toLowerCase() : ''; };
		if (rename_target.cure_detected_format || extOf(rename_target.name) !== extOf(r.name ?? new_name)) {
			const row = { uuid: rename_target.uuid, object_uuid: rename_target.uuid, name: r.name } as ExplorerActionRow;
			rescanRows([row]);
		}
		return { ok: true };
	}

	// D2 ratificata 2027-01-01 — the rescan orchestration: one RPC for the
	// whole set (single-file arrays included), the backend processes serially.
	// NEVER gated by rowShadowed — the rescan is precisely the gesture that
	// applies to convicted files; the summary notification reports the shape
	// of what changed, the refreshed rows carry the truth afterwards.
	async function rescanRows(rows: ExplorerActionRow[]) {
		const uuids = rows.map((r) => toDisplayString(r.uuid ?? r.object_uuid)).filter(Boolean);
		if (!uuids.length) return;
		const r = await call<{ outcomes: Array<{ transition: string }> }>('files_rescan', {
			object_uuids: uuids,
		});
		if (!r?.outcomes) return;
		const convicted = r.outcomes.filter((o) => o.transition === 'convicted').length;
		const acquitted = r.outcomes.filter((o) => o.transition === 'acquitted').length;
		const clean = r.outcomes.length - convicted - acquitted;
		pushNotification({
			impact: convicted > 0 ? 'MEDIUM' : 'NONE',
			message: $t('avalon.files.rescan.summary', { convicted, acquitted, clean }),
		});
		invalidate();
		// ordine verbatim utente 2027-01-01 — the rescan of a single file opens
		// its security sheet on its own: the outcome of the re-examination is
		// the sheet's content, never just a toast line.
		if (rows.length === 1) securityRow(rows[0]);
	}

	// read-only preview slice (ratifiche 2026-12-31): the gesture opens the
	// canonical right sheet — width contract verbatim user: 960px when the
	// viewport keeps it under 80% (vw>1200), full-width takeover at vw<=1200.
	// The scan gate is the same byte-action discipline as download/share.
	function previewRow(row: ExplorerActionRow) {
		if (rowShadowed(row)) return;
		openSheet('explorer.preview', {
			service: decl.module,
			object_uuid: toDisplayString(row.uuid ?? row.object_uuid),
			object_name: row.name,
			mime: (row as Record<string, unknown>).mime as string | null,
		}, { contentClass: 'p-0 w-[960px] max-[1200px]:w-screen sm:max-w-none' });
	}



</script>

<div class="flex flex-1 min-h-0" data-testid="explorer-page" bind:this={page_el}>
	<SplitPaneView bind:sizes={split_sizes} specs={EXPLORER_SPECS} panes={[treePane, contentPane]} oncommit={persistSizes} class="flex-1" />
</div>

{#snippet treePane()}
	<aside class="flex h-full w-full flex-col overflow-x-hidden bg-muted/30" data-testid="explorer-tree">
		<div class="min-h-0 flex-1 overflow-y-auto p-2">
		<TreeView.Root>
			<!-- virtual spaces ALWAYS ON TOP (user ratification 2026-12-23):
			     smart sections first, the divider, then the real disks -->
			<div data-testid="tree-root-shared" role="treeitem" aria-selected={nav_mode === 'shared' && shared_filter.kind === 'root'}>
				<TreeView.Folder
					name={$t('avalon.files.shared_with_me')}
					bind:open={shared_open}
					onclick={selectSharedRoot}
					selected={nav_mode === 'shared' && shared_filter.kind === 'root'}
					class={rowChrome(nav_mode === 'shared' && shared_filter.kind === 'root')}
				>
					{#snippet icon()}
						<!-- shared root: gradient STROKE outline (never filled), the two
						     people filled in the two gradient tips — strongest in front,
						     lightest behind (user verbatim design iteration 2026-12-28) -->
						<FolderUsersGradientIcon size={20} stroke_width={1.5} />
					{/snippet}
					{#if shared_open}
						<!-- ONLY FOLDERS in the tree, always — a file is not a filter
						     and can never be a tree node (user ratification 2026-12-23);
						     the shared projection nests PERFECTLY like the personal tree -->
						{#each shared_tree as node (`${node.namespace_uuid}:${node.prefix}`)}
							<ExplorerSharedFolder
								{node}
								selected_prefix={nav_mode === 'shared' && shared_filter.kind === 'folder' ? `${shared_filter.namespace_uuid}:${shared_filter.prefix}` : ''}
								onselect={selectSharedFolder}
							/>
						{/each}
					{/if}
				</TreeView.Folder>
			</div>

			<Divider orientation="horizontal" tone="muted" data-testid="tree-section-divider" class="my-1.5" />

			<div data-testid="tree-root-personal" role="treeitem" aria-selected={nav_mode === 'disk'}>
				<TreeView.Folder
					name={$t('avalon.nav.files_personal')}
					bind:open={personal_open}
					onclick={selectPersonalRoot}
					selected={nav_mode === 'disk' && current_prefix === ''}
					class={rowChrome(nav_mode === 'disk' && current_prefix === '')}
				>
					{#snippet icon()}
						<!-- personal root: gradient STROKE outline (never filled), only
						     the person filled with the same gradient (user verbatim
						     design iteration 2026-12-28) -->
						<FolderUserGradientIcon size={20} stroke_width={1.5} />
					{/snippet}
					{#if personal_open}
						<ExplorerTreeBranch prefix="" {service} bind:current_prefix {refresh_token} />
					{/if}
				</TreeView.Folder>
			</div>
		</TreeView.Root>
		</div>
		<!-- R7.2 E5 — the upload launcher: byte-weighted total bar, completion
		     ratio, click expands the per-file rows upward inside the pane -->
		<ExplorerUploadPanel queue={uploadQueue} />
	</aside>
{/snippet}

{#snippet contentPane()}
	<div class="flex h-full flex-1 flex-col min-w-0">
		<!-- round-6 ratification: the slice-1 action bar is DEAD — every
		     operation lives inside the meta-driven ELT machine. This input is
		     pure invisible machinery: the create CTA in the ELT chrome clicks
		     it; the native file picker is the only piece the browser owns -->
		<Input
			bind:ref={file_input}
			type="file"
			multiple
			class="hidden"
			data-testid="explorer-upload-input"
			onchange={(e) => onUploadFiles(e.currentTarget.files)}
		/>

		<!-- R7.2 E1+E2 — the breadcrumb strip: positional navigation left,
		     compact quota right, always the SAME state variable the tree owns -->
		<ExplorerBreadcrumb
			service={decl.module}
			{nav_mode}
			bind:current_prefix
			shared_label={nav_mode === 'shared' && shared_filter.kind === 'folder'
				? (shared_filter.prefix.replace(/\/+$/, '').split('/').pop() ?? null)
				: null}
			onsharedroot={selectSharedRoot}
			refresh_token={refresh_token}
		/>

		<div
			class="relative flex flex-col flex-1 min-h-0 overflow-y-auto"
			data-testid="explorer-listing"
			role="region"
			ondragenter={onDragEnter}
			ondragover={onDragOver}
			ondragleave={onDragLeave}
			ondrop={onDrop}
		>
			{#if drag_active && nav_mode !== 'shared'}
				<!-- the drop veil (ratified D5): tells you WHERE the files land
				     before you let go — the folder name is the answer -->
				<div class="pointer-events-none absolute inset-0 z-90 flex items-center justify-center border-2 border-dashed border-primary bg-primary/10 backdrop-blur" data-testid="explorer-drop-overlay">
					<span class="rounded-md bg-background/90 px-3 py-1.5 text-sm font-medium">
						{$t('avalon.files.drop.overlay_prefix')}
						{current_prefix ? current_prefix.replace(/\/+$/, '').split('/').pop() : $t('avalon.nav.files_personal')}
					</span>
				</div>
			{/if}
			<!-- slice F (R8-ter, user verbatim 2026-12-27): in disk mode the pane IS
		     the canonical composition — useEntityList + EntityListTable exactly
		     like every entity page, the folder position a fixedFilters entry on
		     the calculated folder_path column. The hand-rolled adapter is dead:
		     search/sort/pagination/persistence/deletion are machine work. The
		     shared mode is genuinely extra-entity (cross-namespace discovery
		     read-model — FilesService scopes personal by contract) and keeps
		     the controlled table on the RPC projection-->
			<!-- R9-A1 (user verbatim 2026-12-24: "le ELT hanno già gli stati di
			     vuoto") — the table mounts ALWAYS, zero rows included: the machine
			     owns the designed empty surface (centered watermark + copy) and the
			     chrome never dies with the rows. The pre-machine short-circuit that
			     rendered a bare text div INSTEAD of the table is dead. -->
			{#if nav_mode === 'disk'}
			<ExplorerCanonicalTable
				bind:this={canonicalTable}
				{service}
				prefix={current_prefix}
				onUpload={() => file_input?.click()}
				onNewFolder={() => {
					new_folder_open = true;
				}}
				onDownloadRow={downloadRow}
				onShareRow={shareRow}
				onSecurityRow={securityRow}
				onPreviewRow={previewRow}
				onRescanRows={rescanRows}
				onRenameRow={renameRow}
				empty_text={$t('avalon.files.empty')}
			/>
		{:else}
		<ExplorerFileTable
				meta={serverMeta}
				error={serverMetaError ?? undefined}
				rows={elt_rows}
				rowsLoading={false}
				onRefresh={invalidate}
				onUpload={() => file_input?.click()}
				onNewFolder={() => {
					new_folder_open = true;
				}}
				onDownloadRow={downloadRow}
				onShareRow={undefined}
				onSecurityRow={securityRow}
				onPreviewRow={previewRow}
				onRescanRows={rescanRows}
				onRenameRow={renameRow}
				readonly={true}
				context_key={nav_mode === 'shared' ? `shared:${extJsonStringify(shared_filter)}` : `disk:${current_prefix}`}
				empty_text={nav_mode === 'shared' ? $t('avalon.files.shared_empty') : $t('avalon.files.empty')}
			/>
		{/if}
		</div>
	</div>
{/snippet}

{#if new_folder_open}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40" data-testid="explorer-new-folder-dialog">
		<div class="w-96 rounded-lg border bg-background p-4 shadow-xl">
			<div class="mb-3 text-sm font-semibold">{$t('avalon.files.new_folder')}</div>
			<Input
				type="text"
				data-testid="explorer-new-folder-name"
				class="px-2 py-1 text-sm rounded border bg-background w-full"
				placeholder={$t('avalon.files.new_folder_placeholder')}
				bind:value={new_folder_name}
			/>
			<div class="mt-3 flex justify-end gap-2">
				<button
					type="button"
					class="px-2 py-1 text-sm rounded border hover:bg-muted"
					onclick={() => {
						new_folder_open = false;
						new_folder_name = '';
					}}
				>
					{$t('app.common.cancel')}
				</button>
				<button
					type="button"
					data-testid="explorer-new-folder-confirm"
					class="px-2 py-1 text-sm rounded border hover:bg-muted"
					onclick={createFolder}
				>
					{$t('avalon.files.create')}
				</button>
			</div>
		</div>
	</div>
{/if}


{#if share_target}
	<ShareDialog
		{service}
		target={share_target}
		onclose={() => {
			share_target = null;
			invalidate();
		}}
	/>
{/if}

{#if rename_target}
	<ExplorerRenameDialog
		open={true}
		object_name={rename_target.name}
		object_uuid={rename_target.uuid}
		service={decl.module}
		cure_detected_format={rename_target.cure_detected_format}
		onConfirm={confirmRename}
		onOpenChange={(o) => { if (!o) rename_target = null; }}
	/>
{/if}
