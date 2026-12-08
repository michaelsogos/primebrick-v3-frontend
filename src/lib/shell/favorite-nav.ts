/**
 * Favorites path|leaf pair synthesis — w4f-redesign option A, parent plan
 * `feature-nav-virtual-groups-redesign`. Favorites stay href-only in storage;
 * this pure helper resolves each stored href against the projected visible
 * trees and synthesizes one pair per favorite: the source chain (synthetic
 * source-root group + real ancestors — carried as nodes for render-time label
 * resolution, never pre-joined strings) and the terminal leaf clone with the
 * concrete stored href. Orphan favorites stay stored but never produce a
 * pair; duplicates collapse by href; non-favorited siblings are never cloned.
 * Storage order is preserved verbatim — chronological insertion order.
 */
import { type ModuleNavGroup, type ModuleNavLink } from '@primebrick/core';
import { findNavPathForRoute } from '$lib/shell/nav-paths';
import type { RootProjection } from '$lib/shell/nav-projection';

export type FavoriteLeaf = ModuleNavLink & { favorite_terminal?: boolean };
export type FavoriteNode = FavoriteLeaf | (Omit<ModuleNavGroup, 'children'> & { children: FavoriteNode[] });

export type FavoritePair = {
  /** Synthetic source-root group first, then the real ancestor chain — nodes,
   *  never pre-joined strings: labels resolve at render through the canonical
   *  seams ($t + ownerFolderOf). */
  chain: FavoriteNode[];
  /** Terminal leaf clone carrying the concrete stored href and the
   *  favorite_terminal marker — the only row with the remove affordance. */
  leaf: FavoriteLeaf;
};

/** Synthetic source-root group id — namespaced so it can never collide with
 *  real group ids declared by modules. */
function sourceRootGroupId(root: string): string {
  return `__favroot:${root}`;
}

function firstSegment(href: string): string {
  return href.replace(/^\/+/, '').split('/')[0] ?? '';
}

/**
 * Synthesize the ordered favorite pairs from stored hrefs and the projected
 * visible trees. Pure: consumes projections, never queries storage nor
 * translates labels.
 */
export function synthesizeFavoritePairs(
  projections: readonly RootProjection[],
  favoriteHrefs: readonly string[],
): FavoritePair[] {
  const pairs: FavoritePair[] = [];
  const seen = new Set<string>();
  for (const href of favoriteHrefs) {
    if (seen.has(href)) continue;
    seen.add(href);
    const root = firstSegment(href);
    const projection = projections.find((candidate) => candidate.root === root);
    if (!projection) continue;
    const hit = findNavPathForRoute(projection.tree, href);
    if (!hit) continue;
    const rootGroup: FavoriteNode = {
      id: sourceRootGroupId(root),
      kind: 'group',
      label_key: `app.nav.roots.${root}`,
      children: [],
    } as FavoriteNode;
    const ancestors = hit.ancestors.map((ancestor) => ({
      ...ancestor,
      children: [],
    })) as unknown as FavoriteNode[];
    const exact = hit.leaf.href === href;
    const terminal: FavoriteLeaf = {
      ...hit.leaf,
      id: exact ? hit.leaf.id : `${hit.leaf.id}@${href}`,
      href,
      favorite_terminal: true,
    };
    pairs.push({ chain: [rootGroup, ...ancestors], leaf: terminal });
  }
  return pairs;
}
