<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('SidebarOrgSwitcher');
  import { Popover } from '@primebrick/ui';
  import * as Sidebar from '$lib/components/ui/sidebar';
  import { Avatar, AvatarFallback } from '$lib/components/ui/avatar';
  import { t } from '$lib/i18n';
  import { apiFetch } from '$lib/api';
  import { onMount } from 'svelte';
  import { BuildingComplex } from '@primebrick/ui/vendor/lucide';
  import { ChevronsUpDown } from '@primebrick/ui/vendor/lucide';
  import { extJsonParse } from '$lib/api-ext';
  import { COLLAPSED_ORG_ALIGN_OFFSET, COLLAPSED_ORG_SIDE_OFFSET, COLLAPSED_OVERLAY_STYLE } from '$lib/components/sidebar/collapsed-overlay';
  import { userProfileState } from '$lib/user-profile-store.svelte';

  let { collapsed }: { collapsed: boolean } = $props();

  /** API-backed org switcher. */
  type ActiveOrg = { uuid: string; idp_code: string; idp_name: string; display_name: string; avatar: string | null };
  let activeOrgs: ActiveOrg[] = $state([]);
  let selectedOrgId = $state<string>('');
  const selectedOrg = $derived(activeOrgs.find((o) => o.idp_code === selectedOrgId));
  const selectedOrgLabel = $derived(selectedOrg?.display_name ?? '');
  let orgMenuOpen = $state(false);
  const restOrgs = $derived(
    activeOrgs
      .filter((o) => o.idp_code !== selectedOrgId)
      .sort((a, b) => a.display_name.localeCompare(b.display_name)),
  );

  onMount(async () => {
    try {
      const res = await apiFetch('/api/v1/system/organizations/active');
      if (res.ok) {
        const data = await res.text().then((t) => extJsonParse<{ organizations?: ActiveOrg[] }>(t));
        activeOrgs = data.organizations ?? [];
        if (activeOrgs.length > 0 && !selectedOrgId) {
          // Default to the signed-in user's own organization, not merely the
          // first active row: user_profiles.idp_org carries the IdP org NAME
          // (`acme`) while the directory row's globally unique code is
          // `owner/name` (`admin/acme`). Fall back to the first active org
          // only when the profile cannot be matched.
          const profileOrg = userProfileState.current?.idp_org ?? userProfileState.current?.organization;
          const ownOrg = profileOrg
            ? activeOrgs.find((o) => o.idp_code === profileOrg || o.idp_name === profileOrg)
            : undefined;
          selectedOrgId = (ownOrg ?? activeOrgs[0]).idp_code;
        }
      }
    } catch (e) {
      logger.error('Failed to load active organizations', e);
    }
  });
</script>

<Sidebar.Menu>
  <Sidebar.MenuItem>
    <Popover.Root
      open={orgMenuOpen}
      onOpenChange={(next) => {
        orgMenuOpen = next;
      }}
    >
      <Popover.Trigger>
        {#snippet child({ props })}
          <Sidebar.MenuButton
            {...props}
            size="lg"
            class="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:border-0!"
            title={selectedOrgLabel}
            aria-label={$t('app.org.switcher_aria')}
            aria-expanded={orgMenuOpen}
            data-testid="sidebar-org-switcher-trigger"
          >
            <div
              data-testid="sidebar-org-switcher-tile" class="flex size-8 shrink-0 items-center justify-center rounded-md border border-sidebar-border bg-sidebar text-sidebar-foreground"
            >
              {#if selectedOrg?.avatar}
                <Avatar class="size-8 rounded-md">
                  <img src={selectedOrg.avatar} alt={selectedOrg.display_name} class="size-8 rounded-md object-cover" />
                </Avatar>
              {:else}
                <BuildingComplex class="size-4 opacity-90 text-muted-foreground" aria-hidden="true" />
              {/if}
            </div>
            {#if !collapsed}
              <div class="grid min-w-0 flex-1 text-left leading-tight">
                <span class="truncate text-sm font-semibold">{selectedOrgLabel}</span>
              </div>
              <ChevronsUpDown class="ms-auto size-4 shrink-0 opacity-70" aria-hidden="true" />
            {/if}
          </Sidebar.MenuButton>
        {/snippet}
      </Popover.Trigger>
      <Popover.Content
        side="right"
        align={collapsed ? 'start' : 'end'}
        sideOffset={collapsed ? COLLAPSED_ORG_SIDE_OFFSET : 4}
        alignOffset={collapsed ? COLLAPSED_ORG_ALIGN_OFFSET : undefined}
        class="w-64 p-1 pt-0"
        style={collapsed ? COLLAPSED_OVERLAY_STYLE : undefined}
        data-testid="sidebar-org-switcher-menu"
      >
        <!-- Unified anatomy: identical in expanded and collapsed. The first item
             mirrors the trigger tile (px-1 py-1 + size-8 tile so that content
             p-1 + item px-1 = 8px inset, the same x the rail tile has) — this is
             what makes the collapsed overlay pixel-perfect by construction. -->
        {#if selectedOrg}
          <div class="flex cursor-default items-center gap-2 rounded-md px-1 py-0" data-testid="sidebar-org-switcher-selected-item">
            <div
              data-testid="sidebar-org-switcher-tile" class="flex size-8 shrink-0 items-center justify-center rounded-md border border-sidebar-border bg-sidebar text-sidebar-foreground"
            >
              {#if selectedOrg.avatar}
                <Avatar class="size-8 rounded-md">
                  <img src={selectedOrg.avatar} alt={selectedOrg.display_name} class="size-8 rounded-md object-cover" />
                </Avatar>
              {:else}
                <BuildingComplex class="size-4 opacity-90 text-muted-foreground" aria-hidden="true" />
              {/if}
            </div>
            <span class="min-w-0 flex-1 truncate text-sm font-semibold">{selectedOrg.display_name}</span>
          </div>
          <div data-slot="dropdown-menu-separator" class="bg-border -mx-1 my-1 h-px"></div>
        {/if}
        {#each restOrgs as org (org.idp_code)}
          <button
            type="button"
            class="relative flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent"
            onclick={() => {
              selectedOrgId = org.idp_code;
              orgMenuOpen = false;
            }}
            data-testid="sidebar-org-switcher-item"
          >
            <Avatar class="size-6 rounded-none">
              {#if org.avatar}
                <img src={org.avatar} alt={org.display_name} class="size-6 rounded-none object-cover" />
              {:else}
                <AvatarFallback class="rounded-none flex items-center justify-center">
                  <BuildingComplex class="size-3.5 text-muted-foreground" />
                </AvatarFallback>
              {/if}
            </Avatar>
            <span class="min-w-0 flex-1 truncate">{org.display_name}</span>
          </button>
        {/each}
      </Popover.Content>
    </Popover.Root>
  </Sidebar.MenuItem>
</Sidebar.Menu>
