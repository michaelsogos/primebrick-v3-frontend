<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import { Popover, SwitchField, KeyboardHints } from '@primebrick/ui';
  import * as Sidebar from '$lib/components/ui/sidebar';
  import { menuListSelectedSurfaceDropdownClasses, menuListHoverNeutral } from '@primebrick/ui';
  import { cn } from '$lib/utils';
  import { t } from '$lib/i18n';
  import { uiLang } from '$lib/i18n/store.svelte';
  import { loadModuleTranslations } from '$lib/i18n/use-module-translations.svelte';
  import {
    defaultNavLeaf,
    filterNavTree,
    findNavLeafByHref,
    isNavGroup,
    sortNavNodes,
  } from '@primebrick/core';
  import { compareNavRootEntries, projectRootForests } from '$lib/shell/nav-projection';
  import { synthesizeFavoritePairs, type FavoritePair } from '$lib/shell/favorite-nav';
  import { findNavPathForRoute } from '$lib/shell/nav-paths';
  import { shellNav } from '$lib/shell/modules-shell.svelte';
  import { resolveModuleLabel } from '$lib/shell/module-label';
  import { userPreferences } from '$lib/composables/useUserPreferences.svelte';
  import type { ModuleInfo } from '$lib/api-types';
  import type { ModuleNavGroup, ModuleNavLink, ModuleNavNode } from '@primebrick/core';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import { DynamicIcon } from '@primebrick/ui';
  import { ChevronRight, ChevronsUpDown, CircleDot, StarOff } from '@primebrick/ui/vendor/lucide';
  import { GradientIcon, GRADIENT_ICON_PATHS, GRADIENT_ICON_STOPS } from '$lib/components/ui/gradient-icon';
  import { APP_ROOT_ICON, APP_LAUNCHER_TRIGGER_ICON } from '$lib/shell/app-icons';
  import { get } from 'svelte/store';
  import { tick } from 'svelte';

  let { collapsed }: { collapsed: boolean } = $props();

  /**
   * Finder-style recursive app launcher — root column plus arbitrary-depth
   * virtual-group cascade. Groups are structure and never navigate; their
   * trailing goto CTA resolves the default visible descendant leaf. Leaves
   * navigate directly. The viewport stays about three columns wide and
   * scrolls horizontally as deeper columns open.
   *
   * Favorites are the path|leaf table (w4f-redesign option A): selecting
   * Preferiti populates TWO columns in one click — inert path-placeholder
   * rows (joined source chain) index-aligned to live leaf rows. Reaching a
   * favorite is exactly two clicks; the recursive expansion machinery is
   * never engaged for this root.
   */

  const ROW_HEIGHT_REM = 2.75;
  const ROWS_MIN = 4;
  const ROWS_MAX = 12;
  const FAVORITES_ROOT = '__favorites';

  type CascadeLeaf = ModuleNavLink & { hidden?: boolean; favorite_terminal?: boolean };
  type CascadeGroup = Omit<ModuleNavGroup, 'children'> & {
    hidden?: boolean;
    children: CascadeNode[];
  };
  type CascadeNode = CascadeLeaf | CascadeGroup;

  type LauncherColumn =
    | { index: 0; kind: 'roots'; rows: { root: string; hidden: boolean }[] }
    | { index: number; kind: 'nodes'; nodes: CascadeNode[] }
    | { index: number; kind: 'favorite-paths'; pairs: FavoritePair[] }
    | { index: number; kind: 'favorite-leaves'; pairs: FavoritePair[] };

  let open = $state(false);
  let previewRoot = $state<string | null>(null);
  let selPathIds = $state<string[]>([]);
  let shownRows = $state(ROWS_MIN);
  let showAll = $state(false);
  let hoverPath = $state<{ label: string; href: string } | null>(null);

  const currentRoot = $derived(shellNav.rootForRoute(page.url.pathname));
  const currentModuleId = $derived(shellNav.selectedModuleId);
  const activeApp = $derived(previewRoot ?? currentRoot);

  function isCascadeGroup(node: CascadeNode): node is CascadeGroup {
    return isNavGroup(node);
  }

  /** Owner folders carry the declaring module's label key. Resolution must
   *  use resolveModuleLabel so an unloaded/missing dictionary falls back to
   *  the registry display name instead of rendering the raw key. */
  function navLabelOf(labelKey: string): string {
    const owner = shellNav.modules.find((m) => m.label_key === labelKey);
    return owner ? resolveModuleLabel(owner, $t) : $t(labelKey);
  }

  const projections = $derived(projectRootForests(shellNav.modules, navLabelOf));

  function asHiddenCascade(node: ModuleNavNode): CascadeNode {
    if (isNavGroup(node)) {
      return { ...node, hidden: true, children: node.children.map(asHiddenCascade) };
    }
    return { ...node, hidden: true };
  }

  function sameNodeSlot(a: CascadeNode, b: CascadeNode): boolean {
    return a.id === b.id && isCascadeGroup(a) === isCascadeGroup(b);
  }

  /** Merge the hidden parallel forest at its real recursive positions. The
   *  combined scope is reordered through the core algebra — never appended
   *  flat and never ordered by a local second rule. */
  function mergeCascadeScope(
    visible: readonly ModuleNavNode[],
    hidden: readonly ModuleNavNode[],
    labelOf: (labelKey: string) => string,
  ): CascadeNode[] {
    const out = visible.map((node) => node as CascadeNode);
    for (const hiddenSource of hidden) {
      const hiddenNode = asHiddenCascade(hiddenSource);
      const idx = out.findIndex((node) => sameNodeSlot(node, hiddenNode));
      if (idx < 0) {
        out.push(hiddenNode);
        continue;
      }
      const existing = out[idx] as CascadeNode;
      if (isCascadeGroup(existing) && isCascadeGroup(hiddenNode)) {
        out[idx] = {
          ...existing,
          children: mergeCascadeScope(existing.children, hiddenNode.children, labelOf),
        };
      }
    }
    return sortNavNodes(out, labelOf) as unknown as CascadeNode[];
  }

  function cascadeTreeForRoot(root: string, includeHidden: boolean): CascadeNode[] {
    const projection = projections.find((p) => p.root === root);
    if (!projection) return [];
    if (!includeHidden) return projection.tree as unknown as CascadeNode[];
    return mergeCascadeScope(projection.tree, projection.hidden_tree, navLabelOf);
  }

  const cascadeTree = $derived(cascadeTreeForRoot(activeApp ?? '', showAll));

  /** Root levels rendered in column 0 — favorites pseudo-root first, then
   *  the centralized business-alpha/System-last ordering after the reveal
   *  merge. Hidden roots preview structure but never navigate. */
  const displayRoots = $derived.by((): { root: string; hidden: boolean }[] => {
    const entries = shellNav.roots.map((root) => ({ root, hidden: false }));
    if (showAll) {
      const navigable = new SvelteSet(shellNav.roots);
      const hidden = new SvelteSet<string>();
      for (const m of shellNav.modules) {
        if (m.accessible !== false) continue;
        for (const p of m.route_prefixes ?? []) hidden.add(firstSegment(p));
      }
      entries.push(
        ...[...hidden]
          .filter((r) => r && !navigable.has(r))
          .map((root) => ({ root, hidden: true })),
      );
    }
    const ordered = [...entries].sort(compareNavRootEntries);
    return [{ root: FAVORITES_ROOT, hidden: false }, ...ordered];
  });

  /** Favorites stay href-only in storage; the ordered pairs are synthesized
   *  live from the projected trees — one row per favorite, full source chain
   *  carried as nodes for render-time label resolution, orphan favorites
   *  omitted, duplicates collapsed, storage order preserved verbatim. */
  const favoritePairs = $derived(synthesizeFavoritePairs(projections, userPreferences.favorites()));

  /** Index of the hovered favorite leaf — drives the aligned path-row
   *  highlight (shared-index visual pairing), never the selection model. */
  let hoveredFavoriteIndex = $state<number | null>(null);

  function resolveSelectionPath(tree: readonly CascadeNode[], ids: readonly string[]): CascadeNode[] {
    const out: CascadeNode[] = [];
    let scope = [...tree];
    for (const id of ids) {
      const node = scope.find((candidate) => candidate.id === id);
      if (!node) break;
      out.push(node);
      scope = isCascadeGroup(node) ? node.children : [];
    }
    return out;
  }

  const selPath = $derived(resolveSelectionPath(cascadeTree, selPathIds));

  function pathIdsForHref(root: string, href: string): string[] {
    const projection = projections.find((p) => p.root === root);
    if (!projection) return [];
    const hit = findNavLeafByHref(projection.tree, href);
    return hit ? [...hit.ancestors.map((ancestor) => ancestor.id), hit.leaf.id] : [];
  }

  const currentPathIds = $derived(pathIdsForHref(currentRoot, page.url.pathname));

  const columns = $derived.by((): LauncherColumn[] => {
    const cols: LauncherColumn[] = [{ index: 0, kind: 'roots', rows: displayRoots }];
    if (activeApp === FAVORITES_ROOT) {
      // Path|leaf table — exactly two columns, both populated from the SAME
      // pairs array so index N aligns to index N mechanically (fixed row
      // height). The recursive expansion machinery never engages here.
      cols.push({ index: 1, kind: 'favorite-paths', pairs: favoritePairs });
      cols.push({ index: 2, kind: 'favorite-leaves', pairs: favoritePairs });
      return cols;
    }
    cols.push({ index: 1, kind: 'nodes', nodes: cascadeTree });
    for (const [depth, node] of selPath.entries()) {
      if (!isCascadeGroup(node)) break;
      cols.push({ index: depth + 2, kind: 'nodes', nodes: node.children });
    }
    return cols;
  });

  function rowsInColumn(column: LauncherColumn): number {
    if (column.kind === 'roots') return column.rows.length;
    if (column.kind === 'favorite-paths') return column.pairs.length;
    if (column.kind === 'favorite-leaves') return Math.max(column.pairs.length, 1);
    return column.nodes.length;
  }

  const targetRows = $derived.by(() => {
    const counts = columns.map(rowsInColumn);
    return Math.min(ROWS_MAX, Math.max(ROWS_MIN, ...counts));
  });

  $effect(() => {
    if (open && targetRows > shownRows) shownRows = targetRows;
  });

  /** Width of exactly the latest three rendered columns. Column widths stay
   *  content-first; this viewport cap is what makes depth-4+ scroll instead
   *  of silently becoming a four-column popover. */
  let columnViewportWidth = $state<number | null>(null);

  /** ONE atomic geometry pass — measure the trailing-three window, cap the
   *  viewport to it, and scroll the trailing window fully into view so
   *  all three columns are fully inside, never clipped. Measurement, cap and
   *  scroll are computed together so they can never disagree. Re-runs after
   *  column-set changes (tick) and on any column width change (ResizeObserver
   *  — translation revalidation, locale switch); fonts are stable before any
   *  render because of the app.html gate, so the first pass is already exact. */
  function syncColumnGeometry() {
    if (!panelEl) return;

    const cols = [...panelEl.querySelectorAll<HTMLElement>('[data-launcher-col]')];
    if (cols.length <= 3) {
      columnViewportWidth = null;
      panelEl.scrollLeft = 0;
      return;
    }
    const trailing = cols.slice(-3);
    // offsetWidth, never getBoundingClientRect: the popover entry animation
    // zooms from scale-0.95 and rect widths are transform-aware — measuring rects
    // mid-animation caps the viewport to 95% of the real columns forever (the
    // 2026-12-06 icon-clipping bug). Layout widths are animation-independent.
    const sum = trailing.reduce((acc, el) => acc + el.offsetWidth, 0);
    columnViewportWidth = Math.ceil(sum + 4);
    // The scroll write MUST land after the cap reaches the DOM: writing while
    // the viewport is still uncapped/wide gets clamped to the smaller pre-cap
    // maximum and the trailing window never re-anchors. At full right scroll
    // the deepest column is flush-right and the first trailing column sits
    // inside the leftover slack — all three fully visible by construction,
    // because the cap IS the trailing-three width. scrollWidth overwrites are
    // clamped to the real maximum by the browser, no offset math needed.
    void tick().then(() => {
      if (panelEl) panelEl.scrollLeft = panelEl.scrollWidth;
    });
  }

  $effect(() => {
    void columns;
    if (!open || !panelEl) {
      columnViewportWidth = null;
      return;
    }
    void tick().then(syncColumnGeometry);
  });

  $effect(() => {
    void columns;
    if (!open || !panelEl) return;
    /* The geometry pass must NEVER run synchronously inside the ResizeObserver
     * callback: RO delivery iterates within a single frame, and layout writes
     * flushed inside that loop (cap state, scrollbar-driven width/height
     * feedback on the observed columns) generate NEW observations that reenter
     * the same delivery — the browser bails with "ResizeObserver loop completed
     * with undelivered notifications", surfaced to the user as an unhandled
     * error. rAF runs BEFORE the RO delivery step in the frame order, so writes
     * scheduled here can never recurse inside the delivery loop; multiple
     * deliveries in one frame coalesce into a single pass. */
    let rafId = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => syncColumnGeometry());
    });
    for (const col of panelEl.querySelectorAll<HTMLElement>('[data-launcher-col]')) observer.observe(col);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  });

  function firstSegment(href: string): string {
    return href.split('/').filter(Boolean)[0] ?? '';
  }

  /** Favorite chain labels resolve through the same translation seams as the
   *  cascade — selecting Preferiti must load the dictionaries of every root
   *  the pairs touch, or deep source paths render raw keys. */
  $effect(() => {
    if (!open || activeApp !== FAVORITES_ROOT) return;
    const roots = new Set(favoritePairs.map((pair) => firstSegment(pair.leaf.href)));
    for (const root of roots) ensureRootData(root);
  });

  function ensureModuleData(m: ModuleInfo) {
    if (m.is_reserved) return;
    void loadModuleTranslations(m.id, get(uiLang));
  }

  function ensureRootData(root: string) {
    const projection = projections.find((p) => p.root === root);
    if (projection) {
      for (const owner of Object.values(projection.owner_folders)) ensureModuleData(owner);
    }
    for (const m of shellNav.modulesForRoot(root)) ensureModuleData(m);
  }


  /** Row SELECTED after the popover is open — previews that root's default
   *  visible descendant chain. The current-route chain is seeded exclusively
   *  by handleOpenChange; re-selecting a root must never reapply it over
   *  manual navigation, but it must not collapse the surface to two columns. */
  function selectApp(root: string) {
    previewRoot = root;
    selPathIds = defaultPathIdsForRoot(root);
    if (root !== FAVORITES_ROOT) ensureRootData(root);
  }

  function selectNodeAt(col: number, node: CascadeNode) {
    const depth = col - 1;
    selPathIds = [...selPathIds.slice(0, depth), node.id];
    hoverPath = null;
    if (isCascadeGroup(node)) {
      const owner = ownerFolderOf(node.id);
      if (owner) ensureModuleData(owner);
    }
  }

  function defaultPathIdsForRoot(root: string): string[] {
    return defaultChain(cascadeTreeForRoot(root, showAll)).chain.map((node) => node.id);
  }

  function defaultVisibleLeaf(nodes: readonly CascadeNode[]): CascadeLeaf | null {
    const { visible } = filterNavTree(
      nodes as unknown as ModuleNavNode[],
      (leaf) => (leaf as CascadeLeaf).hidden !== true,
    );
    return (defaultNavLeaf(visible) as CascadeLeaf | undefined) ?? null;
  }

  function defaultChain(nodes: readonly CascadeNode[]): { chain: CascadeNode[]; leaf: CascadeLeaf | null } {
    const { visible } = filterNavTree(
      nodes as unknown as ModuleNavNode[],
      (leaf) => (leaf as CascadeLeaf).hidden !== true,
    );
    const leaf = defaultNavLeaf(visible);
    if (!leaf) return { chain: [], leaf: null };
    const hit = findNavLeafByHref(visible, leaf.href);
    const chain = hit ? [...hit.ancestors, hit.leaf] : [leaf];
    return { chain: chain as unknown as CascadeNode[], leaf: leaf as CascadeLeaf };
  }

  function expandedChain(chain: readonly CascadeNode[]): { nodes: CascadeNode[]; href: string } {
    const last = chain.at(-1);
    if (!last) return { nodes: [], href: '' };
    if (isCascadeGroup(last)) {
      const resolved = defaultChain(last.children);
      return { nodes: [...chain, ...resolved.chain], href: resolved.leaf?.href ?? '' };
    }
    return { nodes: [...chain], href: last.href };
  }

  function ownerFolderOf(nodeId: string): ModuleInfo | null {
    for (const projection of projections) {
      const hit = projection.owner_folders[nodeId];
      if (hit) return hit;
    }
    return null;
  }

  function nodeLabel(node: CascadeNode): string {
    if (isCascadeGroup(node)) {
      const owner = ownerFolderOf(node.id);
      if (owner) return resolveModuleLabel(owner, $t);
    }
    return $t(node.label_key);
  }

  function nodeIcon(node: CascadeNode): string | null {
    if (isCascadeGroup(node)) {
      const owner = ownerFolderOf(node.id);
      if (owner?.icon) return owner.icon;
    }
    return node.icon ?? null;
  }

  function rootLabel(root: string): string {
    return root === FAVORITES_ROOT ? $t('app.favorites.title') : $t(`app.nav.roots.${root}`);
  }

  const composedPath = $derived.by((): { label: string; href: string } => {
    const root = activeApp ?? currentRoot;
    const base = rootLabel(root);
    if (root === FAVORITES_ROOT) return { label: base, href: '' };
    if (selPath.length === 0) return { label: base, href: `/${root}` };
    const expanded = expandedChain(selPath);
    return {
      label: [base, ...expanded.nodes.map(nodeLabel)].filter(Boolean).join(' › '),
      href: expanded.href,
    };
  });

  /** Path-row label — chain labels joined " / ", resolved at render through
   *  the canonical seams ($t + ownerFolderOf), never pre-joined strings. */
  function favoriteChainLabel(pair: FavoritePair): string {
    return pair.chain.map((node) => nodeLabel(node as CascadeNode)).join(' / ');
  }

  /** Hover footer preview for one favorite leaf — full source path plus the
   *  concrete stored href, exactly as the recursive cascade composes it. */
  function favoriteHoverPath(pair: FavoritePair): { label: string; href: string } {
    return {
      label: [rootLabel(FAVORITES_ROOT), ...pair.chain.map((node) => nodeLabel(node as CascadeNode)), nodeLabel(pair.leaf as CascadeNode)].join(' › '),
      href: pair.leaf.href,
    };
  }

  const shownPath = $derived(hoverPath ?? composedPath);

  async function activateHref(href: string) {
    const moduleId = shellNav.resolveModuleFromRoute(href);
    const m = moduleId ? shellNav.modules.find((candidate) => candidate.id === moduleId) : undefined;
    if (m) {
      ensureModuleData(m);
      await shellNav.selectModule(m.id);
    }
    open = false;
    void goto(resolve(href as '/'));
  }

  async function activateRoot(root: string) {
    if (root === FAVORITES_ROOT) return;
    const leaf = defaultVisibleLeaf(cascadeTreeForRoot(root, showAll));
    if (leaf) await activateHref(leaf.href);
  }

  async function activateNode(node: CascadeNode) {
    if (node.hidden) return;
    if (isCascadeGroup(node)) {
      const leaf = defaultVisibleLeaf(node.children);
      if (leaf) await activateHref(leaf.href);
      return;
    }
    await activateHref(node.href);
  }

  function removeFavorite(href: string) {
    void userPreferences.toggleFavorite(href);
  }

  /* ---- Keyboard navigation (roving tabindex across dynamic columns) ---- */

  let panelEl = $state<HTMLDivElement | null>(null);
  const colFocusIdx = $state<number[]>([0]);

  function focusIndex(col: number): number {
    return colFocusIdx[col] ?? 0;
  }

  function rowsOf(col: number): HTMLElement[] {
    if (!panelEl) return [];
    return [
      ...panelEl.querySelectorAll<HTMLElement>(
        `[data-launcher-col='${col}'] [data-launcher-row]`,
      ),
    ];
  }

  function focusRow(col: number, idx: number) {
    const rows = rowsOf(col);
    if (rows.length === 0) return;
    rows[Math.max(0, Math.min(idx, rows.length - 1))].focus();
  }

  function activateAt(col: number, idx: number) {
    const column = columns.find((candidate) => candidate.index === col);
    if (!column) return;
    if (column.kind === 'roots') {
      const row = column.rows[idx];
      if (row && !row.hidden) selectApp(row.root);
    } else if (column.kind === 'nodes') {
      const node = column.nodes[idx];
      if (node) void activateNode(node);
    } else if (column.kind === 'favorite-leaves') {
      const pair = column.pairs[idx];
      if (pair) void activateHref(pair.leaf.href);
    }
  }

  /** Next keyboard-focusable column in one direction — the inert
   *  favorite-paths column never enters the focus model: horizontal arrows
   *  skip it by construction (ArrowRight from the roots lands on the leaves,
   *  ArrowLeft from the leaves returns to the roots). */
  function focusableColumn(fromCol: number, direction: 1 | -1): number | null {
    const candidates = columns
      .filter((column) => column.kind !== 'favorite-paths')
      .map((column) => column.index)
      .filter((index) => (direction === 1 ? index > fromCol : index < fromCol))
      .sort((a, b) => (direction === 1 ? a - b : b - a));
    return candidates[0] ?? null;
  }

  function handleRowKeydown(e: KeyboardEvent, col: number, idx: number) {
    const rows = rowsOf(col);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (rows.length === 0) return;
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
      focusRow(col, (next + rows.length) % rows.length);
    } else if (e.key === 'ArrowRight') {
      const target = focusableColumn(col, 1);
      if (target === null) return;
      e.preventDefault();
      focusRow(target, focusIndex(target));
    } else if (e.key === 'ArrowLeft' && col > 0) {
      const target = focusableColumn(col, -1);
      if (target === null) return;
      e.preventDefault();
      focusRow(target, focusIndex(target));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activateAt(col, idx);
    }
  }

  function trackFocus(col: number, idx: number) {
    colFocusIdx[col] = idx;
  }

  function isCurrentNode(col: number, node: CascadeNode): boolean {
    return activeApp === currentRoot && currentPathIds[col - 1] === node.id;
  }

  /** Reset the cascade to the current route's real ancestor chain on every
   *  open, then focus the current root so keyboard users start there. */
  function handleOpenChange(next: boolean) {
    open = next;
    if (next) {
      previewRoot = null;
      const currentIds = pathIdsForHref(currentRoot, page.url.pathname);
      selPathIds = currentIds.length > 0 ? currentIds : defaultPathIdsForRoot(currentRoot);
      hoverPath = null;
      shownRows = Math.max(ROWS_MIN, targetRows);
      ensureRootData(currentRoot);
      void tick().then(() => {
        const idx = displayRoots.findIndex((d) => d.root === currentRoot);
        if (idx >= 0) focusRow(0, idx);
      });
    }
  }

  const appLabel = $derived($t(`app.nav.roots.${currentRoot}`));
  const currentProjection = $derived(projections.find((p) => p.root === currentRoot) ?? null);
  const currentNavPath = $derived(
    currentProjection ? findNavPathForRoute(currentProjection.tree, page.url.pathname) : undefined,
  );
  const contextLabel = $derived.by(() => {
    const firstGroup = currentNavPath?.ancestors[0];
    if (firstGroup && currentProjection) {
      const owner = currentProjection.owner_folders[firstGroup.id];
      return owner ? resolveModuleLabel(owner, $t) : $t(firstGroup.label_key);
    }
    return (
      resolveModuleLabel(
        shellNav.modules.find((m) => m.id === currentModuleId),
        $t,
      ) || $t('app.nav.module')
    );
  });
  const triggerLabel = $derived(`${appLabel} / ${contextLabel}`);
  const triggerIcon = APP_LAUNCHER_TRIGGER_ICON;

  const rowBase =
    'flex h-11 w-max min-w-full max-w-full cursor-pointer items-center gap-2 rounded-md border border-transparent px-2 text-left text-sm outline-hidden select-none touch-manipulation focus-visible:ring-2 focus-visible:ring-ring';
  const ctaBtn =
    'ms-auto flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
  const externalLinkPaths = GRADIENT_ICON_PATHS.external_link;
  const starPaths = GRADIENT_ICON_PATHS.star;
  const amberStops = GRADIENT_ICON_STOPS.amber;
</script>

<Sidebar.Menu>
  <Sidebar.MenuItem>
    <Popover.Root {open} onOpenChange={handleOpenChange}>
      <Popover.Trigger>
        {#snippet child({ props })}
          <Sidebar.MenuButton
            {...props}
            size="lg"
            class="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:border-0!"
            title={triggerLabel}
            aria-label={$t('app.nav.root_level')}
            data-testid="app-launcher-trigger"
          >
            <div
              data-testid="app-launcher-trigger-icon"
              data-icon-name={triggerIcon}
              class="flex size-8 shrink-0 items-center justify-center rounded-md border border-sidebar-border bg-sidebar text-sidebar-foreground"
            ><DynamicIcon name={triggerIcon} size={18} /></div>{#if !collapsed}<div class="grid min-w-0 flex-1 text-left leading-tight"><span data-testid="app-launcher-trigger-label" class="truncate text-left text-sm font-semibold [direction:rtl]">{triggerLabel}</span></div><ChevronsUpDown class="ms-auto size-4 shrink-0 opacity-70" aria-hidden="true" />{/if}
          </Sidebar.MenuButton>
        {/snippet}
      </Popover.Trigger>
      <Popover.Content
        class="w-auto max-w-none p-0"
        side="right"
        align="start"
        sideOffset={8}
        data-testid="app-launcher-panel"
      >
        <!-- Header anatomy is ALWAYS two lines — labels above, mono href below.
             The mono line must render even when href is empty: a normal space is
             collapsible whitespace and drops the line box to zero height, making
             the whole popover jump on hover. NBSP reserves the same height
             invisibly. Do not replace it with ' ' or conditional rendering. -->
        <div
          class="border-b border-sidebar-border bg-sidebar-accent px-3 py-1.5 text-sidebar-accent-foreground"
          data-testid="app-launcher-path"
        >
          <div class="truncate text-sm font-medium">{shownPath.label}</div>
          <div class="truncate font-mono text-[11px] text-muted-foreground">{shownPath.href || '\u00a0'}</div>
        </div>
        <div
          bind:this={panelEl}
          role="presentation"
          class="flex max-w-[75vw] divide-x divide-border overflow-x-auto"
          style:height={`${shownRows * ROW_HEIGHT_REM}rem`}
          style:max-width={columnViewportWidth === null ? null : `${columnViewportWidth}px`}
          style:transition="height 200ms ease-out"
          onmouseleave={() => (hoverPath = null)}
        >
          {#each columns as column (column.index)}
            {#if column.kind === 'roots'}
              <div
                class="flex w-max min-w-48 max-w-[25vw] shrink-0 flex-col overflow-y-auto p-1"
                role="listbox"
                aria-label={$t('app.nav.root_level')}
                data-launcher-col="0"
                data-testid="app-launcher-apps"
              >
                {#each column.rows as d, i (d.root)}
                  {@const root = d.root}
                  <div
                    role="option"
                    aria-selected={activeApp === root}
                    aria-disabled={d.hidden}
                    tabindex={focusIndex(0) === i ? 0 : -1}
                    data-launcher-row
                    data-app-root={root}
                    data-hidden={d.hidden || undefined}
                    class={cn(
                      rowBase,
                      menuListHoverNeutral,
                      activeApp === root && menuListSelectedSurfaceDropdownClasses,
                      d.hidden && 'opacity-50',
                    )}
                    onfocus={() => trackFocus(0, i)}
                    onmouseenter={() =>
                      (hoverPath =
                        root === FAVORITES_ROOT
                          ? { label: $t('app.favorites.title'), href: '' }
                          : { label: rootLabel(root), href: `/${root}` })}
                    onclick={() => selectApp(root)}
                    onkeydown={(e) => handleRowKeydown(e, 0, i)}
                  >
                    <div class="flex size-5 shrink-0 items-center justify-center">
                      {#if root === FAVORITES_ROOT}
                        <GradientIcon size={14} paths={starPaths} stops={amberStops} filled stroke_width={1.5} />
                      {:else}
                        <DynamicIcon name={APP_ROOT_ICON} size={16} />
                      {/if}
                    </div>
                    <span class="min-w-0 flex-1 truncate">{rootLabel(root)}</span>
                    {#if currentRoot === root}
                      <CircleDot class="size-3.5 shrink-0 text-info" aria-hidden="true" />
                    {/if}
                    {#if root !== FAVORITES_ROOT}
                      <button
                        type="button"
                        tabindex="-1"
                        class={ctaBtn}
                        aria-label={$t('app.nav.go_to')}
                        data-testid="launcher-cta"
                        disabled={d.hidden}
                        onclick={(e) => {
                          e.stopPropagation();
                          void activateRoot(root);
                        }}
                      >
                        <GradientIcon size={16} paths={externalLinkPaths} />
                      </button>
                    {/if}
                    <ChevronRight class="size-4 shrink-0 opacity-60" aria-hidden="true" />
                  </div>
                {/each}
              </div>
            {:else if column.kind === 'nodes'}
              <div
                class="flex w-max min-w-52 max-w-[25vw] shrink-0 flex-col overflow-y-auto p-1"
                role="listbox"
                aria-label={column.index === 1 ? $t('app.nav.module') : $t('app.nav.links')}
                data-launcher-col={column.index}
                data-testid={column.index === 1 ? 'app-launcher-modules' : column.index === 2 ? 'app-launcher-pages' : undefined}
              >
                {#each column.nodes as node, i (`${column.index}:${node.kind ?? 'leaf'}:${node.id}:${i}`)}
                  {@const group = isCascadeGroup(node)}
                  {@const goLeaf = isCascadeGroup(node) ? defaultVisibleLeaf(node.children) : null}
                  {@const icon = nodeIcon(node)}
                  <div
                    role="option"
                    aria-selected={selPathIds[column.index - 1] === node.id}
                    aria-disabled={node.hidden === true || (group && !goLeaf)}
                    tabindex={focusIndex(column.index) === i ? 0 : -1}
                    data-launcher-row
                    data-node-id={node.id}
                    data-hidden={node.hidden || undefined}
                    class={cn(
                      rowBase,
                      menuListHoverNeutral,
                      selPathIds[column.index - 1] === node.id && menuListSelectedSurfaceDropdownClasses,
                      node.hidden && 'opacity-50',
                    )}
                    onfocus={() => {
                      trackFocus(column.index, i);
                      selectNodeAt(column.index, node);
                    }}
                    onclick={() => {
                      if (isCascadeGroup(node)) selectNodeAt(column.index, node);
                      else void activateNode(node);
                    }}
                    onkeydown={(e) => handleRowKeydown(e, column.index, i)}
                  >
                    <div class="flex size-5 shrink-0 items-center justify-center">
                      {#if icon}
                        <DynamicIcon name={icon} size={16} />
                      {/if}
                    </div>
                    <span class="min-w-0 flex-1 truncate">{nodeLabel(node)}</span>
                    {#if isCurrentNode(column.index, node)}
                      <CircleDot class="size-3.5 shrink-0 text-info" aria-hidden="true" />
                    {/if}
                    {#if group}
                      <button
                        type="button"
                        tabindex="-1"
                        class={ctaBtn}
                        aria-label={$t('app.nav.go_to')}
                        data-testid="launcher-cta"
                        disabled={node.hidden === true || !goLeaf}
                        onclick={(e) => {
                          e.stopPropagation();
                          void activateNode(node);
                        }}
                      >
                        <GradientIcon size={16} paths={externalLinkPaths} />
                      </button>
                      <ChevronRight class="size-4 shrink-0 opacity-60" aria-hidden="true" />
                    {/if}
                  </div>
                {:else}
                  <div class="px-2 py-1.5 text-xs text-muted-foreground">—</div>
                {/each}
              </div>
            {:else if column.kind === 'favorite-paths'}
              <!-- Inert path-placeholder column: rows are NEVER listbox
                   options, never keyboard-focusable, never clickable — they
                   exist purely as visible source-path context index-aligned
                   to the live leaf column. Do not add handlers here. -->
              <div
                class="flex w-max min-w-52 max-w-[25vw] shrink-0 flex-col overflow-y-auto p-1"
                data-launcher-col={column.index}
                data-testid="app-launcher-favorite-paths"
              >
                {#each column.pairs as pair, i (pair.leaf.href)}
                  <div
                    tabindex="-1"
                    data-launcher-row
                    class={cn(
                      'flex h-11 w-max min-w-full max-w-full items-center gap-2 rounded-md border border-transparent px-2 text-left text-sm outline-hidden select-none text-muted-foreground',
                      hoveredFavoriteIndex === i && 'bg-zinc-200/95 text-foreground dark:bg-zinc-700/70 dark:text-foreground',
                    )}
                  >
                    <span class="min-w-0 flex-1 truncate">{favoriteChainLabel(pair)}</span>
                  </div>
                {/each}
              </div>
            {:else if column.kind === 'favorite-leaves'}
              <div
                class="flex w-max min-w-52 max-w-[25vw] shrink-0 flex-col overflow-y-auto p-1"
                role="listbox"
                aria-label={$t('app.favorites.title')}
                data-launcher-col={column.index}
                data-testid="app-launcher-favorite-leaves"
              >
                {#each column.pairs as pair, i (pair.leaf.href)}
                  {@const leafNode = pair.leaf}
                  {@const icon = nodeIcon(leafNode as CascadeNode)}
                  <div
                    role="option"
                    aria-selected={false}
                    tabindex={focusIndex(column.index) === i ? 0 : -1}
                    data-launcher-row
                    data-node-id={leafNode.id}
                    class={cn(rowBase, menuListHoverNeutral)}
                    onfocus={() => trackFocus(column.index, i)}
                    onmouseenter={() => {
                      hoveredFavoriteIndex = i;
                      hoverPath = favoriteHoverPath(pair);
                    }}
                    onmouseleave={() => {
                      hoveredFavoriteIndex = null;
                    }}
                    onclick={() => void activateHref(leafNode.href)}
                    onkeydown={(e) => handleRowKeydown(e, column.index, i)}
                  >
                    <div class="flex size-5 shrink-0 items-center justify-center">
                      {#if icon}
                        <DynamicIcon name={icon} size={16} />
                      {/if}
                    </div>
                    <span class="min-w-0 flex-1 truncate">{nodeLabel(leafNode as CascadeNode)}</span>
                    {#if leafNode.href === page.url.pathname}
                      <CircleDot class="size-3.5 shrink-0 text-info" aria-hidden="true" />
                    {/if}
                    <button
                      type="button"
                      tabindex="-1"
                      class={ctaBtn}
                      aria-label={$t('app.favorites.remove')}
                      data-testid="launcher-favorite-remove"
                      onclick={(e) => {
                        e.stopPropagation();
                        removeFavorite(leafNode.href);
                      }}
                    >
                      <StarOff size={16} />
                    </button>
                  </div>
                {:else}
                  <div class="px-2 py-1.5 text-xs text-muted-foreground" data-testid="app-launcher-favorites-empty">
                    {$t('app.favorites.empty')}
                  </div>
                {/each}
              </div>
{/if}
          {/each}
        </div>
        <KeyboardHints
          class="border-t border-border bg-muted/50 px-3 py-1.5"
          data-testid="app-launcher-footer"
          hints={[
            { keys: ['↑', '↓', '←', '→'] },
            { keys: ['⏎'], label: $t('app.nav.go_to') },
            { keys: ['esc'], size: 'modifier', label: $t('app.common.close') },
          ]}
        >
          {#snippet end()}
            <div data-testid="app-launcher-show-all">
              <SwitchField
                size="sm"
                id="app-launcher-show-all-switch"
                label={$t('app.nav.show_all')}
                bind:checked={showAll}
                class="scale-[0.75] origin-right"
              />
            </div>
          {/snippet}
        </KeyboardHints>
      </Popover.Content>
    </Popover.Root>
  </Sidebar.MenuItem>
</Sidebar.Menu>
