import { SvelteSet } from 'svelte/reactivity';
import { get } from 'svelte/store';
import { flattenNavLeaves } from '@primebrick/core';
import { fetchModules, registerEntityServices, ApiUnreachableError, type ModuleInfo, type ModuleNav } from '$lib/api';
import { uiLang } from '$lib/i18n/store.svelte';
import { mergeModuleDict } from '$lib/i18n';
import type { ModuleSheetDecl } from '@primebrick/ui';
import type { DeepReadonly } from '@primebrick/ui';

const _state = $state({
  loading: true,
  modules: [] as ModuleInfo[],
  unreachable: false,
  error: null as string | null,
  selected_module_id: null as string | null,
  module_nav: null as ModuleNav | null,
  module_nav_loading: false,
  module_nav_error: null as string | null,
});

const LAST_ROUTE_KEY = 'pb:shell:lastRoute';

function getLastRoute(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(LAST_ROUTE_KEY);
}

function saveLastRoute(pathname: string): void {
  if (typeof localStorage === 'undefined') return;
  // Only meaningful app pages are restorable — `/` (blank home), `/login`
  // and API paths must never overwrite the last real page, otherwise the
  // post-login restore degenerates to "always `/`".
  if (pathname === '/' || pathname.startsWith('/login') || pathname.startsWith('/api/')) return;
  localStorage.setItem(LAST_ROUTE_KEY, pathname);
}

function clearLastRoute(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(LAST_ROUTE_KEY);
}

/**
 * Pure prefix-ownership resolver: longest-prefix match wins — a module
 * declaring a specific route_prefix (e.g. job → /system/job) owns that
 * page even when it sits under a broader prefix owned by another module
 * (settings → /system). First-match would let the broad prefix swallow
 * service-owned routes. No match → `null` (neutral: no module owns the
 * route — e.g. `/` home). Shared by the shell and route loaders.
 */
export function resolveModuleIdFromPrefixes(
  modules: readonly { id: string; route_prefixes?: string[] }[],
  pathname: string,
): string | null {
  let best: { id: string; len: number } | null = null;
  for (const m of modules) {
    if (!m.route_prefixes) continue;
    for (const prefix of m.route_prefixes) {
      const matches =
        prefix === '/'
          ? pathname === '/'
          : pathname === prefix || pathname.startsWith(prefix + '/');
      if (matches && (!best || prefix.length > best.len)) {
        best = { id: m.id, len: prefix.length };
      }
    }
  }
  return best?.id ?? null;
}

function resolveModuleFromRoute(pathname: string): string | null {
  // Neutral when nothing owns the route: no module is attributed — the
  // switcher shows a neutral state instead of falsely attributing the
  // page to the reserved module.
  return resolveModuleIdFromPrefixes(_state.modules, pathname);
}

/**
 * The reserved `settings` module always renders LAST within its root
 * level, whatever the registry order. Convention on the emitted id (no
 * declaration flag): the same seam feeds the launcher column and the
 * breadcrumb module switcher, so one comparator keeps every surface
 * consistent. The sibling `*-settings` era is retired — the recursive
 * owner tree confines settings inside each module, so no `*-settings`
 * module can exist anymore.
 */
function isSettingsModule(m: { id: string }): boolean {
  return m.id === 'settings';
}

/** Stable settings-last ordering — non-settings order preserved. */
function settingsLast<T extends { id: string }>(list: T[]): T[] {
  return [...list].sort(
    (a, b) => Number(isSettingsModule(a)) - Number(isSettingsModule(b)),
  );
}

/**
 * The TRANSLATIONS module owning the route's runtime dict. Virtual
 * sibling modules (`crm-settings`) carry `translations_module` pointing
 * at the declaring service — dict fetches must resolve to it or they
 * 404 on a module code that owns no schema.
 */
function resolveDictModuleFromRoute(pathname: string): string | null {
  const moduleId = resolveModuleIdFromPrefixes(_state.modules, pathname);
  if (!moduleId) return null;
  const m = _state.modules.find((x) => x.id === moduleId);
  return m ? (m.translations_module ?? m.id) : null;
}

/**
 * Resolve a remote sheet declaration by open-sheet key (`<module>.<name>`)
 * across every discovered module's `sheets[]` — the declarations arrive
 * inside the `/modules` payload already access-filtered server-side, so a
 * resolved decl is always one this user may open. `null` = no module
 * declared that key (or discovery hasn't landed yet).
 */
export function resolveRemoteSheetDecl(key: string): ModuleSheetDecl | null {
  for (const m of _state.modules) {
    const decl = m.sheets?.find((s) => s.key === key);
    if (decl) return decl;
  }
  return null;
}

/** First path segment — the root level a href lives under. */
function rootOfPath(href: string): string {
  return href.split('/').filter(Boolean)[0] ?? '';
}

/**
 * GOTO(module, root) target — the declared `default` leaf when it lives
 * under this root AND survived access filtering, else the first
 * accessible leaf under the root. `undefined` when nothing is navigable
 * there — the module is routing-domain only in that root. Leaf-only
 * flattening is the core algebra (`@primebrick/core`) — groups are
 * hrefless structure and never enter route logic.
 */
export function defaultLeafHref(
  mod: Pick<ModuleInfo, 'nav'>,
  root: string,
): string | undefined {
  const leaves = flattenNavLeaves(mod.nav ?? []).filter(
    (l) => rootOfPath(l.href) === root,
  );
  return leaves.find((l) => l.default === true)?.href ?? leaves[0]?.href;
}

/**
 * Distinct NAVIGABLE root levels — 'system' first (the platform root),
 * the rest alphabetical. A root appears only when at least one module
 * has an accessible leaf under it; declared prefixes that own no
 * navigable page stay in the routing domain, not the launcher.
 */
function listRoots(modules: readonly ModuleInfo[]): string[] {
  const set = new SvelteSet<string>();
  for (const m of modules) {
    if (m.enabled === false || m.accessible === false) continue;
    for (const l of flattenNavLeaves(m.nav ?? [])) set.add(rootOfPath(l.href));
  }
  // Plain alpha membership list — DISPLAY ordering (business alpha by
  // resolved label, System last, favorites first) is centralized in
  // `compareNavRootEntries` (nav-projection) and applied at render after
  // the hidden/reveal merge. Never re-add a system-first special case
  // here: that legacy inversion is what the redesign retires.
  return [...set].sort((a, b) => a.localeCompare(b));
}

export const shellNav = {
  get state(): DeepReadonly<typeof _state> { return _state as DeepReadonly<typeof _state>; },
  get loading() { return _state.loading; },
  get modules() { return _state.modules; },
  get unreachable() { return _state.unreachable; },
  get error() { return _state.error ?? undefined; },
  get selectedModuleId() { return _state.selected_module_id; },
  get moduleNav() { return _state.module_nav; },
  get moduleNavLoading() { return _state.module_nav_loading; },
  get moduleNavError() { return _state.module_nav_error ?? undefined; },
  /** Root levels present in the registry (e.g. ['system', 'crm']). */
  get roots(): string[] { return listRoots(_state.modules); },
  /** The selected module's root level — 'system' when nothing is selected
   *  (the platform root is the shell's neutral level). */
  get selectedRoot(): string {
    return _state.modules.find((m) => m.id === _state.selected_module_id)?.part_of ?? 'system';
  },
  /**
   * Root level for a ROUTE — the URL's first segment when it is a known
   * root (a crm page under /system/crm/* reports 'system', not 'crm');
   * falls back to the selected module's `part_of` for rootless paths.
   * Drives breadcrumb/app-switcher highlight: the shown app is where the
   * page lives, not where its module is registered.
   */
  rootForRoute(pathname: string): string {
    const seg = pathname.split('/').filter(Boolean)[0];
    if (seg && this.roots.includes(seg)) return seg;
    return this.selectedRoot;
  },
  /** Modules NAVIGABLE under a root level — the access-filtered nav has
   *  at least one leaf under that root. Prefix-only membership is
   *  routing-domain (the module owns URLs there but has nothing to
   *  navigate to). Settings-family modules always sort last. */
  modulesForRoot(root: string): ModuleInfo[] {
    return settingsLast(
      _state.modules.filter(
        (m) =>
          m.accessible !== false &&
          flattenNavLeaves(m.nav ?? []).some((l) => rootOfPath(l.href) === root),
      ),
    );
  },
  /** Modules that declare surface under `root` but have ZERO accessible
   *  leaves (`accessible:false`) — the launcher reveal switch renders
   *  them disabled; never navigable. Settings-family last like the
   *  navigable list. */
  inaccessibleModulesForRoot(root: string): ModuleInfo[] {
    return settingsLast(
      _state.modules.filter(
        (m) =>
          m.accessible === false &&
          (m.route_prefixes ?? []).some((p) => rootOfPath(p) === root),
      ),
    );
  },
  /** Declared default module for a root — `is_default` among `part_of`
   *  members (the claim is for the module's OWN root), else first member. */
  defaultModuleForRoot(root: string): ModuleInfo | undefined {
    const members = this.modulesForRoot(root);
    return members.find((m) => m.part_of === root && m.is_default) ?? members[0];
  },
  loadShellNav,
  selectModule,
  reloadModuleNav,
  syncModuleFromRoute,
  resolveModuleFromRoute,
  resolveDictModuleFromRoute,
  getLastRoute,
  saveLastRoute,
  clearLastRoute,
};

export { loadShellNav };

/**
 * Language the current census' `labels` seed was resolved in — a uiLang
 * change must re-fetch so nav labels follow the new language.
 */
let _censusLang: string | null = null;

/**
 * Concurrent callers share one census fetch — the (app) layout gate,
 * AppShell's onMount and resolveSafePage can all fire during the first
 * load. Each run owns an AbortController: a uiLang change aborts the
 * in-flight request, frees the slot, and starts a fresh fetch for the
 * selected language. The ownership check in `finally` keeps a superseded
 * run from clobbering the flags of the run that replaced it.
 *
 * Declared before the uiLang subscriber: svelte `subscribe` invokes the
 * callback synchronously at module init — earlier declarations would be
 * a TDZ trap.
 */
let _censusInflight: Promise<void> | null = null;
let _censusAbort: AbortController | null = null;

// The census is the labels' carrier — when the UI language changes the
// seed must be re-resolved for the new language, otherwise nav labels of
// never-visited modules would stay in the previous language. A change
// landing mid-flight VOIDS the stale-lang request (abort) and fires the
// correct GET immediately — the aborted response never lands. Skipped
// only when no census exists yet and none is in-flight (the upcoming
// first fetch reads the fresh lang anyway).
if (typeof window !== 'undefined') {
  uiLang.subscribe((lang) => {
    if (lang === _censusLang) return;
    if (_censusInflight) {
      _censusAbort?.abort();
      _censusInflight = null;
    } else if (_state.modules.length === 0) {
      return;
    }
    void loadShellNav();
  });
}

function loadShellNav(): Promise<void> {
  _censusInflight ??= _runCensus();
  return _censusInflight;
}

async function _runCensus(): Promise<void> {
  const ctrl = (_censusAbort = new AbortController());
  _state.loading = true;
  _state.error = null;
  try {
    const lang = get(uiLang);
    const doc = await fetchModules(lang, { signal: ctrl.signal });
    // The labels seed rides the SAME merge path every module dictionary
    // uses — `$t` stays the only read path, `_mergedDicts` the only store.
    mergeModuleDict(lang, doc.labels);
    _censusLang = lang;
    _state.modules = doc.modules;
    // The entity→service map is census-derived (module.entities) — the
    // ref-sheet/api-prefix resolution reads it from the first fetch.
    registerEntityServices(
      doc.modules.flatMap((m) => (m.entities ?? []).map((e) => [e, m.id] as const)),
    );
    _state.unreachable = false;
  } catch (e) {
    // Superseded by a newer census (uiLang change aborted this request) —
    // the replacement run owns the state; land nothing here.
    if (ctrl.signal.aborted) return;
    if (e instanceof ApiUnreachableError) {
      _state.unreachable = true;
      _state.error = null;
    } else {
      _state.unreachable = false;
      _state.error = e instanceof Error ? e.message : 'Failed to load modules';
    }
  } finally {
    if (_censusAbort === ctrl) {
      _censusAbort = null;
      _censusInflight = null;
      _state.loading = false;
    }
  }
}

async function selectModule(moduleId: string): Promise<void> {
  if (_state.selected_module_id === moduleId && _state.module_nav) return;
  _state.selected_module_id = moduleId;
  _state.module_nav_error = null;
  // No fetch — the discovery payload already embeds every reachable
  // module's nav + routes (access-filtered server-side). The nav is
  // available from the first paint, not a second request later.
  const mod = _state.modules.find((m) => m.id === moduleId);
  // A page-less module (headless service) yields an empty nav, not an error.
  _state.module_nav = mod ? { module: mod.id, nav: mod.nav ?? [], routes: mod.routes } : null;
  _state.module_nav_error = mod ? null : `Unknown or unreachable module '${moduleId}'`;
  _state.module_nav_loading = false;
}

async function reloadModuleNav(): Promise<void> {
  const id = _state.selected_module_id;
  _state.selected_module_id = null;
  _state.module_nav = null;
  // The nav lives inside the discovery payload — a real reload re-fetches
  // it, then re-derives the selection.
  await loadShellNav();
  if (id) await selectModule(id);
}

async function syncModuleFromRoute(pathname: string): Promise<void> {
  if (_state.loading || _state.modules.length === 0) return;
  const moduleId = resolveModuleFromRoute(pathname);
  if (moduleId === _state.selected_module_id) return;
  if (moduleId) {
    await selectModule(moduleId);
    return;
  }
  // No module owns this route → neutral selection, no stale attribution.
  _state.selected_module_id = null;
  _state.module_nav = null;
  _state.module_nav_error = null;
  _state.module_nav_loading = false;
}
