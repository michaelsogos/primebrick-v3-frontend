<script lang="ts">
  import { browser } from '$app/environment';
  import { onMount } from 'svelte';
  import type { Snippet } from 'svelte';
  import AppTopbar from '$lib/components/AppTopbar.svelte';
  import AppSidebar from '$lib/components/AppSidebar.svelte';
  import AppServerBanner from '$lib/components/AppServerBanner.svelte';
  import PageHeader from '$lib/components/page-header/PageHeader.svelte';
  import AppPageScaffold from '$lib/components/AppPageScaffold.svelte';
  import { Toaster } from '$lib/components/ui/sonner';
  import SheetHost from '$lib/shell/sheets/SheetHost.svelte';
  import * as Sidebar from '$lib/components/ui/sidebar';
  import { SIDEBAR_COOKIE_NAME } from '$lib/components/ui/sidebar/constants';
  import { t } from '$lib/i18n';
  import { loadShellNav } from '$lib/shell/modules-shell.svelte';
  import { shellNav } from '$lib/shell/modules-shell.svelte';
  import { backendState, probeHealth } from '$lib/backend-availability';
  import { pushNotification } from '$lib/errors/app-errors';
  import { startServicesStream, stopServicesStream } from '$lib/services-store.svelte';
  import { userPreferences } from '$lib/composables/useUserPreferences.svelte';

  let { children }: { children: Snippet } = $props();

  const SIDEBAR_EXPANDED_MIN_WIDTH = 1280;

  function readSidebarCookiePreference(): boolean | null {
    if (!browser) return null;
    const entry = document.cookie
      .split('; ')
      .find((row) => row.startsWith(`${SIDEBAR_COOKIE_NAME}=`));
    if (!entry) return null;
    const value = decodeURIComponent(entry.slice(SIDEBAR_COOKIE_NAME.length + 1));
    if (value === 'true') return true;
    if (value === 'false') return false;
    return null;
  }

  const savedSidebarPreference = readSidebarCookiePreference();
  let sidebarOpen = $state(
    savedSidebarPreference ?? (browser ? window.innerWidth >= SIDEBAR_EXPANDED_MIN_WIDTH : true),
  );
  let hasExplicitSidebarPreference = $state(savedSidebarPreference !== null);

  $effect(() => {
    if (!browser || hasExplicitSidebarPreference) return;
    const syncResponsiveDefault = () => {
      sidebarOpen = window.innerWidth >= SIDEBAR_EXPANDED_MIN_WIDTH;
    };
    syncResponsiveDefault();
    window.addEventListener('resize', syncResponsiveDefault);
    return () => window.removeEventListener('resize', syncResponsiveDefault);
  });

  let wasOffline = $state(false);
  const backendOffline = $derived(backendState.offline);

  onMount(() => {
    void probeHealth();
    void loadShellNav();
    void userPreferences.load();
    startServicesStream();

    const onUnhandledRejection = (e: PromiseRejectionEvent) => {
      const reason = e.reason;
      const fallback = $t('app.errors.unhandled_rejection_fallback');
      const msg = reason instanceof Error ? reason.message : String(reason ?? fallback);
      pushNotification({ impact: 'HIGH', message: msg, scope: $t('app.errors.unhandled_rejection') });
    };
    const onWindowError = (e: ErrorEvent) => {
      const fallback = $t('app.errors.unhandled_error_fallback');
      const msg = e.error instanceof Error ? e.error.message : e.message;
      pushNotification({
        impact: 'HIGH',
        message: msg || fallback,
        scope: $t('app.errors.unhandled_error')
      });
    };
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    window.addEventListener('error', onWindowError);
    return () => {
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      window.removeEventListener('error', onWindowError);
      stopServicesStream();
    };
  });

  /** Poll while BE is unreachable, or while BE is up but any infrastructure component is down (503 health). */
  $effect(() => {
    if (!browser) return;
    const checks = backendState.health?.checks;
    const dbDown = checks !== undefined && !checks.db?.ok;
    const redisDown = checks !== undefined && !checks.redis?.ok;
    const natsDown = checks !== undefined && !checks.nats?.ok;
    const idpDown = checks !== undefined && !checks.idp?.ok;
    if (!backendState.offline && !dbDown && !redisDown && !natsDown && !idpDown) return;
    const id = setInterval(() => void probeHealth(), 5000);
    return () => clearInterval(id);
  });

  // When we recover from offline, re-attempt loading modules once.
  $effect(() => {
    const off = backendOffline;
    if (off) {
      wasOffline = true;
      return;
    }
    if (!wasOffline) return;
    wasOffline = false;
    if (shellNav.loading) return;
    if (shellNav.unreachable || shellNav.error) void loadShellNav();
  });
</script>

<div class="flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground">
  <Toaster />
  <SheetHost />

  <!--
    Single route tree: one `{@render children()}`.
    Previously we duplicated desktop + mobile columns, which mounted every page twice (duplicate effects, duplicate errors).
  -->
  <Sidebar.Provider
    bind:open={sidebarOpen}
    onOpenChange={() => {
      hasExplicitSidebarPreference = true;
    }}
    class="flex h-full min-h-0 min-w-0 w-full max-w-full flex-1 flex-row bg-background"
  >
    <AppSidebar />

    <!-- Sidebar.Inset renders `<main>`; keep a single main landmark (no nested `<main>`). -->
    <Sidebar.Inset class="min-h-0 flex-1">
      <!-- z-40 above main (z-0) so topbar chrome (command palette, menus) paints over scrolling page content. -->
      <div class="relative z-40 shrink-0">
        <AppTopbar />
        <AppServerBanner />
      </div>

      <!-- MANDATORY page chrome — every (app) page inherits the fixed
           header anatomy (breadcrumb · ★ · h1 · description · presence).
           The ONLY opt-out is the route decl's `chrome:'remote'` flag,
           honored inside PageHeader itself. -->
      <PageHeader />

      <!-- MANDATORY body chrome — every (app) page inherits the bordered
           rounded container (outer gap + content box). Pages and remote
           chunks NEVER draw it themselves: they render INSIDE it. -->
      <div class="relative z-0 min-h-0 min-w-0 flex-1 overflow-auto">
        <AppPageScaffold>{@render children()}</AppPageScaffold>
      </div>
    </Sidebar.Inset>
  </Sidebar.Provider>
</div>

