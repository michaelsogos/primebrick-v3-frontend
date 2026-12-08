/**
 * Favorites full source-path synthesis — parent plan
 * `feature-nav-virtual-groups-redesign` w4f. Favorites stay href-only in
 * storage; this pure helper resolves each stored href against the projected
 * visible trees and synthesizes the sparse forest the recursive cascade
 * consumes — synthetic source-root groups at level 1, real ancestor chains
 * below, terminal leaves cloned with the concrete stored href. Orphan
 * favorites stay stored but never enter the forest; non-favorited siblings
 * are never cloned.
 */
import {
  isNavGroup,
  type ModuleNavGroup,
  type ModuleNavLink,
  type ModuleNavNode,
} from '@primebrick/core';
import { findNavPathForRoute } from '$lib/shell/nav-paths';
import type { RootProjection } from '$lib/shell/nav-projection';

export type FavoriteLeaf = ModuleNavLink & { favorite_terminal?: boolean };
export type FavoriteNode = FavoriteLeaf | (Omit<ModuleNavGroup, 'children'> & { children: FavoriteNode[] });

/** Synthetic source-root group id — namespaced so it can never collide with
 *  real group ids declared by modules. */
function sourceRootGroupId(root: string): string {
  return `__favroot:${root}`;
}

function firstSegment(href: string): string {
  return href.replace(/^\/+/, '').split('/')[0] ?? '';
}

function sameSlot(a: FavoriteNode, b: FavoriteNode): boolean {
  return a.id === b.id && isNavGroup(a as ModuleNavNode) === isNavGroup(b as ModuleNavNode);
}

/** Insert one chain (root group → ancestors → terminal leaf) into the sparse
 *  forest, merging nodes by recursive path identity (kind + id) so shared
 *  ancestors across favorites collapse into one branch. */
function insertChain(scope: FavoriteNode[], chain: FavoriteNode[]): void {
  if (chain.length === 0) return;
  const [head, ...rest] = chain;
  const existing = scope.find((node) => sameSlot(node, head));
  if (!existing) {
    if (rest.length > 0 && isNavGroup(head as ModuleNavNode)) {
      insertChain((head as ModuleNavGroup & { children: FavoriteNode[] }).children, rest);
    }
    scope.push(head);
    return;
  }
  if (isNavGroup(existing as ModuleNavNode) && isNavGroup(head as ModuleNavNode) && rest.length > 0) {
    insertChain((existing as ModuleNavGroup & { children: FavoriteNode[] }).children, rest);
  }
}

/**
 * Synthesize the sparse favorites forest from stored hrefs and the projected
 * visible trees. Pure: consumes projections, never queries storage nor
 * translates labels.
 */
export function synthesizeFavoriteForest(
  projections: readonly RootProjection[],
  favoriteHrefs: readonly string[],
): FavoriteNode[] {
  const forest: FavoriteNode[] = [];
  for (const href of favoriteHrefs) {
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
    insertChain(forest, [rootGroup, ...ancestors, terminal]);
  }
  return forest;
}
