import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * resolveModuleFromRoute — longest-prefix module ownership under
 * `/{part_of}/{code}` namespacing.
 *
 * A service-owned page (job → /system/job) must resolve to its OWN
 * module even when it sits under a broader root shared with other
 * modules (settings → /system/settings). First-match resolution would
 * let a broad prefix swallow service-declared routes — the anti-pattern
 * this guards against.
 */

const mocks = vi.hoisted(() => ({
  fetchModules: vi.fn(),
}));

vi.mock('$lib/api', () => ({
  fetchModules: mocks.fetchModules,
  ApiUnreachableError: class ApiUnreachableError extends Error {},
  registerEntityServices: vi.fn(),
}));

import { loadShellNav, shellNav } from '$lib/shell/modules-shell.svelte';

const MODULES = [
  {
    id: 'chancellor',
    name: 'Job Handler',
    enabled: true,
    icon: 'schedule',
    part_of: 'system',
    route_prefixes: ['/system/chancellor'],
    is_reserved: false,
    // Access-filtered nav — job-schedules is the declared DEFAULT leaf.
    nav: [
      { id: 'job-schedules', label_key: 'chancellor.jobs.nav', href: '/system/chancellor/job_schedules', default: true },
      { id: 'rules', label_key: 'chancellor.jobs.nav_triggers', href: '/system/chancellor/job_triggers' },
    ],
  },
  {
    id: 'settings',
    name: 'Settings',
    enabled: true,
    icon: 'settings',
    part_of: 'system',
    // Real prefixes only — no /system catch-all (attribution, not
    // containment). /system/settings/migrations matches via the prefix.
    route_prefixes: ['/system/settings'],
    is_reserved: true,
    is_default: true,
    nav: [
      { id: 'profile', label_key: 'app.tabs.profile', href: '/system/settings/profile', default: true },
      { id: 'users', label_key: 'app.tabs.users', href: '/system/settings/users' },
    ],
  },
  {
    id: 'crm',
    name: 'CRM',
    enabled: true,
    icon: 'users',
    part_of: 'crm',
    // Exactly-one-prefix (parent B2) — the multi-root membership era is
    // retired; extra route projections are validator-rejected.
    route_prefixes: ['/crm'],
    is_reserved: false,
    is_default: true,
    // Recursive virtual-group anatomy — the dict leaf nests inside the
    // settings group. Leaf-only flattening must still census it for
    // root/module ownership; the hrefless group must never leak into
    // route logic (the 2026-12-05 crash class, unit-level proof).
    nav: [
      { id: 'customers', label_key: 'crm.nav.customers', href: '/crm/customers', default: true },
      {
        kind: 'group',
        id: 'settings',
        label_key: 'crm.settings.nav',
        children: [
          { id: 'customer_types', label_key: 'crm.settings.nav.customer_types', href: '/crm/settings/customer_types' },
        ],
      },
    ],
  },
  {
    // Reveal-switch surface: declares /system pages but ZERO accessible
    // leaves — renders disabled in the launcher, never navigable.
    id: 'ai-settings',
    name: 'settings',
    enabled: true,
    icon: 'settings',
    part_of: 'system',
    route_prefixes: ['/system/ai-settings'],
    accessible: false,
    nav: [
      { id: 'ai-settings', label_key: 'ai.settings.nav', href: '/system/ai-settings' },
    ],
  },
  {
    // Headless service — declares prefixes (owns URLs) but has no
    // navigable nav slice anywhere: no leaves, no launcher/breadcrumb row.
    id: 'webhook',
    name: 'Webhook',
    enabled: true,
    icon: 'webhook',
    part_of: 'system',
    route_prefixes: ['/system/webhook'],
    is_reserved: false,
  },
];

describe('resolveModuleFromRoute — longest-prefix ownership', () => {
  beforeEach(async () => {
    mocks.fetchModules.mockResolvedValue({ modules: MODULES, labels: {} });
    await loadShellNav();
  });

  it('resolves a service-owned page to its own module under /system', () => {
    // /system/job is the job module's own prefix — it must resolve to
    // 'chancellor', never to settings even though both live under /system.
    expect(shellNav.resolveModuleFromRoute('/system/chancellor')).toBe('chancellor');
    expect(shellNav.resolveModuleFromRoute('/system/chancellor/job_triggers')).toBe('chancellor');
  });

  it('resolves routes under a declared prefix to that prefix owner', () => {
    expect(shellNav.resolveModuleFromRoute('/system/settings/profile')).toBe('settings');
    expect(shellNav.resolveModuleFromRoute('/system/settings/migrations')).toBe('settings');
  });

  it('resolves the crm root level correctly', () => {
    expect(shellNav.resolveModuleFromRoute('/crm/customers')).toBe('crm');
    expect(shellNav.resolveModuleFromRoute('/crm/pipeline')).toBe('crm');
  });

  it('resolves a leaf nested inside a virtual group to its owning module', () => {
    // The dict leaf nests in crm's settings group — no separate settings
    // owner exists anymore, the route resolves to crm by its one prefix.
    expect(shellNav.resolveModuleFromRoute('/crm/settings/customer_types')).toBe('crm');
  });

  it('does not let a trailing-slash-less prefix over-match', () => {
    // '/system/job-extra' matches neither job's '/system/chancellor'
    // (segment-boundary rule) nor any other declared prefix → unowned.
    expect(shellNav.resolveModuleFromRoute('/system/job-extra')).toBeNull();
    // An undeclared /system subtree is unowned, not settings'.
    expect(shellNav.resolveModuleFromRoute('/system/users')).toBeNull();
  });

  it('returns null when nothing matches — neutral, not the reserved module', () => {
    // No route_prefix claims `/` or /unknown/path: no module is attributed.
    // The switcher shows a neutral state instead of falsely crediting the
    // reserved module for pages it does not own.
    expect(shellNav.resolveModuleFromRoute('/')).toBeNull();
    expect(shellNav.resolveModuleFromRoute('/unknown/path')).toBeNull();
  });
});

describe('root levels — part_of grouping', () => {
  beforeEach(async () => {
    mocks.fetchModules.mockResolvedValue({ modules: MODULES, labels: {} });
    await loadShellNav();
  });

  it('lists distinct roots as a plain alpha membership list — display ordering is centralized', () => {
    // The legacy system-first inversion is retired: `roots` is membership
    // only. Display ordering (business alpha by resolved label, System
    // last, favorites first) lives in `compareNavRootEntries` and is
    // applied at render after the hidden/reveal merge — spec'd in
    // nav-projection.test.ts.
    expect(shellNav.roots).toEqual(['crm', 'system']);
  });

  it('groups modules by root level — exactly one prefix per module', () => {
    // crm lives only under its own root now; nested leaves inside virtual
    // groups still count for root membership (leaf-only flattening).
    expect(shellNav.modulesForRoot('system').map((m) => m.id)).toEqual(['chancellor', 'settings']);
    expect(shellNav.modulesForRoot('crm').map((m) => m.id)).toEqual(['crm']);
  });

  it('the reserved settings module always sorts last within its root', () => {
    // Convention on the emitted id — the `*-settings` sibling era is
    // retired (the recursive owner tree confines settings inside each
    // module); only the reserved `settings` module clamps last.
    expect(shellNav.modulesForRoot('system').at(-1)?.id).toBe('settings');
    // Non-settings order is the authored registry order — untouched.
    expect(shellNav.modulesForRoot('system').slice(0, -1).map((m) => m.id)).toEqual(['chancellor']);
  });

  it('the reveal-switch disabled list keeps the same settings-last order', () => {
    expect(shellNav.inaccessibleModulesForRoot('system').map((m) => m.id)).toEqual(['ai-settings']);
    expect(shellNav.inaccessibleModulesForRoot('crm')).toEqual([]);
  });

  it('excludes modules with no accessible leaf — navigation, not routing', () => {
    // webhook owns /system/webhook URLs but declares no nav: nothing to
    // navigate to, so no launcher/breadcrumb row. Route resolution still
    // attributes its URLs correctly.
    expect(shellNav.modulesForRoot('system').map((m) => m.id)).not.toContain('webhook');
    expect(shellNav.resolveModuleFromRoute('/system/webhook/inbound')).toBe('webhook');
  });

  it('rootForRoute follows the URL, not the module registry root', () => {
    // The breadcrumb/switcher root is where the page LIVES — including a
    // leaf nested inside a virtual group (the dict leaf under /crm).
    expect(shellNav.rootForRoute('/crm/settings/customer_types')).toBe('crm');
    expect(shellNav.rootForRoute('/crm/customers')).toBe('crm');
    expect(shellNav.rootForRoute('/system/chancellor')).toBe('system');
    // Unknown first segment falls back to the selected module's root.
    expect(shellNav.rootForRoute('/unclaimed/deep')).toBe('system');
  });

  it('defaultModuleForRoot prefers is_default among own-root members', () => {
    // settings is the declared default of 'system' even though job and
    // crm also list under it; crm's is_default claim is for 'crm' only.
    expect(shellNav.defaultModuleForRoot('system')?.id).toBe('settings');
    expect(shellNav.defaultModuleForRoot('crm')?.id).toBe('crm');
  });

  it('selectedRoot derives from the selected module, defaulting to system', () => {
    expect(shellNav.selectedRoot).toBe('system');
  });
});
