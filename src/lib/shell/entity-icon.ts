/**
 * Entity icon + plural-noun resolution — ONE derivation shared by every
 * surface that renders an entity glyph or names the entity in plural
 * (record hero, combo rows, footer nouns). Never re-implement the
 * nav-leaf/census lookup inline.
 *
 * Icon contract: the authored nav leaf pointing at the entity's censused
 * list route wins; the route's own declared `icon` is the fallback;
 * `null` for uncensused/icon-less entities — absent data → absent
 * element, never an invented default.
 *
 * Noun contract: `<ns>.entities.<entity>.plural` where ns is the owning
 * module's translations namespace (`translations_module ?? id`); entities
 * no module declares fall back to the platform `system` namespace. The
 * caller decides what an unresolved key means (usually: no noun).
 */
import { routesCensusFromModules } from '$lib/api';
import { findNavLeafByHref } from '@primebrick/core';
import { shellNav } from '$lib/shell/modules-shell.svelte';

export function resolveEntityIcon(entity: string | undefined): string | null {
	if (!entity) return null;
	const census = routesCensusFromModules(shellNav.modules);
	const listRoute = census.find((r) => r.entity === entity && (r.kind === 'list' || r.kind === 'dict'));
	if (!listRoute) return null;
	let icon: string | null = null;
	for (const m of shellNav.modules) {
		// Recursive href lookup is the core algebra — a leaf nested inside
		// virtual groups resolves exactly like a top-level one.
		const hit = findNavLeafByHref(m.nav ?? [], listRoute.route)?.leaf;
		if (hit?.icon) {
			icon = hit.icon;
			break;
		}
	}
	return icon ?? listRoute.icon ?? null;
}

export function resolveEntityPluralKey(entity: string | undefined): string | undefined {
	if (!entity) return undefined;
	const mod = shellNav.modules.find((m) => m.entities?.includes(entity));
	const ns = mod ? (mod.translations_module ?? mod.id) : 'system';
	return `${ns}.entities.${entity}.plural`;
}
