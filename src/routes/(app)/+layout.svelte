<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('layout');
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { browser } from '$app/environment';
  import AppShell from '$lib/components/AppShell.svelte';
  import AuthMethodsPromptDialog from '$lib/components/auth/AuthMethodsPromptDialog.svelte';
  import EntityOpConfirmHost from '$lib/entity-list/EntityOpConfirmHost.svelte';
  import { apiFetch } from '$lib/api';
  import { userProfileStore, type UserProfile } from '$lib/user-profile-store.svelte';
  import { authConfigState, loadAuthConfig } from '$lib/auth-config-store.svelte';
  import { shouldShowEnforcer, showEnforcer } from '$lib/auth-enforcer-store.svelte';
  import { shellNav } from '$lib/shell/modules-shell.svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import { isRouteAccessible, safePageFor } from '$lib/navigation/access-guard';
  import { pushNotification } from '$lib/errors/app-errors';
  import { useModuleTranslations, loadModuleTranslations } from '$lib/i18n/use-module-translations.svelte';
  import { CORE_DICT_MODULES } from '$lib/i18n';
  import { uiLang } from '$lib/i18n/store.svelte';
  import { get } from 'svelte/store';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';
  import { SvelteSet } from 'svelte/reactivity';

  let { children }: { children: Snippet } = $props();

  /**
   * The census gates every (app) page mount — entity pages resolve
   * `/svc/<code>` from `module.entities` (registerEntityServices) at
   * component-init time, the same guarantee the old static map gave.
   * Kicked here, not in onMount: `loading` flips synchronously so the
   * gate below holds the very first render until the fetch settles.
   * Failures still mount children (their own error surfaces take over;
   * the session-expired dialog lives outside this gate by design).
   *
   * Browser-only: during SSR there is no session — the census fetch can
   * only fail (401 noise) and the client re-kicks it at hydration anyway.
   * The gate still holds identically on the client because init runs
   * before the first client render.
   */
  if (browser) void shellNav.loadShellNav();

  // Route-aware translation loader — watches route + language changes.
  // Call-only: the composable registers its own $effect watchers; the return
  // value is unused.
  useModuleTranslations();

  /**
   * Access-axis URL guard — every route under a module-owned prefix must
   * resolve to a leaf that survived the server-side access filter in the
   * `/modules` payload. A denied path (unknown OR filtered — deliberately
   * indistinguishable) pushes an RFC7807 notification naming the page and
   * redirects to the owning module's default leaf (or `/`). Runs on every
   * navigation — direct URL, last-route restore, and in-app links alike.
   */
  $effect(() => {
    const pathname = page.url.pathname;
    const mods = shellNav.modules;
    if (shellNav.loading || mods.length === 0) return;
    if (isRouteAccessible(pathname, mods)) return;
    pushNotification({
      type: '/errors/access-denied',
      title: 'Access denied',
      status: 403,
      detail: `No access to '${pathname}' — it requires an access grant your roles do not hold.`,
      instance: pathname,
      internal_code: 'ACCESS_DENIED',
      severity: 'HIGH',
    });
    void goto(resolve(safePageFor(pathname, mods) as '/'));
  });

  /**
   * P9 open-tracking intercept (ratifica utente 2026-12-28) — the mail
   * deep-link lands the owner on the authenticated explorer carrying the
   * unguessable magic code as `?oc=<token>` (UTM mechanics: the URL is
   * ours, authentication is still required, the code only records). The
   * shell — never the explorer page, which is drivex territory — posts
   * the open to blaise and strips the code from the visible URL. The
   * record is owner-verified server-side: a forwarded link records
   * nothing. Fire-and-forget by design: a failed record must never break
   * the user's landing — the file is already theirs, tracking is the
   * delivery bubble, not the delivery.
   */
  const recordedOpenTokens = new SvelteSet<string>();
  $effect(() => {
    if (!browser) return;
    const token = page.url.searchParams.get('oc');
    if (!token || recordedOpenTokens.has(token)) return;
    recordedOpenTokens.add(token);
    // Strip first — the code is single-use in the UX regardless of the
    // record outcome, and a refresh must not re-fire meaningfully.
    const clean = new URL(page.url);
    clean.searchParams.delete('oc');
    window.history.replaceState(window.history.state, '', clean);
    void apiFetch('/svc/blaise/api/v1/actions/mark_document_opened', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: extJsonStringify({ token })
    }).catch((error) => {
      logger.warn('open-tracking record failed (invisible by design):', error);
    });
  });

  onMount(async () => {
    // Ensure auth config is loaded — shouldShowEnforcer needs it to know
    // which methods are enabled. If config isn't loaded, the enforcer stays
    // hidden (can't decide → don't show).
    await loadAuthConfig();

    try {
      const res = await apiFetch('/api/v1/auth/me');
      if (res.ok) {
        const data = await res.text().then((t) => extJsonParse<{ success: boolean; profile: UserProfile; is_admin?: boolean; has_passkey?: boolean; has_mfa?: boolean; auth_method_enforcer_dismissed?: boolean; permissions?: string[] }>(t));
        if (data.success && data.profile) {
          userProfileStore.set({
            uuid: data.profile.uuid,
            idp_code: data.profile.idp_code,
            idp_org: data.profile.idp_org,
            idp_username: data.profile.idp_username,
            display_name: data.profile.display_name,
            email: data.profile.email,
            avatar_color: data.profile.avatar_color,
            avatar_initials: data.profile.avatar_initials,
            is_admin: data.is_admin === true,
            idp_is_admin: data.profile.idp_is_admin,
            idp_is_verified: data.profile.idp_is_verified,
            idp_email_verified: data.profile.idp_email_verified,
            idp_issuer: data.profile.idp_issuer,
            // Audit fields
            created_at: data.profile.created_at,
            created_by: data.profile.created_by,
            created_by_name: data.profile.created_by_name,
            updated_at: data.profile.updated_at,
            updated_by: data.profile.updated_by,
            updated_by_name: data.profile.updated_by_name,
            version: data.profile.version,
            // Auth method enforcer dialog fields.
            // NO `?? false` fallbacks — we pass the actual response values to
            // shouldShowEnforcer. If the BE omits a field, it stays undefined
            // and the enforcer stays hidden (can't decide → don't show).
            has_passkey: data.has_passkey,
            auth_method_enforcer_dismissed: data.auth_method_enforcer_dismissed,
            has_mfa: data.has_mfa,
            // Expanded permission set for per-CTA enablement (BE stays authoritative).
            permissions: data.permissions,
          });

          // ONE-TIME enforcer decision — made right here, with confirmed
          // /auth/me data in hand. Not reactive, not derived from stale
          // sessionStorage. If this block doesn't run (401, network error),
          // the enforcer stays hidden by default.
          if (
            shouldShowEnforcer({
              has_passkey: data.has_passkey,
              has_mfa: data.has_mfa,
              dismissed: data.auth_method_enforcer_dismissed,
              config: authConfigState.config,
            })
          ) {
            showEnforcer();
          }
        }
      } else if (res.status === 401) {
        // Session is invalid — clear stale profile so the passkey dialog
        // doesn't render on top of the session-expired dialog.
        userProfileStore.clear();
      }
    } catch (error) {
      logger.error('Failed to bootstrap user profile:', error);
    }

    // NO last-route restore here — the cold-boot hijack was undocumented and
    // wrong twice over: it rewrote direct deep links to a stale lastRoute
    // (racing the 401 redirect-cache capture), and its only legitimate case
    // (landing on `/`) is now covered deterministically by the `/` resolver
    // page. lastRoute survives exclusively as the third fallback of
    // resolvePostLoginTarget — its documented contract (auth-session.md).

    // Core dictionaries on app init — the single CORE_DICT_MODULES list:
    // "app" (shell + public pages), "custom" (user-created global keys),
    // "system" (system.entities.* labels + shared chrome needed by every
    // page including service-owned module pages). Each dict revalidates
    // via the same localStorage + ETag flow on every F5.
    for (const dictModule of CORE_DICT_MODULES) {
      await loadModuleTranslations(dictModule, get(uiLang));
    }
  });
</script>

<AppShell>
  {#if shellNav.loading && shellNav.modules.length === 0}
    <!-- First census in flight — hold page mount (see the gate above). -->
  {:else}
    {@render children()}
  {/if}
</AppShell>

<AuthMethodsPromptDialog />
<EntityOpConfirmHost />

