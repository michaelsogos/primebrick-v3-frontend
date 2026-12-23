<script lang="ts">
	/**
	 * ExplorerPage — the `explorer` archetype mount (feature-drive-file-explorer).
	 * Host-rendered file explorer: lazy folder tree LEFT as filter-controller,
	 * file listing RIGHT as the current-folder view ("alla Windows Explorer",
	 * P2.2 ratified). Zero remote chunks — the ratified architecture: the host
	 * renders, the service (avalon) serves only the files_* RPC contract.
	 *
	 * Slice-1 honesty ledger: the listing is a plain table wired to files_list —
	 * the full EntityListTable integration (bulk ops, column config, card grid)
	 * is the documented evolution, blocked on permission semantics of generic
	 * entity endpoints (personal users never hold admin entity perms).
	 */
	import {
		TreeView,
		Input,
		DynamicIcon,
		SplitPaneView,
		Divider,
		menuListHoverNeutral,
		menuListSelectedSurfaceDropdownClasses,
		toDisplayString,
	} from '@primebrick/ui';
	import { apiFetch } from '$lib/api';
	import { extJsonParse, extJsonStringify } from '$lib/api-ext';
	import type { RFC7807Error } from '$lib/errors/rfc7807';
	import { pushNotification } from '$lib/errors/app-errors';
	import { t } from '$lib/i18n';
	import type { CensusRoute } from '$lib/api';
	import ExplorerTreeBranch from './ExplorerTreeBranch.svelte';
	import ExplorerSharedFolder, { type SharedNode } from './ExplorerSharedFolder.svelte';
	import ExplorerFileTable, { type ExplorerFileRow } from './ExplorerFileTable.svelte';
	import ShareDialog from './ShareDialog.svelte';

	let { decl }: { decl: CensusRoute } = $props();

	const service = $derived(decl.module);

	type Row = {
		uuid: string;
		key: string;
		name: string;
		// ext-json codec doctrine: every integer is always bigint — PG bigint
		// columns never arrive as number, typing them so is a lie that crashes
		// on the first arithmetic touch (measured 2026-12-22: `bytes / 1024`
		// TypeError on files ≥ 1 KiB, small files survive because `<` and
		// template interpolation are cross-type safe)
		size_bytes: bigint | number | null;
		mime: string | null;
		visibility: string;
		updated_at: string | null;
	};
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

	let current_prefix = $state('');
	let rows = $state<Row[]>([]);
	let loading_list = $state(false);
	let refresh_token = $state(0);
	let new_folder_open = $state(false);
	let new_folder_name = $state('');
	let delete_confirm_open = $state(false);
	// the delete confirm operates on the machine selection — one row from the
	// row menu or many from the bulk action (round-6: the machine owns selection)
	let delete_targets = $state<ExplorerFileRow[]>([]);
	let file_input = $state<HTMLInputElement | null>(null);
	let share_target = $state<{ uuid: string; name: string } | null>(null);
	// nav mode: 'disk' is the personal tree browsing; 'shared' is the
	// "Condivisi con me" discovery read-model (S-SHARE Q2=A ratifica).
	let nav_mode = $state<'disk' | 'shared'>('disk');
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
	let shared_filter = $state<SharedFilter>({ kind: 'root' });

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
		const base = `w-full px-1 py-0.5 text-sm rounded-md border border-transparent ${menuListHoverNeutral}`;
		return selected ? `${base} ${menuListSelectedSurfaceDropdownClasses}` : base;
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

	async function loadList() {
		loading_list = true;
		try {
			const r = await call<{ rows: Row[] }>('files_list', { prefix: current_prefix });
			rows = r?.rows ?? [];
		} finally {
			loading_list = false;
		}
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

	// shared leaf selection mirrors the listing-row click exactly (the tree
	// is the same discovery read-model projected as a tree, never new semantics)
	function selectSharedFile(item: SharedItem) {
		nav_mode = 'shared';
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
		const byKey = new Map<string, SharedNode>();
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
	const elt_rows = $derived(normalizeFileRows(nav_mode === 'shared' ? (shared_view_rows as unknown as Record<string, unknown>[]) : (rows as unknown as Record<string, unknown>[])));

	function invalidate() {
		refresh_token += 1;
		void loadList();
		void loadShared();
	}

	// first load: the shared root's children — the tree is fully populated
	// from the start, never on first-click discovery (the listing's first
	// load is covered by the filter-controller effect below)
	$effect(() => {
		void loadShared();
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
	$effect(() => {
		void current_prefix;
		nav_mode = 'disk';
		void loadList();
	});

	async function onUploadFiles(files: FileList | null) {
		if (!files || files.length === 0) return;
		for (const file of Array.from(files)) {
			const init = await call<{ upload_url: string }>('files_upload_init', {
				prefix: current_prefix,
				name: file.name,
				mime: file.type || 'application/octet-stream',
				size_bytes: file.size,
			});
			if (!init?.upload_url) continue;
			const put = await apiFetch(init.upload_url, { method: 'PUT', body: file });
			if (!put.ok) {
				const err = await put.text().then((t) => extJsonParse<RFC7807Error>(t)).catch(() => null);
				pushNotification(err ?? { impact: 'HIGH', message: `upload failed (${put.status})` });
			}
		}
		if (file_input) file_input.value = '';
		invalidate();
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
	async function downloadRow(row: ExplorerFileRow) {
		const r = await call<{ download_url: string; name: string }>('files_download_init', { object_uuid: toDisplayString(row.uuid ?? row.object_uuid) });
		if (!r?.download_url) return;
		const a = document.createElement('a');
		a.href = r.download_url;
		a.download = r.name;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}

	function shareRow(row: ExplorerFileRow) {
		share_target = { uuid: toDisplayString(row.uuid ?? row.object_uuid), name: row.name };
	}

	function askDeleteRows(rows: ExplorerFileRow[]) {
		delete_targets = rows;
		delete_confirm_open = true;
	}

	async function deleteConfirmed() {
		for (const row of delete_targets) {
			await call('files_delete', { object_uuid: toDisplayString(row.uuid ?? row.object_uuid) });
		}
		delete_confirm_open = false;
		delete_targets = [];
		invalidate();
	}

	function formatSize(bytes: bigint | number | null): string {
		if (bytes == null) return '';
		// display-only conversion: file sizes fit Number safe range by many
		// orders of magnitude; bigint arithmetic would still need Number for
		// toFixed — the formatting boundary is the honest conversion point
		const n = Number(bytes);
		if (n < 1024) return `${n} B`;
		if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
		return `${(n / (1024 * 1024)).toFixed(1)} MB`;
	}
</script>

<div class="flex flex-1 min-h-0" data-testid="explorer-page" bind:this={page_el}>
	<SplitPaneView bind:sizes={split_sizes} specs={EXPLORER_SPECS} panes={[treePane, contentPane]} oncommit={persistSizes} class="flex-1" />
</div>

{#snippet treePane()}
	<aside class="h-full w-full overflow-y-auto overflow-x-hidden p-2" data-testid="explorer-tree">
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
						<DynamicIcon name="folder-users" size={20} />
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
						<DynamicIcon name="folder-user" size={20} />
					{/snippet}
					{#if personal_open}
						<ExplorerTreeBranch prefix="" {service} bind:current_prefix {refresh_token} />
					{/if}
				</TreeView.Folder>
			</div>
		</TreeView.Root>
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

		<div class="flex flex-col flex-1 min-h-0 overflow-y-auto" data-testid="explorer-listing">
			<!-- the pane IS the meta-driven EntityListTable (user verbatim
			     2026-12-23) — the slice-1 plain tables are dead; the adapter owns
			     search/sort/pagination client-side at personal scale, selection
			     bridges back to the page action bar while exactly one row is
			     selected, the share affordance rides the rowActions injection
			     point so the S5 share surface never regresses -->
			{#if nav_mode === 'shared' && shared_view_rows.length === 0 && !loading_list}
				<div class="p-4 text-sm text-muted-foreground">{$t('avalon.files.shared_empty')}</div>
			{:else if nav_mode !== 'shared' && rows.length === 0 && !loading_list}
				<div class="p-4 text-sm text-muted-foreground">{$t('avalon.files.empty')}</div>
			{:else}
				<ExplorerFileTable
				rows={elt_rows}
				rowsLoading={loading_list}
				onRefresh={invalidate}
				onUpload={() => file_input?.click()}
				onNewFolder={() => {
					new_folder_open = true;
				}}
				onDownloadRow={downloadRow}
				onShareRow={nav_mode === 'shared' ? undefined : shareRow}
				onDeleteRows={nav_mode === 'shared' ? undefined : askDeleteRows}
				readonly={nav_mode === 'shared'}
				context_key={nav_mode === 'shared' ? `shared:${extJsonStringify(shared_filter)}` : `disk:${current_prefix}`}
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

{#if delete_confirm_open}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40" data-testid="explorer-delete-dialog">
		<div class="w-96 rounded-lg border bg-background p-4 shadow-xl">
			<div class="mb-3 text-sm">{$t('avalon.files.delete_confirm')}</div>
			<div class="flex justify-end gap-2">
				<button
					type="button"
					class="px-2 py-1 text-sm rounded border hover:bg-muted"
					onclick={() => {
						delete_confirm_open = false;
						delete_targets = [];
					}}
				>
					{$t('app.common.cancel')}
				</button>
				<button
					type="button"
					data-testid="explorer-delete-confirm"
					class="px-2 py-1 text-sm rounded border border-destructive text-destructive hover:bg-destructive/20"
					onclick={deleteConfirmed}
				>
					{$t('avalon.files.delete')}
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
