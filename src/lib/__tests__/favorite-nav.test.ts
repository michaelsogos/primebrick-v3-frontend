import { describe, expect, it } from 'vitest';
import type { ModuleNavNode } from '@primebrick/core';
import { synthesizeFavoritePairs, type FavoriteLeaf, type FavoriteNode } from '$lib/shell/favorite-nav';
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

const chainIds = (chain: FavoriteNode[]): string[] => chain.map((node) => node.id);

describe('synthesizeFavoritePairs', () => {
  it('produces one pair per favorite with the synthetic source root and the real ancestor chain', () => {
    const pairs = synthesizeFavoritePairs(projections, [
      '/crm/customers',
      '/crm/settings/customer_types',
    ]);
    expect(pairs).toHaveLength(2);
    const [operational, dict] = pairs;
    expect(chainIds(operational.chain)).toEqual(['__favroot:crm', 'gestione_clienti']);
    expect(chainIds(dict.chain)).toEqual(['__favroot:crm', 'impostazioni', 'enumeratori']);
    const rootNode = dict.chain[0];
    expect(rootNode.label_key).toBe('app.nav.roots.crm');
    // the chain carries no leaves and no non-favorited siblings — ancestors only
    expect(chainIds(operational.chain)).not.toContain('customers');
    expect(chainIds(operational.chain)).not.toContain('customers_new');
    expect(chainIds(dict.chain)).not.toContain('sequences');
    // terminal leaf carries the concrete href and the favorite_terminal marker
    expect(dict.leaf.id).toBe('customer_types');
    expect(dict.leaf.href).toBe('/crm/settings/customer_types');
    expect(dict.leaf.favorite_terminal).toBe(true);
    expect((dict.leaf as FavoriteLeaf).label_key).toBe('crm.nav.customer_types');
    // chain nodes never carry the remove affordance
    for (const node of dict.chain) expect((node as FavoriteLeaf).favorite_terminal).toBeUndefined();
  });

  it('preserves storage order verbatim — chronological insertion order', () => {
    const pairs = synthesizeFavoritePairs(projections, [
      '/crm/settings/customer_types',
      '/crm/customers',
    ]);
    expect(pairs.map((pair) => pair.leaf.href)).toEqual(['/crm/settings/customer_types', '/crm/customers']);
  });

  it('omits orphan favorites while keeping resolvable ones', () => {
    const pairs = synthesizeFavoritePairs(projections, ['/crm/customers', '/gone/nowhere']);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].leaf.href).toBe('/crm/customers');
  });

  it('collapses duplicate favorite hrefs into one pair', () => {
    const pairs = synthesizeFavoritePairs(projections, ['/crm/customers', '/crm/customers']);
    expect(pairs).toHaveLength(1);
  });

  it('clones detail-page favorites with the concrete stored href and inherited label', () => {
    const pairs = synthesizeFavoritePairs(projections, ['/crm/customers/abc-123']);
    expect(pairs).toHaveLength(1);
    const detail = pairs[0].leaf;
    expect(detail.href).toBe('/crm/customers/abc-123');
    expect(detail.label_key).toBe('crm.nav.customers');
    expect(detail.id).toBe('customers@/crm/customers/abc-123');
    expect(detail.favorite_terminal).toBe(true);
    expect(chainIds(pairs[0].chain)).toEqual(['__favroot:crm', 'gestione_clienti']);
  });

  it('returns an empty array when no favorites resolve', () => {
    expect(synthesizeFavoritePairs(projections, [])).toEqual([]);
    expect(synthesizeFavoritePairs(projections, ['/unknown/x'])).toEqual([]);
  });
});
