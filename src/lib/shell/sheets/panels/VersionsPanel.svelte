<script lang="ts">
  import { Badge } from '@primebrick/ui';
  import { Accordion } from '@primebrick/ui';
  import { DynamicIcon } from '@primebrick/ui';
  import BrowserClientInfo from '$lib/components/BrowserClientInfo.svelte';
  import { APP_VERSION } from '$lib/version';
  import { backendState } from '$lib/backend-availability';
  import { t } from '$lib/i18n';
  import { SheetPanelLayout } from '@primebrick/ui';
  import { chipLabel, chipClass, type HealthChip } from '$lib/composables/useHealthChip';
  import { cn } from '$lib/utils';
  import { servicesState, aggregateStatus, groupByCode } from '$lib/services-store.svelte';
  import { shellNav } from '$lib/shell/modules-shell.svelte';
  import { openSheet } from '$lib/shell/sheets/sheet-manager.svelte';
  import { licensingBadgeClass, licensingStateLabel } from '$lib/licensing-state';
  import type { ServiceInfo } from '$lib/api-types';
  import { fromStore } from 'svelte/store';
  import { uiLang } from '$lib/i18n/store.svelte';
  import { loadModuleTranslations } from '$lib/i18n/use-module-translations.svelte';
  import { Blocks } from '@primebrick/ui/vendor/lucide';
  import { Cloud } from '@primebrick/ui/vendor/lucide';
  import { CloudOff } from '@primebrick/ui/vendor/lucide';
  import { AlertCircle } from '@primebrick/ui/vendor/lucide';
  import { CircleQuestionMark } from '@primebrick/ui/vendor/lucide';
  import { Database } from '@primebrick/ui/vendor/lucide';
  import { ShieldAlert } from '@primebrick/ui/vendor/lucide';
  import { Package } from '@primebrick/ui/vendor/lucide';
  import { PanelsTopLeft } from '@primebrick/ui/vendor/lucide';
  import { Server } from '@primebrick/ui/vendor/lucide';
  import { KeyRound } from '@primebrick/ui/vendor/lucide';
  import { DatabaseZap } from '@primebrick/ui/vendor/lucide';
  import { Radio } from '@primebrick/ui/vendor/lucide';
  import { BrainCircuit } from '@primebrick/ui/vendor/lucide';

  const healthChip = $derived(backendState.healthChip as HealthChip);
  const healthChipLabel = $derived(chipLabel(healthChip));
  const healthChipClass = $derived(chipClass(healthChip));

  const groupedServices = $derived(groupByCode(servicesState.services));
  const lang = fromStore(uiLang);

  /** Every listed module's `label_key` resolves against the OWNING
   *  service's dict — dicts are route-loaded, so this panel pre-loads
   *  each contributor's dict best-effort (dead service → deduped
   *  raw-key → `name` fallback, no scream). Same side effect
   *  `useCensusSubjectOptions` owns for callable labels. */
  $effect(() => {
    for (const code of groupedServices.keys()) {
      const m = shellNav.modules.find((x) => x.id === code);
      void loadModuleTranslations(m?.translations_module ?? code, lang.current, { bestEffort: true });
    }
  });

  /** Module display-name key — the census `label_key` wins (the
   *  documented single display-name source for every UI surface), then
   *  the registry row's own `label_key`. Resolution happens in markup so
   *  `$t` stays reactive to a language switch; raw `name`/`code` are the
   *  fallback when the key is absent or unresolved (same shape as
   *  `ServiceRecordPanel.serviceLabel`). */
  function moduleLabelKey(code: string, module: ServiceInfo): string | undefined {
    return shellNav.modules.find((m) => m.id === code)?.label_key ?? module.label_key;
  }

  function statusBadgeClass(status: string): string {
    switch (status) {
      case 'online':
        return 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
      case 'going_live':
        return 'border-yellow-500/25 bg-yellow-500/10 text-yellow-700 dark:text-yellow-300';
      case 'offline':
        return 'border-red-500/25 bg-red-500/10 text-red-700 dark:text-red-300';
      case 'unknown':
        return 'border-border/60 bg-muted/30 text-muted-foreground';
      default:
        return 'border-border/60 bg-muted/30 text-muted-foreground';
    }
  }

  function statusDotClass(status: string): string {
    switch (status) {
      case 'online':
        return 'bg-emerald-500';
      case 'going_live':
        return 'bg-yellow-500';
      case 'offline':
        return 'bg-red-500';
      case 'unknown':
        return 'bg-neutral-400 dark:bg-neutral-500';
      default:
        return 'bg-neutral-400 dark:bg-neutral-500';
    }
  }
</script>

<SheetPanelLayout contentClass="px-4 pb-4">
  {#snippet icon()}
    <Blocks class="size-4" />
  {/snippet}
  {#snippet title()}
    {$t('app.health.versions_title')}
  {/snippet}

  <Accordion.Root type="multiple" class="w-full" value={['core']}>

      <!-- 1. Core Modules -->
      <Accordion.Item value="core" data-testid="versions-accordion-core">
        <Accordion.Trigger>{$t('app.health.core_modules_title')}</Accordion.Trigger>
        <Accordion.Content class="py-3">
          <div class="space-y-3">
            <div class="flex items-center justify-between gap-3 text-sm">
              <div class="flex items-center gap-2 text-muted-foreground">
                <PanelsTopLeft class="size-4 shrink-0 text-primary" />
                <span>{$t('app.health.shell_version')}</span>
              </div>
              <Badge variant="outline" class="font-mono text-[11px] font-medium tabular-nums">
                v{APP_VERSION}
              </Badge>
            </div>

            <div class="flex items-center justify-between gap-3 text-sm">
              <div class="flex items-center gap-2 text-muted-foreground">
                <Server class="size-4 shrink-0 text-primary" />
                <span>{$t('app.health.backend_version')}</span>
              </div>
              <div class="flex items-center gap-2">
                <Badge
                  variant="outline"
                  class={cn('gap-1 font-mono text-[11px] font-medium', healthChipClass)}
                >
                  {#if healthChip === 'backend_offline'}
                    <CloudOff class="size-3.5 opacity-90" />
                  {:else if healthChip === 'db_offline'}
                    <Database class="size-3.5 opacity-90" />
                  {:else if healthChip === 'idp_offline'}
                    <ShieldAlert class="size-3.5 opacity-90" />
                  {:else}
                    <Cloud class="size-3.5 opacity-90" />
                  {/if}
                  <span>{healthChipLabel}</span>
                </Badge>
                <Badge variant="outline" class="font-mono text-[11px] font-medium tabular-nums">
                  {backendState.health?.version ? `v${backendState.health.version}` : '—'}
                </Badge>
              </div>
            </div>

            <div class="flex items-center justify-between gap-3 text-sm">
              <div class="flex items-center gap-2 text-muted-foreground">
                <KeyRound class="size-4 shrink-0 text-primary" />
                <span>{$t('app.health.identity_provider')}</span>
              </div>
              <div class="flex items-center gap-2">
                {#if backendState.health?.checks?.idp?.ok}
                  <Badge variant="outline" class="gap-1 border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300 font-mono text-[11px] font-medium">
                    <Cloud class="size-3.5 opacity-90" />
                    {backendState.health.checks.idp.type || 'Casdoor™'}
                  </Badge>
                  <Badge variant="outline" class="font-mono text-[11px] font-medium tabular-nums">
                    {backendState.health.checks.idp.version || 'unknown'}
                  </Badge>
                {:else}
                  <Badge variant="outline" class={cn('gap-1 font-mono text-[11px] font-medium', statusBadgeClass('offline'))}>
                    <CloudOff class="size-3.5 opacity-90" />
                    Offline
                  </Badge>
                {/if}
              </div>
            </div>

            <div class="flex items-center justify-between gap-3 text-sm">
              <div class="flex items-center gap-2 text-muted-foreground">
                <DatabaseZap class="size-4 shrink-0 text-primary" />
                <span>{$t('app.health.redis')}</span>
              </div>
              <div class="flex items-center gap-2">
                {#if backendState.health?.checks?.redis?.ok}
                  <Badge variant="outline" class={cn('gap-1 font-mono text-[11px] font-medium', statusBadgeClass('online'))}>
                    <Cloud class="size-3.5 opacity-90" />
                    Online
                  </Badge>
                  <Badge variant="outline" class="font-mono text-[11px] font-medium tabular-nums">
                    {backendState.health.checks.redis.version || 'unknown'}
                  </Badge>
                {:else}
                  <Badge variant="outline" class={cn('gap-1 font-mono text-[11px] font-medium', statusBadgeClass('offline'))}>
                    <CloudOff class="size-3.5 opacity-90" />
                    Offline
                  </Badge>
                {/if}
              </div>
            </div>

            <div class="flex items-center justify-between gap-3 text-sm">
              <div class="flex items-center gap-2 text-muted-foreground">
                <Radio class="size-4 shrink-0 text-primary" />
                <span>{$t('app.health.nats')}</span>
              </div>
              <div class="flex items-center gap-2">
                {#if backendState.health?.checks?.nats?.ok}
                  <Badge variant="outline" class={cn('gap-1 font-mono text-[11px] font-medium', statusBadgeClass('online'))}>
                    <Cloud class="size-3.5 opacity-90" />
                    Online
                  </Badge>
                  <Badge variant="outline" class="font-mono text-[11px] font-medium tabular-nums">
                    {backendState.health.checks.nats.version || 'unknown'}
                  </Badge>
                {:else}
                  <Badge variant="outline" class={cn('gap-1 font-mono text-[11px] font-medium', statusBadgeClass('offline'))}>
                    <CloudOff class="size-3.5 opacity-90" />
                    Offline
                  </Badge>
                {/if}
              </div>
            </div>

            <!-- AI LLM — optional infra, does not affect overall health badge -->
            <div class="flex items-center justify-between gap-3 text-sm">
              <div class="flex items-center gap-2 text-muted-foreground">
                <BrainCircuit class="size-4 shrink-0 text-primary" />
                <span>{$t('app.health.ai_llm')}</span>
              </div>
              <div class="flex items-center gap-2">
                {#if backendState.health?.checks?.llm?.ok}
                  <Badge variant="outline" class={cn('gap-1 font-mono text-[11px] font-medium', statusBadgeClass('online'))}>
                    <Cloud class="size-3.5 opacity-90" />
                    Online
                  </Badge>
                  {#if backendState.health.checks.llm.model}
                    <Badge variant="outline" class="font-mono text-[11px] font-medium" title={$t('app.health.ai_llm')}>
                      {backendState.health.checks.llm.model}
                    </Badge>
                  {/if}
                  {#if backendState.health.checks.llm.version}
                    <Badge variant="outline" class="font-mono text-[11px] font-medium tabular-nums">
                      {backendState.health.checks.llm.version}
                    </Badge>
                  {/if}
                {:else}
                  <Badge variant="outline" class={cn('gap-1 font-mono text-[11px] font-medium', statusBadgeClass('offline'))}>
                    <CloudOff class="size-3.5 opacity-90" />
                    Offline
                  </Badge>
                {/if}
              </div>
            </div>
          </div>
        </Accordion.Content>
      </Accordion.Item>

      <!-- 2. Installed Modules -->
      <Accordion.Item value="installed" data-testid="versions-accordion-installed">
        <Accordion.Trigger>{$t('app.health.installed_modules_title')}</Accordion.Trigger>
        <Accordion.Content class="py-3">
          {#if servicesState.loading}
            <div class="text-xs text-muted-foreground">{$t('app.common.loading')}</div>
          {:else if groupedServices.size === 0}
            <div class="text-xs text-muted-foreground">{$t('app.health.no_microservices')}</div>
          {:else}
            <div class="space-y-2">
              {#each groupedServices as [code, instances] (code)}
                {@const isReserved = instances[0].is_reserved === true}
                {@const aggStatus = aggregateStatus(instances)}
                {@const healthyCount = instances.filter((i) => i.status === 'online').length}
                {@const module = instances[0] as ServiceInfo}
                {@const lk = moduleLabelKey(code, module)}
                {@const resolvedName = lk ? $t(lk) : ''}
                {@const displayName = resolvedName && resolvedName !== lk ? resolvedName : (module.name || code)}
                {@const showCodeNote = displayName !== code}
                {@const beStatus = backendState.offline ? 'offline' : 'online'}
                <button
                  type="button"
                  class="w-full cursor-pointer space-y-2 rounded-lg border-primary-gradient p-3 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="versions-installed-module-item"
                  data-service-code={code}
                  onclick={() => openSheet('service.record', { code }, { stack: true })}
                >
                  <!-- Line 1: icon + name (left) | status badge + count/reserved badge (right) -->
                  <div class="flex items-center justify-between gap-3">
                    <div class="flex min-w-0 items-center gap-2">
                      {#if module.icon && module.icon_type === 'icon'}
                        <DynamicIcon name={module.icon} size={18} class="shrink-0 text-primary" />
                      {:else if module.icon && module.icon_type === 'url'}
                        <img src={module.icon} alt={displayName} class="size-[18px] shrink-0 rounded" />
                      {:else if module.icon && module.icon_type === 'base64'}
                        <img src="data:image/png;base64,{module.icon}" alt={displayName} class="size-[18px] shrink-0 rounded" />
                      {:else}
                        <Package class="size-[18px] shrink-0 text-muted-foreground" />
                      {/if}
                      <span class="truncate text-sm font-medium">{displayName}</span>
                      {#if showCodeNote}
                        <span class="shrink-0 font-mono text-[10px] text-muted-foreground/70">{code}</span>
                      {/if}
                    </div>

                    <div class="flex shrink-0 items-center gap-1.5">
                      <!-- Status badge -->
                      {#if isReserved}
                        <Badge
                          variant="outline"
                          class={cn('gap-1 font-mono text-[11px] font-medium', healthChipClass)}
                        >
                          {#if healthChip === 'backend_offline'}
                            <CloudOff class="size-3.5 opacity-90" />
                          {:else if healthChip === 'db_offline'}
                            <Database class="size-3.5 opacity-90" />
                          {:else if healthChip === 'idp_offline'}
                            <ShieldAlert class="size-3.5 opacity-90" />
                          {:else}
                            <Cloud class="size-3.5 opacity-90" />
                          {/if}
                          <span>{healthChipLabel}</span>
                        </Badge>
                      {:else}
                        <Badge
                          variant="outline"
                          class={cn('gap-1 font-mono text-[11px] font-medium', statusBadgeClass(aggStatus))}
                        >
                          {#if aggStatus === 'online'}
                            <Cloud class="size-3.5 opacity-90" />
                          {:else if aggStatus === 'going_live'}
                            <AlertCircle class="size-3.5 opacity-90" />
                          {:else if aggStatus === 'unknown'}
                            <CircleQuestionMark class="size-3.5 opacity-90" />
                          {:else}
                            <CloudOff class="size-3.5 opacity-90" />
                          {/if}
                          <span>{$t(`app.health.${aggStatus}`)}</span>
                        </Badge>
                      {/if}

                      <!-- Second badge: instances count (non-reserved) or Reserved (reserved) -->
                      {#if isReserved}
                        <Badge variant="outline" class="text-[11px] font-medium">
                          {$t('system.settings.modules.reserved')}
                        </Badge>
                      {:else}
                        <Badge variant="outline" class="font-mono text-[11px] font-medium tabular-nums">
                          {healthyCount}/{instances.length}
                        </Badge>
                      {/if}

                    </div>
                  </div>

                  <!-- Line 2: description (left) + licensing state (right) -->
                  <div class="flex items-center justify-between gap-2">
                    {#if module.description}
                      <p class="min-w-0 truncate text-xs text-muted-foreground">
                        {module.description.length > 255 ? module.description.slice(0, 255) + '…' : module.description}
                      </p>
                    {:else}
                      <span></span>
                    {/if}
                    <Badge
                      variant="outline"
                      class={cn('shrink-0 text-[11px] font-medium', licensingBadgeClass(module.licensing))}
                      data-testid="versions-installed-licensing-badge"
                    >
                      {licensingStateLabel(module.licensing, $t)}
                    </Badge>
                  </div>

                  <!-- Line 3: instances list (left) + status dot (right) -->
                  <div class="space-y-1">
                    {#if isReserved}
                      <div class="flex items-center justify-between gap-3 text-xs">
                        <div class="truncate text-muted-foreground">{$t('app.health.backend_version')}</div>
                        <div class={cn('size-2 rounded-full', statusDotClass(beStatus))}></div>
                      </div>
                    {:else}
                      {#each instances as inst (inst.base_url)}
                        <div class="flex items-center justify-between gap-3 text-xs">
                          <div class="truncate text-muted-foreground">{inst.base_url}</div>
                          <div class={cn('size-2 rounded-full', statusDotClass(inst.status))}></div>
                        </div>
                      {/each}
                    {/if}
                  </div>
                </button>
              {/each}
            </div>
          {/if}
        </Accordion.Content>
      </Accordion.Item>

      <!-- 3. System Info -->
      <Accordion.Item value="system" data-testid="versions-accordion-system">
        <Accordion.Trigger>{$t('app.health.system_info_title')}</Accordion.Trigger>
        <Accordion.Content class="py-3">
          <BrowserClientInfo />
        </Accordion.Content>
      </Accordion.Item>

    </Accordion.Root>
</SheetPanelLayout>
