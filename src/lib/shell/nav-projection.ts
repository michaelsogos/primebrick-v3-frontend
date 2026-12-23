/**
 * Virtual root tree projection — parent plan `feature-nav-virtual-groups-redesign`
 * section B5. The modules payload arrives as per-module recursive forests;
 * this module composes them into the per-root virtual trees the shell
 * surfaces render:
 *
 * - **self-rooted modules** (`part_of === id`) fuse their tree directly at
 *   level 2 of their root — no owner folder, no duplicated bucket: the
 *   `CRM › CRM` class of duplication is impossible by construction.
 * - **System-participating modules** (`part_of === "system"`) wrap their
 *   tree in a virtual owner folder at level 2 of the shared System root.
 *   The folder carries the module id and is resolvable to its module
 *   through `owner_folders` — label/icon resolution stays with the render
 *   layer (`resolveModuleLabel`).
 * - **the reserved settings module** projects as exactly one
 *   `global_settings` / `Impostazioni Globali` folder — never as an owner
 *   folder, never duplicated.
 * - **hidden nav** projects as a parallel recursive forest — never merged
 *   into the visible tree; the reveal merge is a render-layer composition.
 *
 * Ordering inside each forest is the core algebra `sortNavNodes` (pin
 * positions first, alpha-by-label for unpinned siblings) — the label
 * resolver is injected by the caller, vertical policy stays out of core.
 * Root-level ordering is centralized in {@link compareNavRootEntries} —
 * applied to the final rendered list AFTER the hidden/reveal merge.
 */
import {
  SYSTEM_ROOT,
  SYSTEM_SETTINGS_GROUP_ID,
  SYSTEM_SETTINGS_GROUP_LABEL_KEY,
  defaultNavLeaf,
  isNavGroup,
  sortNavNodes,
  type ModuleNavNode,
} from '@primebrick/core';
import type { ModuleInfo } from '$lib/api-types';

/** Owner folders sort alpha, but the platform `Impostazioni Globali`
 *  folder is clamped last inside the System root (parent refinement:
 *  "owner folders alpha with settings/global settings clamped last"). */
function clampGlobalSettingsLast(nodes: ModuleNavNode[]): ModuleNavNode[] {
  const idx = nodes.findIndex((n) => isNavGroup(n) && n.id === SYSTEM_SETTINGS_GROUP_ID);
  if (idx < 0 || idx === nodes.length - 1) return nodes;
  return [...nodes.slice(0, idx), ...nodes.slice(idx + 1), nodes[idx]];
}

export type RootProjection = {
  /** The root level — first route segment (`crm`, `system`, …). */
  root: string;
  /** Visible recursive forest, level 2 onward. */
  tree: ModuleNavNode[];
  /** Hidden parallel recursive forest — reveal-mode source. */
  hidden_tree: ModuleNavNode[];
  /** Owner-folder group id → declaring module — the render layer resolves
   *  labels/icons through `resolveModuleLabel` instead of inventing keys. */
  owner_folders: Record<string, ModuleInfo>;
};

function projectModuleTree(
  m: ModuleInfo,
  nav: ModuleNavNode[] | undefined,
  ownerFolders: Record<string, ModuleInfo>,
): ModuleNavNode[] {
  const tree = nav ?? [];
  if (tree.length === 0) return [];
  // Self-rooted: the tree fuses directly — the module IS the root.
  if (m.part_of === m.id) return [...tree];
  if (m.part_of === SYSTEM_ROOT) {
    if (m.is_reserved) {
      return [
        {
          kind: 'group',
          id: SYSTEM_SETTINGS_GROUP_ID,
          label_key: SYSTEM_SETTINGS_GROUP_LABEL_KEY,
          ...(m.icon ? { icon: m.icon } : {}),
          children: [...tree],
        },
      ];
    }
    ownerFolders[m.id] = m;
    return [
      {
        kind: 'group',
        id: m.id,
        label_key: m.label_key ?? m.name,
        ...(m.icon ? { icon: m.icon } : {}),
        children: [...tree],
      },
    ];
  }
  // Foreign part_of values are illegal by contract (parent plan: part_of
  // is either the module's own code or "system") — the BE discovery
  // validator rejects them upstream. Defensive: treat as self-rooted
  // fusion so a payload violation degrades visible, never crashes.
  return [...tree];
}

/**
 * Project the modules payload into per-root virtual forests. Modules that
 * are disabled or own no nav contribute nothing; roots emerge only from
 * actual projected content. Pure — no mutation of the input payload.
 */
export function projectRootForests(
  modules: readonly ModuleInfo[],
  labelOf: (labelKey: string) => string,
): RootProjection[] {
  const byRoot = new Map<string, RootProjection>();
  for (const m of modules) {
    if (m.enabled === false) continue;
    const ownerFolders: Record<string, ModuleInfo> = {};
    const visible = projectModuleTree(m, m.nav, ownerFolders);
    const hiddenOwnerFolders: Record<string, ModuleInfo> = {};
    const hidden = projectModuleTree(m, m.nav_hidden, hiddenOwnerFolders);
    if (visible.length === 0 && hidden.length === 0) continue;
    const existing = byRoot.get(m.part_of) ?? {
      root: m.part_of,
      tree: [],
      hidden_tree: [],
      owner_folders: {},
    };
    existing.tree.push(...visible);
    existing.hidden_tree.push(...hidden);
    Object.assign(existing.owner_folders, ownerFolders, hiddenOwnerFolders);
    byRoot.set(m.part_of, existing);
  }
  return [...byRoot.values()].map((p) => ({
    ...p,
    tree: p.root === SYSTEM_ROOT ? clampGlobalSettingsLast(sortNavNodes(p.tree, labelOf)) : sortNavNodes(p.tree, labelOf),
    hidden_tree: p.root === SYSTEM_ROOT ? clampGlobalSettingsLast(sortNavNodes(p.hidden_tree, labelOf)) : sortNavNodes(p.hidden_tree, labelOf),
  }));
}

/**
 * Centralized root ordering — parent plan A11: business roots alphabetical
 * by RESOLVED label, System always last. The favorites pseudo-root is not
 * part of this comparator: it is prepended positionally by the launcher.
 * Applied to the final rendered list AFTER hidden/reveal roots merge, so
 * reveal mode can never resurrect the legacy system-first inversion.
 * Ties fall back to the root id — ordering is total and deterministic.
 */
export function compareNavRootEntries(
  a: { root: string },
  b: { root: string },
): number {
  const aSys = a.root === SYSTEM_ROOT;
  const bSys = b.root === SYSTEM_ROOT;
  if (aSys !== bSys) return aSys ? 1 : -1;
  // Parent plan A10: business roots alphabetical BY ROOT ID — the existing
  // deterministic ordering, independent of translation resolution.
  return a.root.localeCompare(b.root);
}

/**
 * The `/` landing — the root-scope application of the same default algebra
 * every nav level already uses (user-ratified 2026-12-12: "c'è sempre un
 * default per tutti i livelli"). Roots scan in canonical order (business
 * alpha, System last); the first root whose forest yields a leaf wins, and
 * inside the forest the resolution is the group go-to semantics verbatim —
 * `default:true` first, otherwise the first leaf in tree order. Pure over
 * already-built projections; `undefined` when nothing is navigable at all.
 */
export function projectHomeLeaf(projections: readonly RootProjection[]): string | undefined {
  const ordered = [...projections].sort(compareNavRootEntries);
  for (const projection of ordered) {
    const leaf = defaultNavLeaf(projection.tree);
    if (leaf) return leaf.href;
  }
  return undefined;
}
