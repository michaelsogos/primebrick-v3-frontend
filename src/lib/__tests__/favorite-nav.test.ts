import { describe, expect, it } from 'vitest';
import type { ModuleNavNode } from '@primebrick/core';
import { synthesizeFavoriteForest, type FavoriteLeaf, type FavoriteNode } from '$lib/shell/favorite-nav';
import type { RootProjection } from '$lib/shell/nav-projection';

function leaf(id: string, href: string, label_key: string): ModuleNavNode {
  return { id, href, label_key };
}
function group(id: string, label_key: string, children: ModuleNavNode[]): ModuleNavNode {
  return { kind: 'group', id, label_key, children };
}

const crmTree: ModuleNavNode[] = [
  group('gestione_clienti', 'crm.nav.groups.gestione_clienti', [
    leaf('customers', '/crm/customers', 'crm.nav.customers'),
    leaf('customers_new', '/crm/customers/new', 'crm.nav.customers_new'),
  ]),
  group('impostazioni', 'crm.nav.groups.impostazioni', [
    group('enumeratori', 'crm.nav.groups.enumeratori', [
      leaf('customer_types', '/crm/settings/customer_types', 'crm.nav.customer_types'),
    ]),
    leaf('sequences', '/crm/settings/sequences', 'crm.nav.sequences'),
  ]),
];

const projections: RootProjection[] = [
  { root: 'crm', tree: crmTree, hidden_tree: [], owner_folders: {} },
] as unknown as RootProjection[];

const childrenOf = (node: FavoriteNode): FavoriteNode[] =>
  (node as { children?: FavoriteNode[] }).children ?? [];

describe('synthesizeFavoriteForest', () => {
  it('merges favorites sharing the source root into one synthetic branch with real ancestors', () => {
    const forest = synthesizeFavoriteForest(projections, [
      '/crm/customers',
      '/crm/settings/customer_types',
    ]);
    expect(forest).toHaveLength(1);
    const crmRoot = forest[0];
    expect(crmRoot.id).toBe('__favroot:crm');
    expect(crmRoot.label_key).toBe('app.nav.roots.crm');
    const level2 = childrenOf(crmRoot);
    expect(level2.map((n) => n.id).sort()).toEqual(['gestione_clienti', 'impostazioni']);
    const impostazioni = level2.find((n) => n.id === 'impostazioni')!;
    const enumGroup = childrenOf(impostazioni).find((n) => n.id === 'enumeratori')!;
    expect(enumGroup).toBeDefined();
    // non-favorited siblings are never cloned
    expect(childrenOf(impostazioni).some((n) => n.id === 'sequences')).toBe(false);
    expect(childrenOf(level2.find((n) => n.id === 'gestione_clienti')!).some((n) => n.id === 'customers_new')).toBe(false);
    const terminal = childrenOf(enumGroup).find((n) => n.id === 'customer_types')! as FavoriteLeaf;
    expect(terminal.favorite_terminal).toBe(true);
    expect(terminal.href).toBe('/crm/settings/customer_types');
    // intermediate groups never carry the remove affordance
    expect((impostazioni as FavoriteLeaf).favorite_terminal).toBeUndefined();
    expect((enumGroup as FavoriteLeaf).favorite_terminal).toBeUndefined();
  });

  it('omits orphan favorites while keeping resolvable ones', () => {
    const forest = synthesizeFavoriteForest(projections, ['/crm/customers', '/gone/nowhere']);
    expect(forest).toHaveLength(1);
    expect(childrenOf(forest[0]).some((n) => n.id === 'gone')).toBe(false);
  });

  it('collapses duplicate favorite hrefs into one terminal leaf', () => {
    const forest = synthesizeFavoriteForest(projections, ['/crm/customers', '/crm/customers']);
    const gc = childrenOf(forest[0]).find((n) => n.id === 'gestione_clienti')!;
    expect(childrenOf(gc).filter((n) => n.id === 'customers')).toHaveLength(1);
  });

  it('clones detail-page favorites with the concrete stored href and inherited label', () => {
    const forest = synthesizeFavoriteForest(projections, ['/crm/customers/abc-123']);
    const gc = childrenOf(forest[0]).find((n) => n.id === 'gestione_clienti')!;
    const detail = childrenOf(gc)[0] as FavoriteLeaf;
    expect(detail.href).toBe('/crm/customers/abc-123');
    expect(detail.label_key).toBe('crm.nav.customers');
    expect(detail.id).toBe('customers@/crm/customers/abc-123');
    expect(detail.favorite_terminal).toBe(true);
  });

  it('returns an empty forest when no favorites resolve', () => {
    expect(synthesizeFavoriteForest(projections, [])).toEqual([]);
    expect(synthesizeFavoriteForest(projections, ['/unknown/x'])).toEqual([]);
  });
});
