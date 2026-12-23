import {
  defaultNavLeaf,
  findNavLeafByHref,
  flattenNavLeaves,
  type ModuleNavNode,
} from '@primebrick/core';
import type { ModuleInfo } from '$lib/api-types';
import { projectRootForests, type RootProjection } from '$lib/shell/nav-projection';
import { resolveModuleLabel } from '$lib/shell/module-label';

export type NavPathHit = NonNullable<ReturnType<typeof findNavLeafByHref>>;
export type NavLabelTranslator = (key: string) => string;

/**
 * Label resolver for projected owner folders. Owner folders are materialized
 * with the declaring module's `label_key`; resolving through the module keeps
 * the registry-name fallback when a dictionary has not loaded, while every
 * normal nav label stays on the single `$t` read path.
 */
export function shellNavLabelOf(
  modules: readonly ModuleInfo[],
  t: NavLabelTranslator,
): NavLabelTranslator {
  return (labelKey) => {
    const owner = modules.find((m) => m.label_key === labelKey);
    return owner ? resolveModuleLabel(owner, t) : t(labelKey);
  };
}

/** Project the discovery payload through the shell's canonical label seam. */
export function projectShellNav(
  modules: readonly ModuleInfo[],
  t: NavLabelTranslator,
): RootProjection[] {
  return projectRootForests(modules, shellNavLabelOf(modules, t));
}

/**
 * Resolve a concrete pathname against a recursive nav tree. Exact href wins;
 * otherwise the longest declared leaf prefix owns create/detail sub-routes.
 * Routing policy stays here in the FE shell — core remains exact-match tree
 * algebra. No match is `undefined`, never a guessed fallback.
 */
export function findNavPathForRoute(
  tree: readonly ModuleNavNode[],
  pathname: string,
): NavPathHit | undefined {
  const candidates = flattenNavLeaves(tree)
    .filter((leaf) => pathname === leaf.href || pathname.startsWith(`${leaf.href}/`))
    .sort((a, b) => b.href.length - a.href.length);
  const best = candidates[0];
  return best ? findNavLeafByHref(tree, best.href) : undefined;
}

/** Default visible-descendant path for an already ordered/access-filtered tree. */
export function defaultNavPath(tree: readonly ModuleNavNode[]): NavPathHit | undefined {
  const leaf = defaultNavLeaf(tree);
  return leaf ? findNavLeafByHref(tree, leaf.href) : undefined;
}

/** Resolve a pathname only inside the requested root projection. */
export function resolveProjectedPath(
  projections: readonly RootProjection[],
  root: string,
  pathname: string,
): NavPathHit | undefined {
  const projection = projections.find((candidate) => candidate.root === root);
  return projection ? findNavPathForRoute(projection.tree, pathname) : undefined;
}
