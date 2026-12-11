/**
 * Entity write-payload standard (`{entity}` envelope). Every non-bulk CUD
 * endpoint under `/api/v1/entities/*` accepts this envelope: the entity
 * fields live under `entity`, and `translations` is an optional sibling of
 * `{key, language, value}` rows persisted atomically with the entity write
 * (requires `TRANSLATIONS_MANAGE`). Flat entity bodies are rejected.
 * Bulk endpoints (stream/temp-table) and RPC endpoints do NOT use it.
 */
import type { ModuleCallablesDecl, ModuleEventsDecl, ModuleSheetDecl, PageRouteDeclaration } from '@primebrick/ui';
import type { ModuleNavNode } from '@primebrick/core';

/**
 * AI domain types — canonical home is `@primebrick/ui/ai/types.ts` (the
 * vendored plane both realms consume). Re-exported here so the ~40
 * `$lib/api-types` import sites keep working; do NOT add new AI types in
 * this file.
 */
export type { AiCerebellum, AiModel, ExecutionConfig, TestCaseScore } from '@primebrick/ui';
export { modelVariantKey } from '@primebrick/ui/ai';

export type EntityWritePayload<E> = {
  entity: E;
  translations?: PendingTranslationRow[];
};

/**
 * One pending translation row flushed through the dedicated translation
 * gateway route. `uuid`+`version` present → update of an existing row
 * (optimistic-concurrency CAS); absent → create.
 */
export type PendingTranslationRow = {
  key: string;
  language: string;
  value: string;
  uuid?: string;
  version?: bigint;
};

export type ModuleInfo = {
  id: string;
  name: string;
  enabled: boolean;
  icon?: string;
  /** Root level the module is part of — `/{part_of}/{id}` route prefix. */
  part_of: string;
  route_prefixes?: string[];
  is_reserved?: boolean;
  /** Declared default module of its root level — at most one per part_of. */
  is_default?: boolean;
  /**
   * i18n key for the module's localized display name — resolved against
   * the module's own translation namespace (same contract as
   * `nav[].label_key`). Single display-name source for every UI surface;
   * falls back to `name` when absent or unresolved.
   */
  label_key?: string;
  /**
   * The module's declared nav, ALREADY access-filtered server-side —
   * present only when the module owns pages (absent for headless services).
   * `/api/v1/modules` is the single discovery document; there is no
   * per-module meta endpoint anymore. Recursive forest of the core
   * `ModuleNavNode` union — groups are hrefless structure, leaves navigate.
   */
  nav?: ModuleNavNode[];
  /** Route census declared by the module — access-filtered like `nav`. */
  routes?: ModuleRouteDecl[];
  /**
   * The translations module serving this module's runtime dict
   * (`/api/v1/system/translations/<module>/<lang>`). Absent = self —
   * the module id IS its translations module. Sibling modules are
   * virtual: their keys live in the declaring service's schema.
   */
  translations_module?: string;
  /**
   * Remote sheet panels declared by the module — access-filtered like
   * `routes`. The sheet engine is host-side; each decl ships a
   * `mountSheet` chunk mounted at runtime.
   */
  sheets?: ModuleSheetDecl[];
  /**
   * Entity names the module's service owns (the same declarations that
   * produce its `/entities/*` routes). The entity→service resolution
   * (`/svc/<code>` prefix, ref-sheet drill-through) derives from this —
   * never a hand-maintained map.
   */
  entities?: string[];
  /**
   * The module's emitted-event vocabulary (`events.emits` — NATS subjects
   * the module publishes, wildcards allowed). Served verbatim like
   * `route_prefixes` — module metadata, never access-filtered. Domain
   * subject pickers (job rules, triggers) resolve options from the union
   * across modules; free entry stays allowed for dynamic subjects.
   */
  events?: ModuleEventsDecl;
  /**
   * The module's callable destinations (`callables.callables` — governed
   * LISTEN subjects auto-collected from routes carrying `payload_schema`).
   * Served verbatim like `events`; a rule's target picker resolves options
   * AND request contracts from the union across modules. Catalog-only —
   * free entry is not allowed for targets.
   */
  callables?: ModuleCallablesDecl;
  /**
   * `false` = the module declares FE surface but ZERO leaves are
   * accessible to this user — present ONLY so the launcher's reveal
   * switch can render it disabled. Absent/true = navigable.
   */
  accessible?: boolean;
  /**
   * Nav items the access filter dropped — a recursive parallel forest
   * (parent plan B4): each denied leaf reconstructed at its real nested
   * position through minimum ancestor group shells. The launcher reveal
   * switch merges them in place disabled; never a navigation source
   * (`nav` remains the only actionable document).
   */
  nav_hidden?: ModuleNavNode[];
};

export type ModuleNav = {
  module: string;
  nav: ModuleNavNode[];
  /** Full route census declared by the module (nav + non-nav pages). */
  routes?: ModuleRouteDecl[];
};

/**
 * Route census entry declared inside `ModuleNav.routes` — the canonical
 * `PageRouteDeclaration` contract (carries `component_*` remote-delivery
 * fields and the `access` axis gate).
 */
export type ModuleRouteDecl = PageRouteDeclaration;

export type HealthModule = { id: string; version: string };

/** A single health check result entry in the unified `checks` map. */
export type HealthCheckEntry = {
  ok: boolean;
  version?: string;
  type?: string;
  /** Active model id — only populated by the LLM check (e.g. "Qwen3-4B-Instruct-2507-Q4_K_M"). */
  model?: string;
  error?: string;
};

/**
 * Unified health response — same shape from both BE and US microservices.
 * The `checks` map is extensible: each service registers only the checks it has
 * (BE: db, redis, nats, idp; US: db, redis, nats).
 */
export type HealthPayload = {
  ok: boolean;
  service: string;
  version: string;
  url?: string;
  checks: Record<string, HealthCheckEntry>;
};

export type IconType = 'url' | 'base64' | 'icon';

export type LicensingState =
  | 'compliant'
  | 'compliant-with-obligations'
  | 'violations'
  | 'undeclared'
  | 'invalid-declaration';

/** Boot-time licensing self-declaration carried verbatim on service-registry rows. */
export type LicensingSummary = {
  self_license?: string;
  state: LicensingState;
  deps_total: number;
  deps_violations: number;
  deps_asserted: number;
  obligations_count: number;
};

export type ServiceInfo = {
  code: string;
  base_url: string;
  endpoints: Record<string, unknown>;
  name?: string;
  description?: string;
  author?: string;
  github_repo_url?: string;
  service_version?: string;
  is_behind_scaler: boolean;
  status: string;
  last_health_check_at?: string;
  is_enabled: boolean;
  icon?: string;
  icon_type: IconType;
  is_reserved?: boolean;
  /** i18n key for the module's localized display name (module's own namespace). */
  label_key?: string;
  uuid?: string;
  /** Registry root the service belongs to (`system` for platform services). */
  part_of?: string;
  /** Declared NATS capabilities the service exposes. */
  capabilities?: string[];
  /** Owned PG schemas claimed at `service.register`. */
  schemas?: string[];
  /** Licensing self-declaration summary; null when the artifact carries no readable manifest. */
  licensing?: LicensingSummary | null;
  pkg_name?: string;
  is_default?: boolean;
  version?: bigint;
  created_at?: string;
};

export type ModuleConfigEntry = {
  uuid: string;
  key: string;
  value: string | null;
  label_key?: string;
  description_key?: string;
  version: bigint;
};

/**
 * Row returned by `GET /api/v1/system/translations/find` — a translation
 * row plus its `module` schema discriminator (BE `TranslationMatchRow`).
 */
export type TranslationMatchRow = {
  uuid: string;
  key: string;
  language: string;
  value: string;
  module: string;
};

// `ConfigEntry`/`ConfigEntryType` — canonical wire types live in
// `@primebrick/core` (`config-entry.ts`); re-exported here via `@primebrick/ui`
// so existing `$lib/api-types` import sites keep working. The `import type`
// brings them into local scope for the capability types below.
import type { ConfigEntryType } from '@primebrick/ui';
export type { ConfigEntry, ConfigEntryType } from '@primebrick/ui';

/**
 * Money type_config JSON shape — stored as a JSON string in `type_config`.
 * Example: `{"currency":"EUR"}`
 */
export type ConfigTypeMoneyConfig = {
  currency?: string;
};

/**
 * Per-type capability matrix — served by the BE via
 * `GET /api/v1/entities/config_entry/meta` (`type_capabilities` field).
 *
 * Canonical definition lives in `@primebrick/sdk` (`TYPE_CAPABILITIES`);
 * this is the FE-side mirror of the wire shape only.
 */
export type BoundsKind = 'length' | 'value';

export type WidgetCapability = 'currency' | 'country' | 'badge_values' | 'select_source' | 'url_protocols';

export type ValidationCapabilities = {
  required: boolean;
  unsigned: boolean;
  min?: BoundsKind;
  max?: BoundsKind;
  regex: boolean;
};

export type TypeCapabilities = {
  validation: ValidationCapabilities;
  widget: Partial<Record<WidgetCapability, true>>;
};

export type TypeCapabilitiesMap = Partial<Record<ConfigEntryType, TypeCapabilities>>;

/** Reject non-JSON / HTML error pages / partial objects so we do not show a false "DB down" from bad data. */
export function isValidHealthPayload(x: unknown): x is HealthPayload {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  if (typeof o.ok !== 'boolean') return false;
  if (typeof o.service !== 'string') return false;
  if (typeof o.version !== 'string') return false;
  if (!o.checks || typeof o.checks !== 'object') return false;
  // Validate each check entry has a boolean ok
  const checks = o.checks as Record<string, unknown>;
  for (const key of Object.keys(checks)) {
    const entry = checks[key];
    if (!entry || typeof entry !== 'object') return false;
    if (typeof (entry as { ok?: unknown }).ok !== 'boolean') return false;
  }
  return true;
}

/** Proxy/gateway/timeouts: backend likely down or unreachable.
 *  503 is intentionally EXCLUDED — it means the BE answered but a downstream
 *  dependency (DB/IDP) is down, which the health probe classifies as
 *  db_offline / idp_offline, not backend_offline. */
export function isUnreachableHttpStatus(status: number): boolean {
  if (status === 502 || status === 504) return true;
  if (status >= 520 && status <= 524) return true;
  return false;
}

/** Thrown when the API cannot be reached (network failure or typical proxy errors).
 *  When `alreadyNotified` is true, apiFetch already pushed an RFC 7807 notification
 *  with the real error details — callers should NOT push a generic notification. */
export class ApiUnreachableError extends Error {
  override readonly name = 'ApiUnreachableError';
  readonly status: number | null;
  readonly alreadyNotified: boolean;

  constructor(status: number | null = null, alreadyNotified = false) {
    super('ApiUnreachableError');
    this.status = status;
    this.alreadyNotified = alreadyNotified;
  }
}

/** BE responded; downstream Postgres (or equivalent) is unavailable — not the same as gateway/offline. */
export class ApiDatabaseUnavailableError extends Error {
  override readonly name = 'ApiDatabaseUnavailableError';
  readonly status: number;

  constructor(status: number) {
    super('ApiDatabaseUnavailableError');
    this.status = status;
  }
}

/** BE responded; downstream Redis is unavailable — not the same as DB or gateway/offline.
 *  The health chip will show redis_offline. Callers can distinguish this from
 *  ApiDatabaseUnavailableError for feature-specific UI (e.g. WebAuthn unavailable). */
export class ApiRedisUnavailableError extends Error {
  override readonly name = 'ApiRedisUnavailableError';
  readonly status: number;

  constructor(status: number) {
    super('ApiRedisUnavailableError');
    this.status = status;
  }
}

// ── db_patch system module (migration admin surface) ──────────────────────
// Wire contract shared by BE (/api/v1/system/db-migration/*) and every US
// (/svc/<code>/api/v1/system/db-migration/*) — served by the SDK system module.

/** A row of `<schema>.primebrick_database_patches` — the per-service migration registry. */
export type DbPatchStatus =
  | 'pending'
  | 'applied'
  | 'failed'
  | 'pending_review'
  | 'approved'
  | 'resolved_manual';

export type DbPatchRow = {
  patch_name: string;
  content_sha256: string;
  status: DbPatchStatus;
  signed_key_id: string | null;
  attempts: number;
  duration_ms: number | null;
  error: string | null;
  applied_by: string | null;
  resolved_by: string | null;
  resolved_note: string | null;
  atomic: boolean;
  applied_at: string;
  updated_at: string;
};

/** GET .../db-migration/status — registry rows + boot result for one service. */
export type DbMigrationStatus = {
  service_schema: string;
  degraded: boolean;
  last_error: string | null;
  boot_result: unknown;
  patches: DbPatchRow[];
};

/** POST .../db-migration/drift-check — on-demand entity-vs-catalog diff. */
export type DbMigrationDriftResult = {
  checked: boolean;
  clean?: boolean;
  diff?: unknown;
  detail?: string;
};
