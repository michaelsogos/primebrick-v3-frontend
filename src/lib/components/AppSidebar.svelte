<script lang="ts">
  import { page } from '$app/state';
  import * as Sidebar from '$lib/components/ui/sidebar';
  import { Popover } from '@primebrick/ui';
  import { t } from '$lib/i18n';
  import { shellNav } from '$lib/shell/modules-shell.svelte';
  import { flattenNavLeaves, isNavGroup, type ModuleNavLink, type ModuleNavNode } from '@primebrick/core';
  import { findNavPathForRoute, projectShellNav } from '$lib/shell/nav-paths';
  import { afterNavigate } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { userProfileState, userProfileStore } from '$lib/user-profile-store.svelte';
  import { getAndClearRedirectUrl } from '$lib/auth/redirect-cache';

  import {
    COLLAPSED_OVERLAY_ALIGN_OFFSET,
    COLLAPSED_OVERLAY_SIDE_OFFSET,
    COLLAPSED_OVERLAY_STYLE,
    COLLAPSED_OVERLAY_WIDTH_CLASS,
  } from '$lib/components/sidebar/collapsed-overlay';
  import SidebarOrgSwitcher from '$lib/components/sidebar/SidebarOrgSwitcher.svelte';
  import SidebarAppLauncher from '$lib/components/sidebar/SidebarAppLauncher.svelte';
  import SidebarProfileMenu from '$lib/components/sidebar/SidebarProfileMenu.svelte';
  import SidebarHealthBadge from '$lib/components/sidebar/SidebarHealthBadge.svelte';
  import SidebarVersionBadge from '$lib/components/sidebar/SidebarVersionBadge.svelte';
  import { DynamicIcon } from '@primebrick/ui';
  import { ChevronDown } from '@primebrick/ui/vendor/lucide';

  const sidebar = Sidebar.useSidebar();
  const collapsed = $derived(sidebar.state === 'collapsed');
  const user = $derived(userProfileState.current);

  const projections = $derived(projectShellNav(shellNav.modules, (key) => $t(key)));
  const routeRoot = $derived(shellNav.rootForRoute(page.url.pathname));
  const routeProjection = $derived(projections.find((p) => p.root === routeRoot) ?? null);
  const currentPath = $derived(
    routeProjection ? findNavPathForRoute(routeProjection.tree, page.url.pathname) : undefined,
  );
  const activeContextGroup = $derived(currentPath?.ancestors[0] ?? null);
  const navItems = $derived(activeContextGroup?.children ?? []);
  const moduleNavLoading = $derived(shellNav.moduleNavLoading);
  const moduleNavError = $derived(shellNav.moduleNavError);

  let openOverrides = $state<Record<string, boolean>>({});
  let openCollapsedGroupId = $state<string | null>(null);
  let openCollapsedLeafHref = $state<string | null>(null);
  let leafCloseTimer: ReturnType<typeof setTimeout> | null = null;

  /* Collapsed leaf hover-popover: hover-intent open, delayed close cancelled
   * by entering either the trigger or the overlapped content — the popover
   * is pixel-perfect over the trigger, so the two elements behave as one
   * continuous hot zone. Single owner: opening a leaf closes any group. */
  function openLeafPopover(href: string) {
    if (leafCloseTimer) clearTimeout(leafCloseTimer);
    leafCloseTimer = null;
    openCollapsedGroupId = null;
    openCollapsedLeafHref = href;
  }

  function scheduleLeafPopoverClose() {
    if (leafCloseTimer) clearTimeout(leafCloseTimer);
    leafCloseTimer = setTimeout(() => {
      openCollapsedLeafHref = null;
      leafCloseTimer = null;
    }, 120);
  }

  function cancelLeafPopoverClose() {
    if (leafCloseTimer) clearTimeout(leafCloseTimer);
    leafCloseTimer = null;
  }

  function hasVisibleLeaves(node: ModuleNavNode): boolean {
    return flattenNavLeaves(isNavGroup(node) ? node.children : [node]).some((leaf) => leaf.sidebar !== false);
  }

  function isGroupOpen(id: string): boolean {
    if (id in openOverrides) return openOverrides[id];
    return currentPath?.ancestors.some((ancestor) => ancestor.id === id) ?? false;
  }

  function toggleGroup(id: string) {
    openOverrides = { ...openOverrides, [id]: !isGroupOpen(id) };
  }

  const navHrefs = $derived(flattenNavLeaves(navItems).map((item) => item.href));

  function isLinkActive(href: string): boolean {
    const pathname = page.url.pathname;
    if (!(pathname === href || pathname.startsWith(href + '/'))) return false;
    return !navHrefs.some(
      (h) => h !== href && h.length > href.length && (pathname === h || pathname.startsWith(h + '/'))
    );
  }

  $effect(() => {
    const pathname = page.url.pathname;
    const loading = shellNav.loading;
    const moduleCount = shellNav.modules.length;
    if (loading || moduleCount === 0) return;
    void shellNav.syncModuleFromRoute(pathname);
  });

  async function handleLogout() {
    try {
      await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // offline / BE down — still clear everything local
    }
    userProfileStore.clear();
    getAndClearRedirectUrl();
    shellNav.clearLastRoute();
    window.location.href = '/login';
  }

  afterNavigate(() => {
    shellNav.saveLastRoute(page.url.pathname);
  });

  function cnChevron(open: boolean): string {
    return `ms-auto size-4 shrink-0 opacity-70 transition-transform${open ? '' : ' -rotate-90'}`;
  }
</script>

<Sidebar.Root side="left" variant="sidebar" collapsible="icon" aria-label={$t('app.nav.aria')}>
  <Sidebar.Content>
    <Sidebar.Group class="pb-0">
      <Sidebar.GroupLabel class="h-7" collapsed_divider={false}>{$t('app.org.subtitle')}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <SidebarOrgSwitcher {collapsed} />
      </Sidebar.GroupContent>
    </Sidebar.Group>

    <Sidebar.Group class="pt-0 pb-0">
      <Sidebar.GroupLabel class="h-7">{$t('app.nav.root_level')}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <SidebarAppLauncher {collapsed} />
      </Sidebar.GroupContent>
    </Sidebar.Group>

    <Sidebar.Group class="pt-0">
      <Sidebar.GroupLabel class="h-7">{$t('app.nav.links')}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#if moduleNavLoading}
            <div class="px-2 py-1.5 text-xs text-muted-foreground">{$t('app.common.loading')}</div>
          {:else if moduleNavError}
            <div class="px-2 py-1.5 text-xs text-destructive">
              {$t('app.modules_load_failed')}
              <button onclick={() => shellNav.reloadModuleNav()} class="ml-2 underline">
                {$t('app.retry')}
              </button>
            </div>
          {:else if navItems.length > 0}
            {@render navNodes(navItems, 1)}
          {/if}
        </Sidebar.Menu>
      </Sidebar.GroupContent>
    </Sidebar.Group>
  </Sidebar.Content>

  <Sidebar.Footer class="gap-1.5 p-1.5">
    <Sidebar.GroupLabel class="h-7" collapsed_divider={false}>{$t('app.user_menu.title')}</Sidebar.GroupLabel>
    <SidebarProfileMenu {user} {collapsed} onLogout={handleLogout} />

    <div class="w-full px-2 pb-1.5 pt-1 group-data-[collapsible=icon]:px-1.5">
      <div
        class="flex w-full flex-wrap items-center gap-2 group-data-[collapsible=icon]:flex-nowrap group-data-[collapsible=icon]:justify-center"
      >
        <SidebarHealthBadge {collapsed} />
        <SidebarVersionBadge {collapsed} isMobile={sidebar.isMobile} />
      </div>
    </div>
  </Sidebar.Footer>
</Sidebar.Root>

{#snippet navNodes(nodes: ModuleNavNode[], level: number)}
  {#each nodes as node (`${level}:${node.id}`)}
    {#if hasVisibleLeaves(node)}
      {#if isNavGroup(node)}
        {@const open = isGroupOpen(node.id)}
        {@const ItemTag = level === 1 ? Sidebar.MenuItem : Sidebar.MenuSubItem}
        <ItemTag>
          {#if level === 1}
            {#if collapsed}
              <Popover.Root
                open={openCollapsedGroupId === node.id}
                onOpenChange={(next) => {
                  openCollapsedGroupId = next ? node.id : null;
                }}
              >
                <Popover.Trigger>
                  {#snippet child({ props })}
                    <Sidebar.MenuButton
                      {...props}
                      aria-expanded={openCollapsedGroupId === node.id}
                      data-testid="sidebar-nav-group-item"
                      data-node-id={node.id}
                    >
                      {#if node.icon}<DynamicIcon name={node.icon} size={16} />{/if}
                      <span>{$t(node.label_key)}</span>
                      <ChevronDown class={cnChevron(openCollapsedGroupId === node.id)} aria-hidden="true" />
                    </Sidebar.MenuButton>
                  {/snippet}
                </Popover.Trigger>
                <Popover.Content
                  side="right"
                  align="start"
                  alignOffset={COLLAPSED_OVERLAY_ALIGN_OFFSET}
                  sideOffset={COLLAPSED_OVERLAY_SIDE_OFFSET}
                  class={`${COLLAPSED_OVERLAY_WIDTH_CLASS} p-0`}
                  style={COLLAPSED_OVERLAY_STYLE}
                  data-testid="sidebar-collapsed-nav-popover"
                  data-node-id={node.id}
                >
                  <div class="p-2">
                    <Sidebar.Menu>
                      <Sidebar.MenuItem>
                        <Sidebar.MenuButton data-testid="sidebar-collapsed-nav-popover-group-row" aria-expanded="true">
                          {#if node.icon}
                            <span data-testid="sidebar-collapsed-nav-popover-trigger-icon" class="flex size-4 shrink-0 items-center justify-center">
                              <DynamicIcon name={node.icon} size={16} />
                            </span>
                          {/if}
                          <span>{$t(node.label_key)}</span>
                          <ChevronDown class={cnChevron(true)} aria-hidden="true" />
                        </Sidebar.MenuButton>
                        <Sidebar.MenuSub>
                          {@render navNodes(node.children, level + 1)}
                        </Sidebar.MenuSub>
                      </Sidebar.MenuItem>
                    </Sidebar.Menu>
                  </div>
                </Popover.Content>
              </Popover.Root>
            {:else}
              <Sidebar.MenuButton>
                {#snippet child({ props })}
                  <button
                    {...props}
                    type="button"
                    aria-expanded={open}
                    data-testid="sidebar-nav-group-item"
                    data-node-id={node.id}
                    onclick={() => toggleGroup(node.id)}
                  >
                    {#if node.icon}<DynamicIcon name={node.icon} size={16} />{/if}
                    <span>{$t(node.label_key)}</span>
                    <ChevronDown class={cnChevron(open)} aria-hidden="true" />
                  </button>
                {/snippet}
              </Sidebar.MenuButton>
            {/if}
          {:else}
            <Sidebar.MenuSubButton>
              {#snippet child({ props })}
                <button
                  {...props}
                  type="button"
                  aria-expanded={open}
                  data-testid="sidebar-nav-group-item"
                  data-node-id={node.id}
                  onclick={() => toggleGroup(node.id)}
                >
                  {#if node.icon}<DynamicIcon name={node.icon} size={16} />{/if}
                  <span>{$t(node.label_key)}</span>
                  <ChevronDown class={cnChevron(open)} aria-hidden="true" />
                </button>
              {/snippet}
            </Sidebar.MenuSubButton>
          {/if}
          {#if open}
            <Sidebar.MenuSub>
              {@render navNodes(node.children, level + 1)}
            </Sidebar.MenuSub>
          {/if}
        </ItemTag>
      {:else}
        {@render navLeaf(node, level)}
      {/if}
    {/if}
  {/each}
{/snippet}

{#snippet navLeaf(item: ModuleNavLink, level: number)}
  {#if level === 1}
    <Sidebar.MenuItem>
      {#if collapsed}
        <Popover.Root open={openCollapsedLeafHref === item.href}>
          <Popover.Trigger>
            {#snippet child({ props })}
              <Sidebar.MenuButton {...props} isActive={isLinkActive(item.href)}>
                {#snippet child({ props: anchorProps })}
                  <a
                    {...anchorProps}
                    href={resolve(item.href as '/')}
                    onmouseenter={() => openLeafPopover(item.href)}
                    onmouseleave={() => scheduleLeafPopoverClose()}
                  >{#if item.icon}<DynamicIcon name={item.icon} size={16} />{/if}<span>{$t(item.label_key)}</span></a>
                {/snippet}
              </Sidebar.MenuButton>
            {/snippet}
          </Popover.Trigger>
          <Popover.Content
            side="right"
            align="start"
            alignOffset={COLLAPSED_OVERLAY_ALIGN_OFFSET}
            sideOffset={COLLAPSED_OVERLAY_SIDE_OFFSET}
            class="w-max max-w-80 p-0"
            style={COLLAPSED_OVERLAY_STYLE}
            data-testid="sidebar-collapsed-leaf-popover"
            onmouseenter={() => cancelLeafPopoverClose()}
            onmouseleave={() => scheduleLeafPopoverClose()}
          >
            <div class="p-2">
              <Sidebar.Menu>
                <Sidebar.MenuItem>
                  <Sidebar.MenuButton isActive={isLinkActive(item.href)} class="w-max [&>span:last-child]:whitespace-nowrap">
                    {#snippet child({ props })}
                      <a {...props} href={resolve(item.href as '/')} data-testid="sidebar-collapsed-leaf-popover-row">{#if item.icon}<DynamicIcon name={item.icon} size={16} />{/if}<span>{$t(item.label_key)}</span></a>
                    {/snippet}
                  </Sidebar.MenuButton>
                </Sidebar.MenuItem>
              </Sidebar.Menu>
            </div>
          </Popover.Content>
        </Popover.Root>
      {:else}
        <Sidebar.MenuButton isActive={isLinkActive(item.href)}>
          {#snippet child({ props })}
            <a {...props} href={resolve(item.href as '/')}>{#if item.icon}<DynamicIcon name={item.icon} size={16} />{/if}<span>{$t(item.label_key)}</span></a>
          {/snippet}
        </Sidebar.MenuButton>
      {/if}
    </Sidebar.MenuItem>
  {:else}
    <Sidebar.MenuSubItem>
      <Sidebar.MenuSubButton isActive={isLinkActive(item.href)}>
        {#snippet child({ props })}
          <a {...props} href={resolve(item.href as '/')}>{#if item.icon}<DynamicIcon name={item.icon} size={16} />{/if}<span>{$t(item.label_key)}</span></a>
        {/snippet}
      </Sidebar.MenuSubButton>
    </Sidebar.MenuSubItem>
  {/if}
{/snippet}
