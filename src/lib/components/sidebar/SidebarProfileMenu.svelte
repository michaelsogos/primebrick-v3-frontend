<script lang="ts">
  import { Popover } from '@primebrick/ui';
  import { COLLAPSED_OVERLAY_SIDE_OFFSET, COLLAPSED_OVERLAY_STYLE, COLLAPSED_PROFILE_ALIGN_OFFSET } from '$lib/components/sidebar/collapsed-overlay';
  import * as Sidebar from '$lib/components/ui/sidebar';
  import { Avatar, AvatarFallback } from '$lib/components/ui/avatar';
  import { cn } from '$lib/utils';
  import { t } from '$lib/i18n';
  import { avatarFallbackChromeClasses, computeAvatarGradient } from '$lib/avatar-chrome-palette';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import type { UserProfile } from '$lib/user-profile-store.svelte';
  import { shellNav } from '$lib/shell/modules-shell.svelte';
  import { ChevronsUpDown } from '@primebrick/ui/vendor/lucide';
  import { LogOut } from '@primebrick/ui/vendor/lucide';
  import { Settings } from '@primebrick/ui/vendor/lucide';

  let {
    user,
    collapsed,
    onLogout
  }: {
    user: UserProfile | null;
    collapsed: boolean;
    onLogout: () => void;
  } = $props();

  const userName = $derived(user?.display_name);
  const userEmail = $derived(user?.email);
  const avatarStyle = $derived.by(() => {
    const color = user?.avatar_color;
    if (!color) return null;
    const g = computeAvatarGradient(color);
    return {
      style: `background: linear-gradient(135deg, ${g.start}, ${g.end}); color: ${g.textColor};`,
      class: 'rounded-none text-xs font-semibold'
    };
  });
  const userAvatarSeed = $derived(user?.avatar_initials);
  let profileMenuOpen = $state(false);
  const avatarChromeFallbackClass = $derived(avatarFallbackChromeClasses(userAvatarSeed || 'PB'));
</script>

{#if user}
  <Sidebar.Menu>
    <Sidebar.MenuItem>
      <Popover.Root
        open={profileMenuOpen}
        onOpenChange={(next) => {
          profileMenuOpen = next;
        }}
      >
        <Popover.Trigger>
          {#snippet child({ props })}
            <Sidebar.MenuButton
              {...props}
              size="lg"
              title={userName}
              data-testid="sidebar-profile-menu-trigger"
              aria-expanded={profileMenuOpen}
              class="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:border-0!"
            >
              <div class={cn('flex items-center', collapsed && 'w-full justify-center')}>
                <Avatar class="size-8 rounded-none avatar-hex" data-testid="sidebar-profile-trigger-avatar">
                  {#if avatarStyle}
                    <AvatarFallback class={avatarStyle.class} style={avatarStyle.style}>
                      {userAvatarSeed}
                    </AvatarFallback>
                  {:else}
                    <AvatarFallback class={cn('rounded-none text-xs font-semibold', avatarChromeFallbackClass)}>
                      {userAvatarSeed}
                    </AvatarFallback>
                  {/if}
                </Avatar>
              </div>

              {#if !collapsed}
                <div class="grid min-w-0 flex-1 text-left leading-tight">
                  <span class="truncate text-sm font-medium">{userName}</span>
                </div>
              {/if}

              <ChevronsUpDown class="ms-auto size-4 shrink-0 opacity-70 group-data-[collapsible=icon]:hidden" />
            </Sidebar.MenuButton>
          {/snippet}
        </Popover.Trigger>

        <Popover.Content
          side="right"
          align="end"
          sideOffset={collapsed ? COLLAPSED_OVERLAY_SIDE_OFFSET : 4}
          alignOffset={collapsed ? COLLAPSED_PROFILE_ALIGN_OFFSET : undefined}
          class="w-64 p-1 pb-0"
          style={collapsed ? COLLAPSED_OVERLAY_STYLE : undefined}
          data-testid="sidebar-profile-menu"
        >
          <!-- Unified anatomy, identical in expanded and collapsed: actions first,
               identity last. The identity row is flush with the panel bottom
               (pb-0/py-0) so the hexagon overlaps the rail hexagon exactly in
               collapsed — the mirror of the org tile flush-top anatomy. -->
          <button
            type="button"
            class="relative flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent"
            onclick={() => {
              profileMenuOpen = false;
              void shellNav.selectModule('settings');
              void goto(resolve('/system/settings/profile'));
            }}
            data-testid="sidebar-profile-settings-item"
          >
            <Settings class="size-4 shrink-0" />
            <span>{$t('app.user_menu.item_settings')}</span>
          </button>
          <button
            type="button"
            class="relative flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-destructive outline-hidden hover:bg-accent focus-visible:bg-accent"
            onclick={() => {
              profileMenuOpen = false;
              onLogout();
            }}
            data-testid="sidebar-logout-button"
          >
            <LogOut class="size-4 shrink-0" />
            <span>{$t('app.user_menu.item_sign_out')}</span>
          </button>
          <div data-slot="dropdown-menu-separator" class="bg-border -mx-1 my-1 h-px"></div>
          <div class="flex cursor-default items-center gap-2 rounded-md px-1 py-0" data-testid="sidebar-profile-identity-item">
            <Avatar class="size-8 self-end rounded-none avatar-hex" data-testid="sidebar-profile-identity-avatar">
              {#if avatarStyle}
                <AvatarFallback class={avatarStyle.class} style={avatarStyle.style}>
                  {userAvatarSeed}
                </AvatarFallback>
              {:else}
                <AvatarFallback class={cn('rounded-none text-xs font-semibold', avatarChromeFallbackClass)}>
                  {userAvatarSeed}
                </AvatarFallback>
              {/if}
            </Avatar>
            <div class="grid min-w-0 flex-1 text-left leading-tight">
              <span class="truncate text-sm font-medium">{userName}</span>
              <span class="truncate text-xs text-muted-foreground">{userEmail}</span>
            </div>
          </div>
        </Popover.Content>
      </Popover.Root>
    </Sidebar.MenuItem>
  </Sidebar.Menu>
{/if}
