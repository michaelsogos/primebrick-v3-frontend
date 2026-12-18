import { describe, it, expect } from 'vitest';
import {
  projectRootForests,
  compareNavRootEntries,
  projectHomeLeaf,
} from '$lib/shell/nav-projection';
import {
  SYSTEM_SETTINGS_GROUP_ID,
  SYSTEM_SETTINGS_GROUP_LABEL_KEY,
  flattenNavLeaves,
  isNavGroup,
  type ModuleNavNode,
} from '@primebrick/core';
import type { ModuleInfo } from '$lib/api-types';

/** Identity resolver — tests assert structure, not translations. */
const labelOf = (k: string) => k;

function leaf(id: string, href: string, order?: number): ModuleNavNode {
  return { kind: 'leaf', id, href, label_key: `app.nav.test.${id}`, ...(order != null ? { order } : {}) };
}

function group(id: string, children: ModuleNavNode[], order?: number): ModuleNavNode {
  return { kind: 'group', id, label_key: `app.nav.test.${id}`, children, ...(order != null ? { order } : {}) };
}

function mod(partial: Partial<ModuleInfo> & Pick<ModuleInfo, 'id' | 'part_of'>): ModuleInfo {
  return {
    name: partial.id,
    enabled: true,
    ...partial,
  } as ModuleInfo;
}

describe('projectRootForests — virtual root tree projection (parent plan B5)', () => {
  it('self-rooted modules fuse their tree directly at level 2 — no owner folder', () => {
    const crm = mod({
      id: 'crm',
      part_of: 'crm',
      nav: [group('customer_management', [leaf('customers', '/crm/customers')])],
    });
    const out = projectRootForests([crm], labelOf);
    const proj = out.find((p) => p.root === 'crm');
    expect(proj, 'crm root projected').toBeDefined();
    // fusion: the group sits at the forest top level — no wrapper folder
    expect(proj!.tree.some((n) => isNavGroup(n) && n.id === 'customer_management')).toBe(true);
    expect(proj!.tree.some((n) => isNavGroup(n) && n.id === 'crm'), 'no self owner folder').toBe(false);
    expect(Object.keys(proj!.owner_folders)).toHaveLength(0);
  });

  it('system-participating modules wrap in a virtual owner folder carrying the module id', () => {
    const job = mod({
      id: 'chancellor',
      part_of: 'system',
      label_key: 'chancellor.module.name',
      nav: [leaf('jobs', '/system/chancellor/jobs')],
    });
    const out = projectRootForests([job], labelOf);
    const proj = out.find((p) => p.root === 'system');
    expect(proj).toBeDefined();
    const folder = proj!.tree.find((n) => isNavGroup(n) && n.id === 'chancellor');
    expect(folder, 'owner folder projected at level 2').toBeDefined();
    expect(isNavGroup(folder!) && folder!.children.some((n) => !isNavGroup(n) && n.href === '/system/chancellor/jobs')).toBe(true);
    expect(proj!.owner_folders['chancellor']?.id, 'owner folder resolvable to its module').toBe('chancellor');
  });

  it('the reserved settings module projects as exactly one global_settings folder', () => {
    const settings = mod({
      id: 'settings',
      part_of: 'system',
      is_reserved: true,
      nav: [leaf('users', '/system/settings/users')],
    });
    const out = projectRootForests([settings], labelOf);
    const proj = out.find((p) => p.root === 'system');
    const folders = proj!.tree.filter((n) => isNavGroup(n) && n.id === SYSTEM_SETTINGS_GROUP_ID);
    expect(folders, 'exactly one Impostazioni Globali').toHaveLength(1);
    expect(isNavGroup(folders[0]) && folders[0].label_key).toBe(SYSTEM_SETTINGS_GROUP_LABEL_KEY);
    expect(isNavGroup(folders[0]) && folders[0].children.some((n) => !isNavGroup(n) && n.href === '/system/settings/users')).toBe(true);
    // never doubles as an owner folder
    expect(proj!.tree.some((n) => isNavGroup(n) && n.id === 'settings')).toBe(false);
  });

  it('owner folders and global_settings coexist under the shared System root', () => {
    const job = mod({ id: 'chancellor', part_of: 'system', label_key: 'app.nav.test.job', nav: [leaf('jobs', '/system/chancellor/jobs')] });
    const settings = mod({ id: 'settings', part_of: 'system', is_reserved: true, nav: [leaf('users', '/system/settings/users')] });
    const out = projectRootForests([job, settings], labelOf);
    const proj = out.find((p) => p.root === 'system');
    const ids = proj!.tree.filter(isNavGroup).map((n) => n.id);
    expect(ids).toContain('chancellor');
    expect(ids).toContain(SYSTEM_SETTINGS_GROUP_ID);
  });

  it('hidden forest projects as a parallel recursive forest — never merged into the visible tree', () => {
    const crm = mod({
      id: 'crm',
      part_of: 'crm',
      nav: [leaf('customers', '/crm/customers')],
      nav_hidden: [group('hidden_grp', [leaf('secret', '/crm/secret')])],
    });
    const out = projectRootForests([crm], labelOf);
    const proj = out.find((p) => p.root === 'crm')!;
    expect(flattenNavLeaves(proj.tree).map((l) => l.href)).not.toContain('/crm/secret');
    expect(flattenNavLeaves(proj.hidden_tree).map((l) => l.href)).toContain('/crm/secret');
  });

  it('groups never leak into leaf space — projection preserves the recursive shape', () => {
    const crm = mod({
      id: 'crm',
      part_of: 'crm',
      nav: [group('outer', [group('inner', [leaf('deep', '/crm/deep')])])],
    });
    const proj = projectRootForests([crm], labelOf).find((p) => p.root === 'crm')!;
    const leaves = flattenNavLeaves(proj.tree);
    expect(leaves).toHaveLength(1);
    expect(leaves[0].href).toBe('/crm/deep');
    expect(leaves.every((l) => typeof l.href === 'string'), 'every flattened node is a leaf').toBe(true);
  });

  it('skips disabled/inaccessible modules and roots with no visible tree still project when hidden exists only when navigable', () => {
    const dead = mod({ id: 'dead', part_of: 'dead', enabled: false, nav: [leaf('x', '/dead/x')] });
    const out = projectRootForests([dead], labelOf);
    expect(out.find((p) => p.root === 'dead'), 'disabled module contributes no root').toBeUndefined();
  });
});

describe('compareNavRootEntries — centralized root ordering (parent plan A10)', () => {
  it('business roots sort alphabetically BY ROOT ID, system lands last', () => {
    const entries = [{ root: 'system' }, { root: 'wms' }, { root: 'crm' }];
    const sorted = [...entries].sort(compareNavRootEntries);
    expect(sorted.map((e) => e.root)).toEqual(['crm', 'wms', 'system']);
  });

  it('system-last holds regardless of root id alphabetics', () => {
    const entries = [{ root: 'system' }, { root: 'zzz' }];
    const sorted = [...entries].sort(compareNavRootEntries);
    expect(sorted.map((e) => e.root)).toEqual(['zzz', 'system']);
  });

  it('ordering is translation-independent — ids, never resolved labels', () => {
    // A10: "alphabetically by root id (existing deterministic ordering)" —
    // no label resolution enters the comparator, so reordering can never
    // flicker with locale switches.
    const entries = [{ root: 'b2b' }, { root: 'crm' }, { root: 'system' }];
    expect([...entries].sort(compareNavRootEntries).map((e) => e.root)).toEqual(['b2b', 'crm', 'system']);
  });
});

describe('global_settings clamp — owner folders alpha, Impostazioni Globali last', () => {
  it('global_settings clamps last inside the System root even when alpha would place it first', () => {
    const job = mod({ id: 'chancellor', part_of: 'system', label_key: 'app.nav.test.job', nav: [leaf('jobs', '/system/chancellor/jobs')] });
    const settings = mod({ id: 'settings', part_of: 'system', is_reserved: true, nav: [leaf('users', '/system/settings/users')] });
    const proj = projectRootForests([settings, job], labelOf).find((p) => p.root === 'system')!;
    const ids = proj.tree.filter(isNavGroup).map((n) => n.id);
    expect(ids[ids.length - 1], 'Impostazioni Globali is the last System folder').toBe(SYSTEM_SETTINGS_GROUP_ID);
    expect(ids[0]).toBe('chancellor');
  });
});

describe('projectHomeLeaf — the `/` landing algebra (user-ratified 2026-12-12)', () => {
  const leafD = (id: string, href: string, extra: Partial<Extract<ModuleNavNode, { href: string }>> = {}): ModuleNavNode =>
    ({ kind: 'leaf', id, href, label_key: `app.nav.test.${id}`, ...extra }) as ModuleNavNode;

  it('the default:true leaf wins inside the first canonical root — even nested and not first', () => {
    const crm = mod({
      id: 'crm',
      part_of: 'crm',
      nav: [group('ops', [leafD('a', '/crm/a'), leafD('b', '/crm/b', { default: true })])],
    });
    expect(projectHomeLeaf(projectRootForests([crm], labelOf))).toBe('/crm/b');
  });

  it('business roots win over system — system is always the last resort', () => {
    const crm = mod({ id: 'crm', part_of: 'crm', nav: [leafD('customers', '/crm/customers', { default: true })] });
    const settings = mod({ id: 'settings', part_of: 'system', is_reserved: true, nav: [leafD('users', '/system/settings/users', { default: true })] });
    expect(projectHomeLeaf(projectRootForests([settings, crm], labelOf))).toBe('/crm/customers');
  });

  it('a system-only install lands on the system default leaf', () => {
    const settings = mod({ id: 'settings', part_of: 'system', is_reserved: true, nav: [leafD('users', '/system/settings/users', { default: true })] });
    const job = mod({ id: 'chancellor', part_of: 'system', nav: [leafD('jobs', '/system/chancellor/jobs')] });
    expect(projectHomeLeaf(projectRootForests([job, settings], labelOf))).toBe('/system/settings/users');
  });

  it('multiple business roots scan alpha by root id — the first one wins', () => {
    const wms = mod({ id: 'wms', part_of: 'wms', nav: [leafD('stock', '/wms/stock', { default: true })] });
    const crm = mod({ id: 'crm', part_of: 'crm', nav: [leafD('customers', '/crm/customers', { default: true })] });
    expect(projectHomeLeaf(projectRootForests([wms, crm], labelOf))).toBe('/crm/customers');
  });

  it('a root whose visible forest is empty is skipped — the next canonical root resolves', () => {
    // `aaa` sorts first but contributes only hidden nav: its visible tree is
    // empty, so the scan must fall through instead of stranding the landing.
    const aaa = mod({ id: 'aaa', part_of: 'aaa', nav: [], nav_hidden: [leafD('secret', '/aaa/secret')] });
    const crm = mod({ id: 'crm', part_of: 'crm', nav: [leafD('customers', '/crm/customers', { default: true })] });
    expect(projectHomeLeaf(projectRootForests([aaa, crm], labelOf))).toBe('/crm/customers');
  });

  it('without any default:true the first leaf in canonical tree order wins', () => {
    const crm = mod({
      id: 'crm',
      part_of: 'crm',
      nav: [group('ops', [leafD('a', '/crm/a')]), leafD('z', '/crm/z')],
    });
    // No default anywhere: the canonical order decides — unpinned siblings
    // sort alpha-by-label (`app.nav.test.ops` < `app.nav.test.z`), so the
    // group opens first and its first leaf wins. Insertion order is noise.
    expect(projectHomeLeaf(projectRootForests([crm], labelOf))).toBe('/crm/a');
  });

  it('the ordering is label-driven, not insertion-driven — a leaf sorting before the group wins first', () => {
    const crm = mod({
      id: 'crm',
      part_of: 'crm',
      nav: [group('ops', [leafD('a', '/crm/a')]), leafD('b', '/crm/b')],
    });
    // `app.nav.test.b` < `app.nav.test.ops` alpha — the sibling leaf precedes
    // the whole group in the flattened order regardless of insertion.
    expect(projectHomeLeaf(projectRootForests([crm], labelOf))).toBe('/crm/b');
  });

  it('nothing navigable anywhere → undefined (the zero-access surface, never a guess)', () => {
    expect(projectHomeLeaf(projectRootForests([], labelOf))).toBeUndefined();
    const hiddenOnly = mod({ id: 'crm', part_of: 'crm', nav: [], nav_hidden: [leafD('secret', '/crm/secret')] });
    expect(projectHomeLeaf(projectRootForests([hiddenOnly], labelOf))).toBeUndefined();
  });
});
