import type { ModuleInfo } from '$lib/api-types';
import { routesCensusFromModules, type CensusRoute } from '$lib/api';
import { defaultLeafHref } from '$lib/shell/modules-shell.svelte';
import { routePatternMatches } from './access-guard';
import type { RemoteErrorKind } from '$lib/components/remote-page/remote-loader';

/**
 * resolvePageForPath — THE single path→outcome resolver behind the `(app)`
 * catch-all. Pure: takes the already-fetched `/modules` payload, returns a
 * discriminated union; the caller decides transport (`redirect`/`error` in
 * load, panels in the component). Access control is NOT its job — the layout
 * guard gates navigation before this ever runs.
 *
 * Resolution order — ONE rule set, converging the three resolver variants
 * the deleted root shims carried (is_reserved-first for `/system`,
 * enabled-first for `/crm`, redirectToModuleDefault for module prefixes):
 *
 *  1. part_of root — single-segment path matching a module's `part_of`
 *     → redirect to the `is_default` module's default leaf (verified in
 *     service_registry: settings is default+reserved, crm is default — the
 *     landing is identical to the deleted variants).
 *  2. module bare prefix — `route_prefixes` exact hit → module default
 *     leaf, or `denied` when the module exposes nothing accessible.
 *  3. declared route — exact match first, THEN template match: both
 *     `/providers/create` and `/providers/[uuid]` may match a concrete
 *     path; the exact declaration always wins so a literal page can never
 *     be swallowed as a param value.
 *     - `component_url` present → `remote` + params extracted from `[name]`
 *       segments positionally.
 *     - `component_url` absent + `kind:"dict"` + `entity` → `archetype`:
 *       the host-rendered settings dictionary (EntityDictPage).
 *     - `component_url` absent + `kind:"list"` + `entity` → `archetype`:
 *       the host-rendered entity table (EntityTablePage) — `list` IS the
 *       standard archetype declaration; static +page.svelte variants win
 *       before the catch-all ever runs, so this branch only serves
 *       service-published list routes (builtin registries).
 *     - `component_url` absent + `entity` + `page_props.form` → `archetype`:
 *       the host-rendered entity form (EntityFormPage) — the metadata-driven
 *       contract replaces a per-entity remote page.
 *     - `component_url` absent, otherwise → `error/contract`: declared-but-
 *       not-mountable (nav leaf without a route decl) — declaration drift
 *       surfaced loudly.
 *  4. nothing → `not-found` (guard whitelisted it → host surface).
 */
export type ResolvedPage =
	| { kind: 'redirect'; href: string }
	| { kind: 'remote'; decl: CensusRoute; params: Record<string, string> }
	| {
			kind: 'archetype';
			archetype: 'entity_form' | 'entity_dict' | 'entity_list' | 'explorer';
			decl: CensusRoute;
			params: Record<string, string>;
	  }
	| { kind: 'error'; error_kind: RemoteErrorKind; detail: string | null }
	| { kind: 'denied'; detail: string }
	| { kind: 'not-found' };

export function resolvePageForPath(
	pathname: string,
	modules: readonly ModuleInfo[],
): ResolvedPage {
	const seg = pathname.split('/').filter(Boolean);

	// 1. part_of root — `/system`, `/crm`, …
	if (seg.length === 1) {
		const root = seg[0];
		const owner =
			modules.find((m) => m.part_of === root && m.is_default && m.accessible !== false) ??
			modules.find((m) => m.part_of === root && m.enabled !== false && m.accessible !== false);
		if (owner) {
			const href = defaultLeafHref(owner, root);
			if (!href) {
				return {
					kind: 'denied',
					detail: `the '${root}' root exposes no page you may open`,
				};
			}
			return { kind: 'redirect', href };
		}
	}

	// 2. module bare prefix — `/system/nimue`, `/system/settings`, …
	const prefixOwner = modules.find((m) => (m.route_prefixes ?? []).includes(pathname));
	if (prefixOwner) {
		const href = defaultLeafHref(prefixOwner, seg[0] ?? '');
		if (!href) {
			return {
				kind: 'denied',
				detail: `the module at '${pathname}' exposes no page you may open`,
			};
		}
		return { kind: 'redirect', href };
	}

	// 3. declared route — exact beats template.
	const routes = routesCensusFromModules(modules);
	const decl =
		routes.find((r) => r.route === pathname) ??
		routes.find((r) => routePatternMatches(r.route, pathname));
	if (decl) {
		if (!decl.component_url) {
			if (decl.kind === 'dict' && decl.entity) {
				return {
					kind: 'archetype',
					archetype: 'entity_dict',
					decl,
					params: extractTemplateParams(decl.route, pathname),
				};
			}
			// `list` IS the host-rendered EntityTablePage archetype by
			// declaration ("the standard archetype" — see crm nav-decl).
			// Module-authored lists usually ride a static +page.svelte
			// (which wins before the catch-all); the archetype covers
			// service-published list routes with no static page — builtin
			// entity registries like /<svc>/settings/sequences.
			if (decl.kind === 'list' && decl.entity) {
				return {
					kind: 'archetype',
					archetype: 'entity_list',
					decl,
					params: extractTemplateParams(decl.route, pathname),
				};
			}
			// explorer — host-rendered file explorer archetype
			// (feature-drive-file-explorer): service declares kind explorer +
			// page_props.explorer contract; the host mounts ExplorerPage wired
			// to the service's files_* RPC surface. Zero remote chunks.
			if (decl.kind === 'explorer') {
				return {
					kind: 'archetype',
					archetype: 'explorer',
					decl,
					params: extractTemplateParams(decl.route, pathname),
				};
			}
			if (decl.entity && decl.page_props?.form) {
				return {
					kind: 'archetype',
					archetype: 'entity_form',
					decl,
					params: extractTemplateParams(decl.route, pathname),
				};
			}
			return {
				kind: 'error',
				error_kind: 'contract',
				detail: `route '${decl.route}' is declared (kind:'${decl.kind}') without component_url — no static page and no remote chunk mounts it`,
			};
		}
		return { kind: 'remote', decl, params: extractTemplateParams(decl.route, pathname) };
	}

	return { kind: 'not-found' };
}

/**
 * Positional `[name]` → concrete segment extraction — pairs with
 * `routePatternMatches` (call only on a pattern that already matched).
 */
export function extractTemplateParams(
	pattern: string,
	pathname: string,
): Record<string, string> {
	const p = pattern.split('/').filter(Boolean);
	const u = pathname.split('/').filter(Boolean);
	const params: Record<string, string> = {};
	p.forEach((s, i) => {
		if (s.startsWith('[') && s.endsWith(']')) params[s.slice(1, -1)] = u[i];
	});
	return params;
}
