import { describe, expect, it } from 'vitest';
import {
  defaultNavPath,
  findNavPathForRoute,
  projectShellNav,
  resolveProjectedPath,
} from '$lib/shell/nav-paths';
import { isNavGroup, type ModuleNavNode } from '@primebrick/core';
import type { ModuleInfo } from '$lib/api-types';

function leaf(id: string, href: string, extra: Record<string, unknown> = {}): ModuleNavNode {
  return { kind: 'leaf', id, href, label_key: `app.nav.test.${id}`, ...extra } as ModuleNavNode;
}

function group(id: string, children: ModuleNavNode[]): ModuleNavNode {
  return { kind: 'group', id, label_key: `app.nav.test.${id}`, children };
}

const tree: ModuleNavNode[] = [
  group('settings', [
    leaf('sequences', '/crm/settings/sequences'),
    group('enumerators', [leaf('customer_types', '/crm/settings/customer_types')]),
  ]),
  group('customer_management', [
    leaf('customers', '/crm/customers'),
    leaf('customers_longer_prefix', '/crm/customers/special'),
    leaf('customers_default', '/crm/customers/default', { default: true }),
  ]),
];

describe('nav-paths — shared recursive path algebra wiring', () => {
  it('resolves an exact leaf with its complete ancestor chain', () => {
    const hit = findNavPathForRoute(tree, '/crm/settings/customer_types');
    expect(hit?.leaf.id).toBe('customer_types');
    expect(hit?.ancestors.map((node) => node.id)).toEqual(['settings', 'enumerators']);
  });

  it('resolves detail routes through the longest declared leaf prefix', () => {
    const hit = findNavPathForRoute(tree, '/crm/customers/special/123');
    expect(hit?.leaf.id).toBe('customers_longer_prefix');
    expect(hit?.ancestors.map((node) => node.id)).toEqual(['customer_management']);
  });

  it('returns undefined outside the nav tree instead of guessing', () => {
    expect(findNavPathForRoute(tree, '/crm/not-declared')).toBeUndefined();
  });

  it('resolves the default path depth-first and reconstructs its ancestors', () => {
    const hit = defaultNavPath(tree);
    expect(hit?.leaf.id).toBe('customers_default');
    expect(hit?.ancestors.map((node) => node.id)).toEqual(['customer_management']);
  });

  it('projects shell forests with the owner-label resolver seam', () => {
    const job = {
      id: 'chancellor',
      part_of: 'system',
      name: 'Job Manager',
      label_key: 'chancellor.module.name',
      enabled: true,
      nav: [leaf('jobs', '/system/chancellor/jobs')],
    } as ModuleInfo;
    const projections = projectShellNav([job], (key) => (key === 'chancellor.module.name' ? 'Gestione Processi' : key));
    const owner = projections[0]?.tree[0];
    expect(owner && isNavGroup(owner) && owner.id).toBe('chancellor');
    expect(projections[0]?.owner_folders.chancellor?.id).toBe('chancellor');
  });

  it('resolves a pathname inside the selected root projection only', () => {
    const crm = {
      id: 'crm',
      part_of: 'crm',
      name: 'crm',
      enabled: true,
      nav: tree,
    } as ModuleInfo;
    const projections = projectShellNav([crm], (key) => key);
    expect(resolveProjectedPath(projections, 'crm', '/crm/settings/customer_types')?.leaf.id).toBe('customer_types');
    expect(resolveProjectedPath(projections, 'system', '/crm/settings/customer_types')).toBeUndefined();
  });
});
