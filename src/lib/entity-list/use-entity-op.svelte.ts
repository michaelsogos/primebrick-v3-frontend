/**
 * use-entity-op — the governed invoker for entity ops.
 *
 * ONE construction point for entity write actions: any component firing
 * an `entity_op`-family action calls `runEntityOp` instead of
 * hand-rolling `apiFetch`. The invoker owns:
 *
 *   - **the mandatory confirm gate** — `delete.*`/`purge.*`/`restore.*`
 *     ops, any op whose declared `endpoint.method === 'DELETE'`, and any
 *     op whose `meta.actions[op].confirm_key` is set CANNOT run
 *     unconfirmed: `runEntityOp` awaits the shared dialog and refuses
 *     (returns `false`) on cancel. The confirm channel is module-level
 *     state rendered by ONE `<EntityOpConfirmHost>` mounted in
 *     `(app)/+layout.svelte` — the channel exists by construction, not
 *     by per-page wiring (the dict page's missing `dialogs` composable
 *     is exactly how a raw DELETE once shipped unconfirmed).
 *   - **endpoint resolution** from `meta.actions` (`findActionEndpoint`
 *     + `fillActionPath`), with the `/api/v1/entities/{entity}`
 *     convention fallback for stale/mocked metas;
 *   - **MFA step-up** on every request — `executeWithToken` wraps the
 *     call uniformly (previously only dict deletes had it; standard ELT
 *     deletes would have failed opaquely on a step-up requirement);
 *   - **RFC7807 failure → pushNotification** and the convention toasts
 *     (delete success toast; restore succeeds silently) + `onDone`.
 *
 * Severity comes from the op's own chrome (`ActionColor`): delete/purge
 * default `destructive`, restore `warning` — the same closed vocabulary
 * `entity-confirm-dialogs` documents.
 *
 * Callers with no declared endpoint (e.g. dict `restore.bulk` = per-row
 * loop — the entity-router exposes no bulk restore) pass an explicit
 * `execute` executor; the gate still applies. Local-only drops
 * (`dict-pending-delete`) never call this — there is no request to guard.
 */
import { get } from 'svelte/store';
import { t } from '$lib/i18n';
import { apiFetch, entityApiBase, serviceApiPrefix } from '$lib/api';
import { extJsonParse, extJsonStringify } from '$lib/api-ext';
import { useMfaStepUp } from '$lib/composables/useMfaStepUp.svelte';
import { pushNotification } from '$lib/errors/app-errors';
import { findActionEndpoint, fillActionPath } from './action-endpoints';
import type { EntityAction, EntityActionEndpoint, EntityMeta } from './types';
import { toDisplayString } from '@primebrick/ui';
import { matchReasonGraphRow, resolveReasonVerdict } from '@primebrick/core';
import { interpolateTemplate } from '$lib/template-interpolate';
import type { ReasonGraphRow } from '@primebrick/core';
import { createLogger } from '$lib/observability/logger';

const logger = createLogger('use-entity-op.svelte');

/** Chrome fields an op may override via `meta.actions[op]` — the shape
 *  the confirm dialogs already consume (ELT's `ActionChrome`). */
export type EntityOpChrome = Pick<EntityAction, 'label_key' | 'icon' | 'color' | 'confirm_key' | 'busy_key'>;

export type EntityOpFamily = 'delete' | 'restore' | 'generic';
export type EntityOpScope = 'single' | 'bulk';

export interface EntityOpConfirmRequest {
  family: EntityOpFamily;
  scope: EntityOpScope;
  entity: string;
  entities_ns?: string;
  recordName?: string;
  count?: number;
  chrome?: EntityOpChrome;
  /** Bulk scope choicebox — when present the bulk dialogs render the
   *  selected/all Choicebox bound to the caller's scope state. */
  scopeChoice?: {
    readonly value: 'selected' | 'all';
    onChange: (v: 'selected' | 'all') => void;
  };
  /** Rows matching the current filters — the 'all' scope count. */
  totalCount?: bigint;
  /** Irreversible operation (purge-family) — the ONE confirm dialog renders
   *  the destructive undo-warning banner at the end of its body. Derived at
   *  the invocation point where the op is known; the host stays a renderer. */
  irreversible?: boolean;
  /** `@ReasonOf` merged capture (D6) — present when the op's watched-field
   *  transition evaluates to an `ask` verdict: the ONE confirm dialog
   *  embeds the required vocabulary combobox and the confirm CTA stays
   *  disabled until a reason is chosen. Options carry the uuid (engine
   *  identity) and the label_key (the verbatim value the write stores). */
  reasonCapture?: {
    field: string;
    options: { uuid: string; label_key: string }[];
    /** Dev-authored capture-label override from the served facet — the host
     *  falls back to the platform default question when absent/untranslated. */
    capture_label_key?: string;
  };
  resolve: (confirmed: boolean) => void;
}

/** Module-level confirm channel — the host binds to this state. One
 *  gate at a time: a second `runEntityOp` while a confirm is open is
 *  refused (fail-closed, never a silent delete). */
export const entityOpState = $state<{
  confirm: EntityOpConfirmRequest | null;
  /** The VISUAL open flag — separate from the request's presence so the
   *  exit animation can play: settle paths flip this false but the request
   *  (and thus the dialog component) stays mounted until bits-ui reports
   *  the close animation complete via the host's onOpenChangeComplete →
   *  teardownEntityOpConfirm. Same-frame destruction was the regression. */
  confirmOpen: boolean;
  busy: boolean;
  /** The merged-dialog reason selection — the chosen row's `label_key`
   *  VERBATIM (D2: the stored value is the label_key, history is
   *  self-contained). Null until the user picks; reset per confirm. */
  reasonSelection: string | null;
}>({ confirm: null, confirmOpen: false, busy: false, reasonSelection: null });

/** The step-up driver is global too — `EntityOpConfirmHost` mounts the
 *  ONE `<MfaStepUpDialog>`; pages stop carrying per-page instances for
 *  entity ops. */
const stepUp = useMfaStepUp();
export const entityOpMfa = stepUp;

/** Host callback — confirm resolves the pending promise; cancel clears
 *  immediately. On confirm the request stays mounted so the dialog's
 *  busy state is visible until the op settles (ELT's isDeleting
 *  convention); `runEntityOp` clears it in `finally`. */
export function settleEntityOpConfirm(confirmed: boolean): void {
  const req = entityOpState.confirm;
  if (!req) return;
  if (confirmed) {
    req.resolve(true);
    return;
  }
  if (entityOpState.busy) return; // mid-request dismiss is not a cancel
  entityOpState.confirmOpen = false;
  req.resolve(false);
}

/** Teardown — called ONLY by the host's onOpenChangeComplete(false): the
 *  exit animation has fully played, destruction may now happen. Never call
 *  this at click/settle time — that same-frame destruction IS the
 *  regression this lifecycle fixes. */
export function teardownEntityOpConfirm(): void {
  entityOpState.confirm = null;
  entityOpState.reasonSelection = null;
}

export interface RunEntityOpArgs {
  /** `meta.actions` op name — `delete.single`, `restore.bulk`, custom … */
  op: string;
  entity: string;
  meta?: EntityMeta | null;
  /** single-scope target (delete.single / restore.single / custom row ops) */
  row?: Record<string, unknown>;
  /** bulk-scope targets — also drives the dialog's selected count */
  rows?: readonly Record<string, unknown>[];
  /** Record display name for the confirm question (defaults: `code` →
   *  `display_field` → uid — `label_key` is never used as a name). */
  recordName?: string;
  /** Explicit executor for ops without a declared endpoint — receives
   *  the MFA token; return `Response` or `boolean`. */
  execute?: (token: string | null) => Promise<Response | boolean>;
  /** Post-success side effect (list refresh, selection clear, goto). */
  onDone?: () => void | Promise<void>;
  /** MFA action label override — defaults to the established standard-op
   *  names (`delete`, `bulk_delete`, `restore`, `bulk_restore`, `purge`)
   *  and the raw op name for custom ops (`action_name` convention). */
  mfaAction?: string;
  /** Bulk scope choicebox — bound to the caller's scope state; the bulk
   *  dialog's Choicebox reads `value` and writes through `onChange`. */
  scopeChoice?: {
    readonly value: 'selected' | 'all';
    onChange: (v: 'selected' | 'all') => void;
  };
  /** Rows matching the current filters — the 'all' scope count shown by
   *  the bulk dialogs' Choicebox. */
  totalCount?: bigint;
  /** Owning service for builtin entities — they mount on EVERY service
   *  and the census map is last-wins ambiguous, so surfaces carrying
   *  route context (`decl.module`) must pass it through or the write
   *  lands on the wrong schema. Absent → census resolution. */
  service?: string;
}

const DELETE_FAMILY = /^(?:delete|purge)\./;
const RESTORE_FAMILY = /^restore\./;

/** MFA action binding for standard ops — matches the names existing
 *  call-sites already minted (`configurations` delete/bulk_delete,
 *  dict delete/bulk_delete); a route that later declares `mfa` must
 *  find the same binding. Custom ops pass their op (= action_name). */
const STANDARD_MFA_ACTION: Record<string, string> = {
  'delete.single': 'delete',
  'delete.bulk': 'bulk_delete',
  'restore.single': 'restore',
  'restore.bulk': 'bulk_restore',
  'purge.single': 'purge',
};

function chromeOf(action?: EntityAction): EntityOpChrome | undefined {
  if (!action) return undefined;
  const { label_key, icon, color, confirm_key, busy_key } = action;
  if (!label_key && !icon && !color && !confirm_key && !busy_key) return undefined;
  return { label_key, icon, color, confirm_key, busy_key };
}

function defaultRecordName(row: Record<string, unknown>, meta?: EntityMeta | null, uid = 'uuid'): string | undefined {
  // The record identity is the SERVED `display_name` template — the same
  // machinery titles/ref cells use (never a local code-first hack). Fallback
  // chain only when the template cannot resolve (partial row / no meta).
  if (meta?.display_name) {
    const resolved = interpolateTemplate(meta.display_name, row);
    if (!resolved.includes('${') && resolved.trim().length > 0) return resolved;
  }
  const candidate = (meta?.display_field ? row[meta.display_field] : undefined) ?? row[uid];
  return candidate === undefined || candidate === null ? undefined : toDisplayString(candidate);
}

/** Custom executors may return a boolean — normalize to a Response so
 *  the step-up wrapper and the result path see one shape. */
function toResponse(r: Response | boolean): Response {
  return r instanceof Response ? r : new Response(null, { status: r ? 200 : 500 });
}

// ── @ReasonOf merged-dialog capture (plan Part D6) ─────────────────────
//
// The served meta carries the reverse facet `reason_capture` on the
// watched field (e.g. `deleted_at`). Platform op semantics (ratified):
// delete-family writes the field non-null, restore-family nulls it. The
// invoker lazily GETs the companion graph + vocabulary rows (dict-sized),
// evaluates the pure core engine against the DESTINATION record, and:
//   `none`  → clean write, no capture;
//   `fixed` → the reason attaches silently (never asked);
//   `ask`   → the ONE confirm dialog embeds the required combobox.
// Bulk is one-reason-per-batch (ratified): per-row verdicts intersect —
// an empty intersection degrades to none, never a deadlock (the engine's
// own anti-deadlock doctrine).

interface ReasonVocabRow {
  uuid: string;
  label_key: string;
  deleted_at?: string | null;
}

interface ReasonCaptureEval {
  kind: 'none' | 'fixed' | 'ask';
  /** fixed: the label_key to attach silently. */
  fixed_label_key?: string;
  /** ask: the vocabulary rows the combobox offers. */
  options?: { uuid: string; label_key: string }[];
}

async function fetchCompanionRows<T>(entity: string, service: string | undefined): Promise<T[]> {
  const base = entityApiBase(entity, service);
  const res = await apiFetch(`${toDisplayString(base)}/list?page_size=250`);
  if (!res.ok) return [];
  const body = await res.text().then((txt) => (txt ? extJsonParse(txt) : null)).catch(() => null);
  const rows = (body as { rows?: T[]; items?: T[] } | null)?.rows ?? (body as { items?: T[] } | null)?.items;
  return Array.isArray(rows) ? rows : [];
}

/** Evaluate the reason-graph binding for the op's targets — pure core
 *  engine, destination-state semantics. Returns null when the entity is
 *  not reason-bound for this transition (the common case: zero cost). */
async function evaluateReasonCapture(
  args: RunEntityOpArgs,
  meta: EntityMeta,
  field: string,
  destinationNonNull: boolean,
): Promise<ReasonCaptureEval | null> {
  const entity = args.entity;
  const vocabEntity = `${entity}_${field}_reasons`;
  const graphEntity = `${entity}_${field}_reason_graph`;
  const [graphRows, vocabRows] = await Promise.all([
    fetchCompanionRows<ReasonGraphRow>(graphEntity, args.service),
    fetchCompanionRows<ReasonVocabRow>(vocabEntity, args.service),
  ]);
  const activeVocab = vocabRows.filter((r) => r.deleted_at === null || r.deleted_at === undefined);
  const activeUuids = activeVocab.map((r) => r.uuid);
  const labelKeyOf = new Map(activeVocab.map((r) => [r.uuid, r.label_key] as const));

  const targets = args.rows ?? (args.row ? [args.row] : []);
  if (targets.length === 0) return null;
  const verdicts = targets.map((row) => {
    const destination = { ...row, [field]: destinationNonNull ? new Date().toISOString() : null };
    return resolveReasonVerdict(matchReasonGraphRow(graphRows, destination as Record<string, unknown>), activeUuids);
  });

  // `fixed` is silent only when EVERY target resolves the same fixed
  // reason — mixed verdicts never write silently.
  const fixedUuids = new Set(verdicts.filter((v) => v.kind === 'fixed').map((v) => (v as { reason: string }).reason));
  if (verdicts.every((v) => v.kind === 'fixed') && fixedUuids.size === 1) {
    const uuid = [...fixedUuids][0]!;
    const label_key = labelKeyOf.get(uuid);
    return label_key ? { kind: 'fixed', fixed_label_key: label_key } : { kind: 'none' };
  }

  // `ask` — intersect the per-row constraint sets (fixed counts as a
  // one-option constraint, none does not constrain). Empty intersection
  // degrades to none: the operation never deadlocks.
  const constraintSets = verdicts
    .filter((v) => v.kind !== 'none')
    .map((v) => (v.kind === 'fixed' ? [(v as { reason: string }).reason] : (v as { options: string[] }).options));
  if (constraintSets.length === 0) return { kind: 'none' };
  const intersection = constraintSets.reduce((acc, set) => acc.filter((x) => set.includes(x)));
  const options = intersection
    .map((uuid) => ({ uuid, label_key: labelKeyOf.get(uuid) }))
    .filter((o): o is { uuid: string; label_key: string } => typeof o.label_key === 'string');
  return options.length > 0 ? { kind: 'ask', options } : { kind: 'none' };
}

async function askConfirm(req: Omit<EntityOpConfirmRequest, 'resolve'>): Promise<boolean> {
  if (entityOpState.confirm) {
    if (import.meta.env.DEV) logger.warn('[entityOp] confirm gate already open — refusing concurrent op');
    return false;
  }
  return new Promise((resolve) => {
    entityOpState.confirm = { ...req, resolve };
    // two-phase enter — the dialog MOUNTS closed and opens next frame, so
    // bits-ui plays the enter transition instead of a born-open jank.
    requestAnimationFrame(() => {
      if (entityOpState.confirm) entityOpState.confirmOpen = true;
    });
  });
}

function failKey(family: EntityOpFamily): string {
  return family === 'restore' ? 'app.common.restore_failed' : 'app.common.delete_failed';
}

/**
 * Run an entity op through the gate. `true` iff the request executed
 * and succeeded — cancel/fail/no-endpoint all resolve `false` (their
 * notifications already happened inside).
 */
export async function runEntityOp(args: RunEntityOpArgs): Promise<boolean> {
  const { op, entity, meta } = args;
  const uid = meta?.uid ?? 'uuid';
  const action = meta?.actions?.find((a) => a.op === op);
  const ep = findActionEndpoint(meta?.actions, op);
  const method = (ep?.method ?? '').toUpperCase();

  const family: EntityOpFamily = DELETE_FAMILY.test(op) || method === 'DELETE'
    ? 'delete'
    : RESTORE_FAMILY.test(op)
      ? 'restore'
      : 'generic';
  const scope: EntityOpScope = args.rows ? 'bulk' : 'single';
  const gated = family !== 'generic' || action?.confirm_key != null;

  // ── @ReasonOf capture evaluation (D6) — platform op semantics: the
  // delete family writes `deleted_at` non-null, restore nulls it. Purge
  // erases the row outright — it is NOT a watched-field transition, the
  // capture never applies. Custom ops are out of v1 scope (ratified). ──
  let reasonsParam: Record<string, string> | undefined;
  let reasonCapture: EntityOpConfirmRequest['reasonCapture'];
  const WATCHED = 'deleted_at';
  const isWatchedDelete = family === 'delete' && !/^purge\./.test(op);
  const isWatchedRestore = family === 'restore';
  const captureCol = meta?.columns?.find(
    (c) => c.key === WATCHED && (c as { reason_capture?: { record_reason_field: string } }).reason_capture,
  );
  if (meta && captureCol && (isWatchedDelete || isWatchedRestore)) {
    const evalResult = await evaluateReasonCapture(args, meta, WATCHED, isWatchedDelete);
    if (evalResult?.kind === 'fixed' && evalResult.fixed_label_key) {
      reasonsParam = { [WATCHED]: evalResult.fixed_label_key };
    } else if (evalResult?.kind === 'ask' && evalResult.options) {
      reasonCapture = {
        field: WATCHED,
        options: evalResult.options,
        capture_label_key: (
          captureCol as { reason_capture?: { capture_label_key?: string } }
        ).reason_capture?.capture_label_key,
      };
    }
  }

  if (gated) {
    entityOpState.reasonSelection = null;
    const confirmed = await askConfirm({
      family,
      scope,
      entity,
      entities_ns: meta?.entities_ns,
      recordName: args.recordName ?? (args.row ? defaultRecordName(args.row, meta, uid) : undefined),
      count: args.rows?.length,
      chrome: chromeOf(action),
      scopeChoice: args.scopeChoice,
      totalCount: args.totalCount,
      reasonCapture,
      irreversible: args.meta?.actions?.find((a) => a.op === op)?.irreversible === true || /^purge./.test(op),
    });
    if (!confirmed) return false;
    // The merged dialog's selection IS the reason — the verbatim label_key
    // travels as the write-envelope value (D2: self-contained history).
    if (reasonCapture) {
      const chosen = entityOpState.reasonSelection;
      if (!chosen) return false; // unreachable — the CTA gates it; fail-closed anyway
      reasonsParam = { [reasonCapture.field]: chosen };
    }
  }

  const request = args.execute ?? defaultRequest(args, ep, uid, reasonsParam);
  if (!request) {
    pushNotification({
      type: '/errors/not-implemented',
      title: get(t)('app.common.errors.not_implemented.title'),
      status: 501,
      detail: get(t)('app.common.errors.not_implemented.detail', { action: op }),
      instance: `entityOp:${op}`,
      internal_code: 'ENTITY_OP_NO_ENDPOINT',
      severity: 'LOW',
    });
    entityOpState.confirmOpen = false;
    return false;
  }

  entityOpState.busy = true;
  try {
    const res = await stepUp.executeWithToken(
      async (token) => toResponse(await request(token)),
      { action: args.mfaAction ?? STANDARD_MFA_ACTION[op] ?? op, target_resource: entity },
    );
    const ok = res.ok;
    if (ok) {
      // Display-once result channel (recovery-codes pattern): when the op
      // declares `result_sheet`, its success response IS a one-time reveal
      // — parse it here (success bodies are otherwise never read) and open
      // the declared remote sheet with the payload verbatim as props. The
      // reveal rides the ACTION declaration, so every surface consumes the
      // same contract with zero per-page wiring.
      const resultSheet = args.meta?.actions?.find((a) => a.op === op)?.result_sheet;
      if (resultSheet) {
        const reveal = await res.text().then((txt) => (txt ? extJsonParse(txt) : null)).catch(() => null);
        if (reveal && typeof reveal === 'object' && !Array.isArray(reveal)) {
          // Dynamic import — the same sheet-manager cycle-avoidance the
          // entity-table family already uses for sheet opens.
          void import('$lib/shell/sheets/sheet-manager.svelte').then(({ openSheet }) =>
            openSheet(resultSheet, reveal as Record<string, unknown>),
          );
        }
      }
      if (family === 'delete') {
        pushNotification({ impact: 'NONE', messageKey: 'app.common.delete_success' });
      }
      await args.onDone?.();
      return true;
    }
    // extJsonParse (never res.json) — the RFC7807 body may carry bigint
    // fields (version, id) in `extra`; native JSON would silently lose them.
    const body = await res.text().then((txt) => (txt ? extJsonParse(txt) : null)).catch(() => null);
    pushNotification(
      body && typeof body === 'object' && 'type' in body
        ? (body as never)
        : { impact: 'HIGH', messageKey: failKey(family) },
    );
    return false;
  } finally {
    entityOpState.busy = false;
    entityOpState.confirmOpen = false;
  }
}

/**
 * Endpoint dispatch for the standard gated ops — `restore.bulk` is the
 * one op with no router endpoint (per-row loop over `restore.single`,
 * the dict/ELT-shared convention). Anything else needs an explicit
 * `execute` until its surface converges.
 */
function defaultRequest(
  args: RunEntityOpArgs,
  ep: EntityActionEndpoint | null,
  uid: string,
  reasons?: Record<string, string>,
): ((token: string | null) => Promise<Response>) | null {
  const { op, entity, row, rows } = args;
  const base = entityApiBase(entity, args.service);
  // `version` is a native bigint on every ext-json row — the codec
  // forces ALL integers to bigint (ext-json.ts). Presence is the only
  // check needed: the template prints the integral token regardless of
  // its numeric representation (bigint canonical; number/string can
  // only come from client-built rows, never from the wire).
  const versionQs = (r?: Record<string, unknown>) => {
    const v = r?.version;
    return v === undefined || v === null || v === '' ? '' : `?version=${toDisplayString(v)}`;
  };
  // `@ReasonOf` write envelope — bracket-notation query params keyed by
  // the SOURCE FIELD, value the reason row's label_key verbatim (the
  // wire contract of the sdk entity-router's parseReasons).
  const reasonsQs = (existing: string): string => {
    if (!reasons) return existing;
    const qs = Object.entries(reasons)
      .map(([field, labelKey]) => `reasons[${encodeURIComponent(field)}]=${encodeURIComponent(labelKey)}`)
      .join('&');
    if (!qs) return existing;
    return existing ? `${existing}&${qs}` : `?${qs}`;
  };
  const auth = (token: string | null): Record<string, string> =>
    token ? { 'x-mfa-action-authorization': token } : {};

  switch (op) {
    case 'delete.single':
    case 'purge.single': {
      if (!row) return null;
      const url = ep
        ? serviceApiPrefix(entity, args.service) + fillActionPath(ep.path, row, uid)
        : `${toDisplayString(base)}/${encodeURIComponent(toDisplayString(row[uid]))}${toDisplayString(op === 'purge.single' ? '/purge' : '')}`;
      return (token) =>
        apiFetch(`${url}${reasonsQs(versionQs(row))}`, {
          method: ep?.method || 'DELETE',
          headers: auth(token),
        });
    }
    case 'restore.single': {
      if (!row) return null;
      const url = ep
        ? serviceApiPrefix(entity, args.service) + fillActionPath(ep.path, row, uid)
        : `${toDisplayString(base)}/${encodeURIComponent(toDisplayString(row[uid]))}/restore`;
      return (token) =>
        apiFetch(`${url}${reasonsQs(versionQs(row))}`, {
          method: ep?.method || 'POST',
          headers: auth(token),
        });
    }
    case 'delete.bulk': {
      const items = (rows ?? []).map((r) => ({ uuid: toDisplayString(r[uid]), version: r.version }));
      if (items.length === 0) return null;
      const url = ep ? serviceApiPrefix(entity, args.service) + ep.path : `${base}/bulk-delete`;
      return (token) =>
        apiFetch(`${url}${reasonsQs('')}`, {
          method: ep?.method || 'POST',
          headers: { 'Content-Type': 'application/json', ...auth(token) },
          body: extJsonStringify({ items }),
        });
    }
    case 'restore.bulk': {
      const targets = (rows ?? []).filter((r) => r['deleted_at'] !== null && r['deleted_at'] !== undefined);
      if (targets.length === 0) return null;
      return async (token) => {
        for (const r of targets) {
          const res = await apiFetch(
            `${toDisplayString(base)}/${encodeURIComponent(toDisplayString(r[uid]))}/restore${toDisplayString(reasonsQs(versionQs(r)))}`,
            { method: 'POST', headers: auth(token) },
          );
          if (!res.ok) return res;
        }
        return new Response(null, { status: 200 });
      };
    }
    default:
      return null;
  }
}
