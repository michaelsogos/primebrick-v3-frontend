<script lang="ts">
  /**
   * /system/settings/custody — the KMS custody dashboard (M8).
   *
   * The operator truth about the master key that protects personal data:
   *   - UNSEALED: no anchor exists — the platform cannot encrypt personal
   *     data safely, and the ceremony is offered
   *   - PENDING: a ceremony is mid-flight — VL2 confirmations arrive async
   *     multi-day by design (piece 11), the flow resumes where it left
   *   - SEALED: protection active — generation, last ceremony, recipient
   *     delivery metadata
   *
   * Metadata only, NEVER key material (piece 11 binding): no passphrase, no
   * share, no confirmation code ever renders here — the backend surface
   * physically cannot serve them, and the spec proves the negative.
   */
  import { t } from '$lib/i18n';
  import { onMount } from 'svelte';
  import { Button } from '@primebrick/ui';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Vault } from '@primebrick/ui/vendor/lucide';
  import { RotateCcwKey } from '@primebrick/ui/vendor/lucide';
  import { ShieldCheck } from '@primebrick/ui/vendor/lucide';
  import { TriangleAlert } from '@primebrick/ui/vendor/lucide';
  import { Hourglass } from '@primebrick/ui/vendor/lucide';
  import { Mail } from '@primebrick/ui/vendor/lucide';
  import { CircleCheck } from '@primebrick/ui/vendor/lucide';
  import { CloudOff } from '@primebrick/ui/vendor/lucide';
  import AppPageScaffold from '$lib/components/AppPageScaffold.svelte';
  import KmsCeremonyDialog from '$lib/components/kms-custody/KmsCeremonyDialog.svelte';
  import { apiFetch } from '$lib/api';
  import { extJsonParse } from '$lib/api-ext';
  import { onConnectivityRestored } from '$lib/app-connectivity-events';

  interface StatusRecipient {
    share_index: number;
    recipient: string;
    confirmed: boolean;
  }

  interface PendingObservation {
    ceremony_id: string;
    phase: 'initiated' | 'vl1_acked';
    threshold: number;
    initiated_at: string;
    recipients: StatusRecipient[];
    kind?: 'genesis' | 'rotation';
    rotation_generation?: number;
  }

  interface RotationStatus {
    rotation_id: string;
    generation: number;
    state: 'rotating' | 'sweeping';
    started_at: string;
    schemas: { schema: string; complete: boolean }[];
  }

  interface LastCeremony {
    ceremony_id: string;
    committed_at: string;
    generation: number;
    recipients: StatusRecipient[];
  }

  interface CustodyStatus {
    mesh_root_present: boolean;
    anchor_sealed: boolean;
    generation: number | null;
    ceremony: PendingObservation | null;
    last_ceremony: LastCeremony | null;
    rotation: RotationStatus | null;
  }

  const KMS = '/svc/galahad/api/v1/actions';

  type PageState =
    | { kind: 'loading' }
    | { kind: 'unreachable' }
    | { kind: 'ok'; status: CustodyStatus };

  let pageState = $state<PageState>({ kind: 'loading' });
  let dialogOpen = $state(false);
  let dialogPending = $state<PendingObservation | null>(null);
  let dialogKind = $state<'genesis' | 'rotation'>('genesis');

  const status = $derived(pageState.kind === 'ok' ? pageState.status : null);
  // The tri-state is derived from ground truth, mutually exclusive by
  // construction: PENDING wins over sealed — a rotation ceremony is pending
  // on an already-sealed platform BY DEFINITION (you rotate what is sealed),
  // so the inverse precedence hid every rotation resumption behind the
  // sealed card: the operator could never re-enter a live rotation. The
  // stale-volatile edge the old precedence guarded (commit landed, volatile
  // not yet scrubbed) is a milliseconds-wide backend race, never worth
  // losing the resumption surface for.
  const custodyState = $derived.by<'unsealed' | 'pending' | 'sealed' | null>(() => {
    if (!status) return null;
    if (status.ceremony !== null) return 'pending';
    if (status.anchor_sealed) return 'sealed';
    return 'unsealed';
  });

  async function fetchStatus() {
    try {
      const resp = await apiFetch(`${KMS}/kms-status`);
      if (!resp.ok) {
        pageState = { kind: 'unreachable' };
        return;
      }
      const raw = await resp.text().then((x) => extJsonParse<CustodyStatus>(x));
      // ext-json wire codec: integers arrive as bigint by construction —
      // coerce at this consumer boundary (the same doctrine as the
      // migrations page fmtDuration). Generation/share indices are tiny.
      const normalized: CustodyStatus = {
        ...raw,
        generation: raw.generation === null ? null : Number(raw.generation),
        ceremony: raw.ceremony
          ? {
              ...raw.ceremony,
              threshold: Number(raw.ceremony.threshold),
              recipients: raw.ceremony.recipients.map((r) => ({ ...r, share_index: Number(r.share_index) })),
            }
          : null,
        last_ceremony: raw.last_ceremony
          ? {
              ...raw.last_ceremony,
              generation: Number(raw.last_ceremony.generation),
              recipients: raw.last_ceremony.recipients.map((r) => ({ ...r, share_index: Number(r.share_index) })),
            }
          : null,
      };
      if (raw.rotation) {
        normalized.rotation = { ...raw.rotation, generation: Number(raw.rotation.generation) };
      }
      pageState = { kind: 'ok', status: normalized };
    } catch {
      pageState = { kind: 'unreachable' };
    }
  }

  onMount(() => {
    void fetchStatus();
    const offConnectivity = onConnectivityRestored(() => void fetchStatus());
    const poll = setInterval(() => {
      // rotation sweeps AND the unreachable window both heal themselves —
      // a transient restart must never strand the dashboard on the banner
      // until a manual refresh (prova-del-9 evidence, 2026-12-20).
      if (status?.rotation || pageState.kind === 'unreachable') void fetchStatus();
    }, 5000);
    return () => {
      offConnectivity();
      clearInterval(poll);
    };
  });

  function startCeremony() {
    dialogKind = 'genesis';
    dialogPending = null;
    dialogOpen = true;
  }

  function startRotation() {
    dialogKind = 'rotation';
    dialogPending = null;
    dialogOpen = true;
  }

  function resumeCeremony() {
    dialogPending = status?.ceremony ?? null;
    dialogOpen = true;
  }

  function fmtTimestamp(iso: string | null | undefined): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  }
</script>

<AppPageScaffold>
  <div class="flex flex-col gap-4 overflow-y-auto p-4" data-testid="custody-dashboard">
    {#if pageState.kind === 'loading'}
      <div class="flex items-center justify-center py-12">
        <Spinner />
      </div>

    {:else if pageState.kind === 'unreachable'}
      <div class="rounded-md border border-amber-500/25 bg-amber-500/10 p-4 flex items-center gap-3" data-testid="custody-service-unreachable">
        <CloudOff class="size-5 text-amber-600 dark:text-amber-400 shrink-0" />
        <p class="text-sm text-amber-700 dark:text-amber-300">
          {$t('system.settings.custody.service_starting')}
        </p>
      </div>

    {:else if pageState.kind === 'ok' && status?.rotation}
      <!-- ROTATION IN FLIGHT — the fork-C sweep truth (piece 10.5 ratified:
           sweeping deve essere visibile in FE). Per-schema completion is the
           platform's own metadata; a down service simply keeps its schema
           honestly pending — retirement is never forced. -->
      <div class="rounded-md border border-sky-500/25 bg-sky-500/10 p-4 space-y-3" data-testid="custody-rotation-in-progress">
        <div class="flex items-center gap-2">
          <Hourglass class="size-5 text-sky-600 dark:text-sky-400" />
          <h2 class="text-sm font-medium text-sky-700 dark:text-sky-300">
            {$t('system.settings.custody.rotation.in_progress.title')}
          </h2>
        </div>
        <p class="text-sm text-sky-700/90 dark:text-sky-300/90">
          {$t('system.settings.custody.rotation.in_progress.description')}
        </p>
        <div class="flex items-center gap-2 text-sm text-sky-700/80 dark:text-sky-300/80">
          <span>{$t('system.settings.custody.rotation.started_label')}</span>
          <span class="font-medium" data-testid="custody-rotation-started">{fmtTimestamp(status.rotation.started_at)}</span>
        </div>
        <ul class="space-y-2" data-testid="custody-rotation-schemas">
          {#each status.rotation.schemas as s (s.schema)}
            <li class="flex items-center gap-2 text-sm">
              {#if s.complete}
                <CircleCheck class="size-4 text-emerald-600 dark:text-emerald-400" />
                <span>{s.schema}</span>
                <span class="text-emerald-600 dark:text-emerald-400" data-testid={`custody-rotation-schema-complete-${s.schema}`}>
                  {$t('system.settings.custody.rotation.schema_complete')}
                </span>
              {:else}
                <Hourglass class="size-4 text-muted-foreground" />
                <span>{s.schema}</span>
                <span class="text-muted-foreground" data-testid={`custody-rotation-schema-pending-${s.schema}`}>
                  {$t('system.settings.custody.rotation.schema_pending')}
                </span>
              {/if}
            </li>
          {/each}
        </ul>
      </div>

    {:else if custodyState === 'unsealed'}
      <!-- UNSEALED — the platform truthfully says it cannot protect personal
           data yet, and offers the ceremony. Never alarmist, never hidden. -->
      <div class="rounded-md border border-amber-500/25 bg-amber-500/10 p-4 space-y-3" data-testid="custody-state-unsealed">
        <div class="flex items-center gap-2">
          <TriangleAlert class="size-5 text-amber-600 dark:text-amber-400" />
          <h2 class="text-sm font-medium text-amber-700 dark:text-amber-300">
            {$t('system.settings.custody.state.unsealed.title')}
          </h2>
        </div>
        <p class="text-sm text-amber-700/90 dark:text-amber-300/90">
          {$t('system.settings.custody.state.unsealed.description')}
        </p>
        <div>
          <Button data-testid="custody-ceremony-start" onclick={startCeremony}>
            <Vault class="size-4 mr-2" />
            {$t('system.settings.custody.start_ceremony')}
          </Button>
        </div>
      </div>

    {:else if custodyState === 'pending'}
      <!-- PENDING — mid-ceremony truth: confirmations arrive async multi-day
           by design; the operator leaves and resumes, never holds a dialog
           open for days. -->
      <div class="rounded-md border border-sky-500/25 bg-sky-500/10 p-4 space-y-3" data-testid="custody-state-pending">
        <div class="flex items-center gap-2">
          <Hourglass class="size-5 text-sky-600 dark:text-sky-400" />
          <h2 class="text-sm font-medium text-sky-700 dark:text-sky-300">
            {$t('system.settings.custody.state.pending.title')}
          </h2>
        </div>
        <p class="text-sm text-sky-700/90 dark:text-sky-300/90">
          {$t('system.settings.custody.state.pending.description')}
        </p>
        <div>
          <Button data-testid="custody-ceremony-resume" onclick={resumeCeremony}>
            <Vault class="size-4 mr-2" />
            {$t('system.settings.custody.resume_ceremony')}
          </Button>
        </div>
      </div>

      {#if status?.ceremony}
        <div class="rounded-md border p-4 space-y-3">
          <h3 class="text-sm font-medium">{$t('system.settings.custody.recipients_title')}</h3>
          <ul class="space-y-2" data-testid="custody-recipients-list">
            {#each status.ceremony.recipients as r (r.share_index)}
              <li class="flex items-center gap-2 text-sm">
                <Mail class="size-3.5 text-muted-foreground" />
                <span>{r.recipient}</span>
                {#if r.confirmed}
                  <span class="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                    <CircleCheck class="size-4" />
                    {$t('system.settings.custody.recipient_confirmed')}
                  </span>
                {:else}
                  <span class="flex items-center gap-1 text-muted-foreground">
                    <Hourglass class="size-4" />
                    {$t('system.settings.custody.recipient_awaiting')}
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
      {/if}

    {:else if custodyState === 'sealed'}
      <!-- SEALED — protection active. Metadata only: who holds a piece and
           who confirmed — NEVER what they hold. -->
      <div class="rounded-md border border-emerald-500/20 bg-emerald-500/10 p-4 space-y-3" data-testid="custody-state-sealed">
        <div class="flex items-center gap-2">
          <ShieldCheck class="size-5 text-emerald-600 dark:text-emerald-400" />
          <h2 class="text-sm font-medium text-emerald-700 dark:text-emerald-300">
            {$t('system.settings.custody.state.sealed.title')}
          </h2>
        </div>
        <p class="text-sm text-emerald-700/90 dark:text-emerald-300/90">
          {$t('system.settings.custody.state.sealed.description')}
        </p>
        {#if !status?.rotation && status?.ceremony === null}
          <div>
            <Button data-testid="custody-rotation-start" onclick={startRotation}>
              <RotateCcwKey class="size-4 mr-2" />
              {$t('system.settings.custody.rotation.cta')}
            </Button>
          </div>
        {/if}
      </div>

      <div class="rounded-md border p-4 space-y-3">
        <div class="grid gap-2 text-sm">
          <div class="flex items-center gap-2">
            <span class="text-muted-foreground">{$t('system.settings.custody.generation_label')}</span>
            <span class="font-medium" data-testid="custody-generation">{status?.generation}</span>
          </div>
          {#if status?.last_ceremony}
            <div class="flex items-center gap-2">
              <span class="text-muted-foreground">{$t('system.settings.custody.last_ceremony_label')}</span>
              <span class="font-medium" data-testid="custody-last-ceremony">{fmtTimestamp(status.last_ceremony.committed_at)}</span>
            </div>
          {/if}
        </div>
      </div>

      {#if status?.last_ceremony}
        <div class="rounded-md border p-4 space-y-3">
          <h3 class="text-sm font-medium">{$t('system.settings.custody.recipients_title')}</h3>
          <ul class="space-y-2" data-testid="custody-recipients-list">
            {#each status.last_ceremony.recipients as r (r.share_index)}
              <li class="flex items-center gap-2 text-sm">
                <Mail class="size-3.5 text-muted-foreground" />
                <span>{r.recipient}</span>
                {#if r.confirmed}
                  <span class="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                    <CircleCheck class="size-4" />
                    {$t('system.settings.custody.recipient_confirmed')}
                  </span>
                {:else}
                  <span class="flex items-center gap-1 text-muted-foreground">
                    <Hourglass class="size-4" />
                    {$t('system.settings.custody.recipient_awaiting')}
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    {/if}
  </div>
</AppPageScaffold>

<KmsCeremonyDialog
  bind:open={dialogOpen}
  kind={dialogKind}
  pending={dialogPending}
  oncompleted={() => void fetchStatus()}
  onclosed={() => void fetchStatus()}
/>
