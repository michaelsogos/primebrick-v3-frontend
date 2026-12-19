<script lang="ts">
  /**
   * `/` — resolver-only home, NEVER a content page. The blank-div era ended
   * with the user-ratified contract (2026-12-12): "a `/` deve corrispondere
   * un default calcolato". The computation composes the same algebra every
   * nav level already uses — `projectRootForests` + canonical root order
   * (`compareNavRootEntries`: business alpha, System last) + `defaultNavLeaf`
   * (the `default:true` leaf wins, otherwise first leaf in tree order) —
   * nothing here is re-implemented, it is the launcher/breadcrumb semantics
   * applied to the root scope.
   *
   * Resolution lives in the COMPONENT, never in `load()` — same deadlock
   * constraint as the catch-all (the census fetch can be enqueued by the
   * session-expired flow, and `load()` awaiting it would never return).
   * The redirect uses replaceState: `/` is a transit, never history.
   *
   * Zero-access edge (census fine, not a single navigable leaf anywhere):
   * an informative surface replaces the redirect — never a blank page.
   * Census failure: the shell error surfaces own that state; this page
   * stays in its resolving skeleton.
   */
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { shellNav } from '$lib/shell/modules-shell.svelte';
  import { projectRootForests, projectHomeLeaf } from '$lib/shell/nav-projection';
  import { resolveNavLabel } from '$lib/shell/module-label';
  import { t } from '$lib/i18n';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import { LoaderCircle, Lock } from '@primebrick/ui/vendor/lucide';

  let zeroAccess = $state(false);

  function labelOf(labelKey: string): string {
    return resolveNavLabel(labelKey, shellNav.modules, $t);
  }

  $effect(() => {
    if (shellNav.loading) return;
    const modules = shellNav.modules;
    // Empty census = failure state (shell error surfaces own it) or a
    // zero-content install — either way there is nothing to resolve here.
    if (modules.length === 0) return;
    const href = projectHomeLeaf(projectRootForests(modules, labelOf));
    if (!href) {
      zeroAccess = true;
      return;
    }
    void goto(resolve(href as '/'), { replaceState: true });
  });
</script>

{#if zeroAccess}
  <div class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center" data-testid="home-zero-access">
    <Lock class="size-8 text-muted-foreground" aria-hidden="true" />
    <p class="max-w-md text-sm text-muted-foreground">{$t('app.nav.no_accessible_pages')}</p>
  </div>
{:else}
  <div class="flex flex-1 flex-col gap-3 p-6" data-testid="home-resolving" aria-busy="true">
    <div class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="size-4 animate-spin" />
      {$t('app.remote_page.loading')}
    </div>
    <Skeleton class="h-8 w-1/3" />
    <Skeleton class="h-4 w-full" />
    <Skeleton class="h-4 w-2/3" />
  </div>
{/if}
