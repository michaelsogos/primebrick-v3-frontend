import type { AppBreadcrumbSegment } from './types';
import { defaultNavLeaf, isNavGroup, type ModuleNavNode } from '@primebrick/core';
import { shellNav } from '$lib/shell/modules-shell.svelte';
import { resolveModuleLabel } from '$lib/shell/module-label';
import { findNavPathForRoute, projectShellNav } from '$lib/shell/nav-paths';
import type { RootProjection } from '$lib/shell/nav-projection';

function nodeLabel(
  node: ModuleNavNode,
  projection: RootProjection,
  t: (key: string) => string,
): string {
  if (isNavGroup(node)) {
    const owner = projection.owner_folders[node.id];
    if (owner) return resolveModuleLabel(owner, t);
  }
  return t(node.label_key);
}

function nodeHref(node: ModuleNavNode): string | undefined {
  return isNavGroup(node) ? defaultNavLeaf(node.children)?.href : node.href;
}

/**
 * Recursive breadcrumb segments over the same projected virtual tree consumed
 * by the launcher. Every ancestor group and the terminal nav leaf remains a
 * clickable sibling combo-select. Group items are hrefless in the tree; the
 * menu item target is resolved here to that group's default visible
 * descendant leaf after ordering/access filtering.
 */
export function moduleBreadcrumbSegments(args: {
  pathname: string;
  t: (key: string) => string;
}): AppBreadcrumbSegment[] {
  const root = shellNav.rootForRoute(args.pathname);
  const projections = projectShellNav(shellNav.modules, args.t);
  const projection = projections.find((candidate) => candidate.root === root);
  if (!projection) return [];

  const hit = findNavPathForRoute(projection.tree, args.pathname);
  if (!hit) return [];

  const segments: AppBreadcrumbSegment[] = [];
  let siblings: readonly ModuleNavNode[] = projection.tree;
  for (const node of [...hit.ancestors, hit.leaf] as ModuleNavNode[]) {
    const items = siblings
      .map((sibling) => ({
        label: nodeLabel(sibling, projection, args.t),
        href: nodeHref(sibling),
        icon: sibling.icon,
        current: sibling.id === node.id,
      }))
      .filter((item): item is typeof item & { href: string } => !!item.href);
    const label = nodeLabel(node, projection, args.t);
    segments.push({
      kind: 'menu',
      label,
      icon: node.icon,
      menuAriaLabel: label,
      items: items.length > 0 ? items : [{ label, href: nodeHref(node) ?? '/', icon: node.icon, current: true }],
    });
    siblings = isNavGroup(node) ? node.children : [];
  }
  return segments;
}
