/**
 * Ephemeral E2E test actor — created in globalSetup, destroyed in teardown.
 *
 * Why: static seeded test users are latent backdoors (a permanent privileged
 * account with a known password). Instead, every E2E run mints a throwaway
 * admin actor with a random password:
 *   1. drop any leftover actor with the same name (previous crashed run)
 *   2. create the identity in kratos (composite login_id `{org}:{username}`,
 *      password credential) — the same canonical shape as
 *      `lancelot/scripts/provision-user.ts`
 *   3. insert the matching `public.user_profiles` row (idp_code = kratos
 *      identity uuid, roles as composite objects — the era-ory wire shape)
 *   4. publish credentials via process.env so `helpers/admin-login.ts` can
 *      authenticate
 *   5. globalTeardown deletes the user (kratos + DB + MFA rows)
 *
 * Era-ory note: roles are DATA on the profile row (composite objects
 * `[{name, display_name, owner}]`) — there is no external role entity and
 * no role-linking ceremony anymore; the casdoor-era machinery (add-user /
 * get-role / update-role) died with the engine it drove.
 *
 * Never the dev bootstrap `admin` user — it is a human first-login identity,
 * not test data.
 */
import { randomBytes } from "crypto";
import { e2eUuidV7 } from "./uuid";
import { Socket } from "net";
import { getPool } from "./db";

import { extJsonStringify, extJsonParse } from '@primebrick/core/ext-json';
import { createLogger } from '../../lib/observability/logger';

const logger = createLogger('test-users');
const ACTOR_NAME = process.env.E2E_ACTOR_NAME ?? "e2e_test_admin";
const ACTOR_DISPLAY = "E2E Test Admin";
const ACTOR_EMAIL = `${ACTOR_NAME}@e2e.local`;
const ADMIN_ROLE = "administrators";

// Dedicated actor for the MFA suite: enrolling a TOTP factor on the shared
// e2e_test_admin gates EVERY concurrent login with a TOTP challenge until
// the spec's afterAll removes it — under parallel workers that window cost
// ~40 collateral failures. This actor is an admin twin whose MFA state the
// suite may mutate freely; nothing else may log in as it.
const MFA_ACTOR_NAME = process.env.E2E_MFA_ACTOR_NAME ?? "e2e_mfa_user";
const MFA_ENFORCER_ACTOR_NAME = process.env.E2E_MFA_ENFORCER_ACTOR_NAME ?? "e2e_mfa_enforcer_user";
const MFA_ACTOR_DISPLAY = "E2E Test MFA User";
const MFA_ACTOR_EMAIL = `${MFA_ACTOR_NAME}@e2e.local`;
const MFA_ENFORCER_ACTOR_EMAIL = `${MFA_ENFORCER_ACTOR_NAME}@e2e.local`;

// Second admin twin for the collaboration suite: merge/conflict assertions
// need a saver whose user_uuid differs from the observer — a save by the
// same identity is filtered as a self-change (changed_by === me.uuid).
// job_trigger writes require AUTHENTICATED_ADMIN, so the e2e_user actor cannot
// be the saver; this twin is admin and never touches MFA state.
const COLLAB_ACTOR_NAME = process.env.E2E_COLLAB_ACTOR_NAME ?? "e2e_collab_admin";
const COLLAB_ACTOR_DISPLAY = "E2E Collab Admin";
const COLLAB_ACTOR_EMAIL = `${COLLAB_ACTOR_NAME}@e2e.local`;

// Non-admin actor for access-axis E2E — a dedicated role carries only the
// `access.*` + entity grants the suite needs; `idp_is_admin=false` both in
// user_profiles so nothing is implicitly inherited.
const USER_ACTOR_NAME = process.env.E2E_USER_ACTOR_NAME ?? "e2e_test_user";
const USER_ACTOR_DISPLAY = "E2E Test User";
const USER_ACTOR_EMAIL = `${USER_ACTOR_NAME}@e2e.local`;
const USER_ROLE = "e2e_user";
const USER_ROLE_PERMISSIONS = [
  // Access axis: every leaf of the job module — wildcard grant (bare
  // namespaces like `access.system.chancellor` are ILLEGAL under the access
  // grammar: only exact leaf keys or `.*` wildcards may be granted).
  "access.system.chancellor.*",
  // Entity RBAC: customer reads so CRM entity APIs work for this actor —
  // WITHOUT `access.crm.*` the crm module stays navigation-inaccessible:
  // the two axes are deliberately separate.
  "customer.read.all",
  "customer.read.single",
];

// Dedicated actor for the fieldsecurity (FLE) rendering suite — the suite
// asserts BOTH wire states of a secured column (masked without the grant,
// plaintext with it), so it must own a dedicated role whose permissions it
// can mutate mid-run without polluting any shared one. The base set carries
// NO `fieldsecurity.*` grant on purpose: the masked state is the default.
// `customer.create.single` lets the suite seed its own customer through the
// real write path — a raw SQL insert of plaintext into an encrypted column
// would be fake custody (forbidden), the API write encrypts properly.
const FLE_ACTOR_NAME = process.env.E2E_FLE_ACTOR_NAME ?? "e2e_fle_user";
const FLE_ACTOR_DISPLAY = "E2E FLE User";
const FLE_ACTOR_EMAIL = `${FLE_ACTOR_NAME}@e2e.local`;
const FLE_ROLE = "e2e_fle";
const FLE_ROLE_PERMISSIONS = [
  "access.crm.*",
  "customer.read.all",
  "customer.read.single",
  "customer.create.single",
];

// ─── Ory engine ───────────────────────────────────────────────────────────
// The harness acts as the identity operator through the kratos admin API —
// the exact mechanism of `lancelot/scripts/provision-user.ts`. Host-side
// default: the loopback-published admin port 4434 (in-network `kratos:4434`).
const E2E_ORG = process.env.E2E_ORG ?? "acme";
const KRATOS_ADMIN = process.env.E2E_KRATOS_ADMIN_URL ?? "http://localhost:4434";

function compositeLoginId(name: string): string {
  return `${E2E_ORG}:${name}`;
}

function compositeRolesObject(names: string[]) {
  return names.map((name) => ({ name, display_name: name, owner: E2E_ORG }));
}

async function kratosAdmin(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${KRATOS_ADMIN}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
}

async function findKratosIdentity(loginId: string): Promise<{ id: string } | null> {
  const res = await kratosAdmin(`/identities?page_size=250&credentials_identifier=${encodeURIComponent(loginId)}`);
  if (!res.ok) throw new Error(`[E2E] kratos identity search failed (${res.status})`);
  const list = extJsonParse<Array<{ id: string; traits?: { login_id?: string } }>>(await res.text());
  return list.find((i) => i.traits?.login_id === loginId) ?? null;
}

/** Delete the kratos identity for a composite login_id — best-effort:
 *  absent identity is fine; credentials cascade with the identity. */
async function deleteKratosIdentity(loginId: string): Promise<void> {
  try {
    const found = await findKratosIdentity(loginId);
    if (!found) return;
    await kratosAdmin(`/identities/${found.id}`, { method: "DELETE" });
  } catch (e) {
    logger.warn("[E2E] kratos identity cleanup failed (best-effort):", e);
  }
}

/** Create a kratos identity with a password credential — canonical shape of
 *  provision-user.ts: schema `default`, composite login_id trait, name trait. */
async function createKratosIdentity(
  loginId: string,
  email: string,
  displayName: string,
  password: string,
): Promise<string> {
  const create = await kratosAdmin("/identities", {
    method: "POST",
    body: extJsonStringify({
      schema_id: "default",
      traits: {
        login_id: loginId,
        email,
        org_code: E2E_ORG,
        name: { first: displayName, last: "" },
      },
      credentials: { password: { config: { password } } },
    }),
  });
  if (create.status !== 201) {
    throw new Error(`[E2E] kratos identity creation failed (${create.status}): ${(await create.text()).slice(0, 300)}`);
  }
  return extJsonParse<{ id: string }>(await create.text()).id;
}

/**
 * Bust the BE's role_mappings Redis cache (`be:role_mappings:all`, 5-min
 * TTL) after a raw SQL write — without it a warm cache would keep serving
 * the stale mapping for up to 5 minutes. Dependency-free: raw RESP commands
 * over a raw socket, best-effort.
 *
 * Coordinate contract (measured 2027-01-01, P14 anatomy): `redis_url` in
 * config_entries is the IN-NETWORK mesh coordinate (`primebrick-redis` — a
 * docker DNS name that never resolves from the host), and this harness is
 * ALWAYS host-side (the headed-browser mandate — docs/ai/e2e-browser-session).
 * Reading the mesh coordinate made every invalidation a silent ENOTFOUND
 * no-op: with the mesh alive the cache is warm 24/7 (refilled continuously
 * by real traffic), so a freshly inserted e2e role never expanded and every
 * login composed EMPTY permissions. The host-loopback default mirrors the
 * DATABASE_URL / E2E_KRATOS_ADMIN pattern — redis is compose-published on
 * 127.0.0.1:6379; in-container geometries set E2E_REDIS_URL explicitly
 * (the in-network name resolves there).
 *
 * Parity with the BE's own invalidation (role.service.ts invalidateRole-
 * MappingsCache): DEL the mappings key AND bump the global auth epoch —
 * role/permission mutations must invalidate cached AuthUser snapshots too.
 */
async function invalidateRoleMappingsCache(): Promise<void> {
  const redisUrl = process.env.E2E_REDIS_URL ?? "redis://127.0.0.1:6379";
  const key = "be:role_mappings:all";
  const epoch = String(Date.now());
  const cmd =
    `*2\r\n$3\r\nDEL\r\n$${key.length}\r\n${key}\r\n` +
    `*3\r\n$3\r\nSET\r\n$10\r\nauth:epoch\r\n$${epoch.length}\r\n${epoch}\r\n`;
  const { hostname, port } = new URL(redisUrl);
  await new Promise<void>((resolve) => {
    const sock = new Socket();
    const done = () => { sock.destroy(); resolve(); };
    sock.setTimeout(2000);
    sock.once("error", done).once("timeout", done);
    sock.connect(Number(port) || 6379, hostname, () => {
      sock.write(cmd);
      sock.once("data", done);
    });
  });
}

/**
 * Create the ephemeral admin test actor. Returns its credentials and also
 * publishes them as E2E_ADMIN_USERNAME / E2E_ADMIN_PASSWORD env vars (visible
 * to all Playwright workers — env set in globalSetup propagates to tests).
 */
/**
 * Mint an admin-capable ephemeral actor (`administrators` composite role +
 * user_profiles idp_is_admin). Parameterized on identity/env so the same flow
 * serves the shared admin actor and the MFA-suite twin.
 */
async function createE2eAdminLikeActor(
  name: string,
  display: string,
  email: string,
  envPrefix: string,
): Promise<{ username: string; password: string }> {
  const pool = getPool();
  const password = `E2E-${randomBytes(12).toString("hex")}!`;

  // 1. Drop leftovers from a previous crashed run (kratos + profile + MFA).
  await deleteKratosIdentity(compositeLoginId(name));
  await pool.query(
    `DELETE FROM public.user_mfa_factors WHERE user_profile_uuid IN
       (SELECT uuid FROM public.user_profiles WHERE idp_username = $1)`,
    [name],
  );
  await pool.query(`DELETE FROM public.user_profiles WHERE idp_username = $1`, [name]);

  // 2. Create the identity in kratos — password credential, composite
  // login_id. Roles need no ceremony: they are data on the mirror row below.
  const identityId = await createKratosIdentity(compositeLoginId(name), email, display, password);

  // 3. Mirror into public.user_profiles (idp_is_admin → admin bypass).
  // Era-ory shape: idp_code is the kratos identity uuid, roles are composite
  // objects — exactly what provision-user.ts writes for real humans.
  const uuid = e2eUuidV7();
  const now = new Date();
  await pool.query(
    `INSERT INTO public.user_profiles
     (uuid, idp_code, email, display_name, idp_org, idp_username, avatar_color, avatar_initials,
      idp_is_admin, idp_is_verified, idp_email_verified, roles, onboarding_completed,
      created_at, created_by, updated_at, updated_by, version,
      auth_method_enforcer_dismissed)
     VALUES ($1,$2,$3,$4,$5,$6,'#4f46e5','TA',true,true,true,$7::jsonb,true,$8,'e2e-setup',$8,'e2e-setup',1,true)`,
    [uuid, identityId, email, display, E2E_ORG, name,
     extJsonStringify(compositeRolesObject([ADMIN_ROLE])), now],
  );

  process.env[`${envPrefix}_USERNAME`] = name;
  process.env[`${envPrefix}_PASSWORD`] = password;
  return { username: name, password };
}

export function createE2eAdminActor(): Promise<{ username: string; password: string }> {
  return createE2eAdminLikeActor(ACTOR_NAME, ACTOR_DISPLAY, ACTOR_EMAIL, "E2E_ADMIN");
}

/**
 * Mint a per-worker admin actor (`e2e_admin_w{n}`) — the shared-worker-session
 * refactor: each Playwright worker logs in as its OWN actor, so the per-user
 * rate-limit bucket (5/300s) is structurally unreachable (1-2 logins per actor
 * per run), while the actors themselves stay ephemeral (teardown-deleted).
 */
export function createE2eWorkerAdminActor(index: number): Promise<{ username: string; password: string }> {
  return createE2eAdminLikeActor(
    `e2e_admin_w${index}`,
    `E2E Admin W${index}`,
    `e2e_admin_w${index}@e2e.local`,
    `E2E_ADMIN_W${index}`,
  );
}

export function createE2eMfaActor(): Promise<{ username: string; password: string }> {
  return createE2eAdminLikeActor(MFA_ACTOR_NAME, MFA_ACTOR_DISPLAY, MFA_ACTOR_EMAIL, "E2E_MFA");
}

/**
 * Dedicated enforcer-suite MFA twin — the enforcer-refresh spec and
 * auth-mfa.spec.ts run in parallel workers; sharing one actor means one
 * suite's factor deletion races the other's enrollment mid-flight
 * (measured: 30s test-timeout deadlock in the merged-validation run).
 * The covenant stands per-suite: only auth-mfa-enforcer-refresh.spec.ts
 * may authenticate as this actor.
 */
export function createE2eMfaEnforcerActor(): Promise<{ username: string; password: string }> {
  return createE2eAdminLikeActor(MFA_ENFORCER_ACTOR_NAME, "E2E MFA Enforcer", MFA_ENFORCER_ACTOR_EMAIL, "E2E_MFA_ENFORCER");
}

export function createE2eCollabActor(): Promise<{ username: string; password: string }> {
  return createE2eAdminLikeActor(
    COLLAB_ACTOR_NAME,
    COLLAB_ACTOR_DISPLAY,
    COLLAB_ACTOR_EMAIL,
    "E2E_COLLAB",
  );
}

/**
 * Log an ephemeral actor in through the REAL public login endpoint and return
 * the session as a Cookie header — the non-browser authentication pattern for
 * fixtures that must call governed APIs (same shape lighthouse-a11y already
 * uses). Never a backdoor: the token comes out of the same endpoint a browser
 * drives, for an actor with a random password minted this run.
 */
export async function loginE2eActorCookie(username: string, password: string): Promise<string> {
  const beBase = process.env.PLAYWRIGHT_BE_URL ?? "http://localhost:3001";
  const res = await fetch(`${beBase}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: extJsonStringify({ username, password }),
  });
  if (!res.ok) {
    throw new Error(`[E2E] fixture actor login failed ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const cookieHeader = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => c.startsWith("pb_at=") && c.length > "pb_at=".length)
    .join("; ");
  if (!cookieHeader) {
    throw new Error("[E2E] fixture login returned no non-empty pb_at cookie — MFA challenge or contract drift");
  }
  return cookieHeader;
}

/**
 * Remove a test user created during a test (e.g. an invited user created
 * via the admin UI). Unlinks it from the `administrators` role's `users` list
 * and deletes the kratos identity. Safe to call when the user doesn't exist.
 */
export async function cleanupKratosUser(username: string): Promise<void> {
  await deleteKratosIdentity(compositeLoginId(username));
}

/**
 * Destroy an admin-capable ephemeral actor (kratos + user_profiles + MFA
 * rows). Safe to call when the actor does not exist.
 */
async function destroyAdminLikeActor(name: string): Promise<void> {
  const pool = getPool();
  // The identity deletion cascades credentials — roles are row data and
  // die with the profile rows below, no unlink ceremony exists anymore.
  await deleteKratosIdentity(compositeLoginId(name));

  await pool.query(
    `DELETE FROM public.user_mfa_factors WHERE user_profile_uuid IN
       (SELECT uuid FROM public.user_profiles WHERE idp_username = $1)`,
    [name],
  );
  await pool.query(`DELETE FROM public.user_profiles WHERE idp_username = $1`, [name]);
}

export function destroyE2eAdminActor(): Promise<void> {
  return destroyAdminLikeActor(ACTOR_NAME);
}

export function destroyE2eWorkerAdminActor(index: number): Promise<void> {
  return destroyAdminLikeActor(`e2e_admin_w${index}`);
}

export function destroyE2eMfaActor(): Promise<void> {
  return destroyAdminLikeActor(MFA_ACTOR_NAME);
}

export function destroyE2eMfaEnforcerActor(): Promise<void> {
  return destroyAdminLikeActor(MFA_ENFORCER_ACTOR_NAME);
}

export function destroyE2eCollabActor(): Promise<void> {
  return destroyAdminLikeActor(COLLAB_ACTOR_NAME);
}

/**
 * Create the ephemeral NON-admin test actor (`e2e_test_user` / role
 * `e2e_user`). Same minting flow as the admin actor, plus:
 *   - a dedicated role name (`e2e_user`) so its grants never pollute
 *     shared roles;
 *   - a `role_mappings` row carrying USER_ROLE_PERMISSIONS (access.axis +
 *     entity grants) — written raw, then the Redis cache key is busted so
 *     the BE re-reads the mapping immediately;
 *   - `idp_is_admin=false` everywhere: this actor must NOT inherit
 *     `access.system` — it only sees what `e2e_user` explicitly grants.
 *
 * Publishes `E2E_USER_USERNAME` / `E2E_USER_PASSWORD` for
 * `loginAsTestUser()`.
 */

/** Parameterized spec-owned non-admin actor — the shape every scoped-role
 *  suite shares: dedicated role composite, dedicated `role_mappings` row,
 *  `idp_is_admin=false` everywhere, credentials published to env. */
interface ScopedActorSpec {
  name: string;
  display: string;
  email: string;
  role: string;
  roleDisplay: string;
  permissions: string[];
  envPrefix: string;
  avatarColor: string;
  avatarInitials: string;
}

async function createE2eScopedActor(spec: ScopedActorSpec): Promise<{ username: string; password: string }> {
  const pool = getPool();
  const password = `E2E-${randomBytes(12).toString("hex")}!`;

  // 1. Drop leftovers from a previous crashed run.
  await deleteKratosIdentity(compositeLoginId(spec.name));
  await pool.query(
    `DELETE FROM public.user_mfa_factors WHERE user_profile_uuid IN
       (SELECT uuid FROM public.user_profiles WHERE idp_username = $1)`,
    [spec.name],
  );
  await pool.query(`DELETE FROM public.user_profiles WHERE idp_username = $1`, [spec.name]);
  await pool.query(`DELETE FROM public.role_mappings WHERE idp_role = $1`, [spec.role]);

  // 2-3. Create the identity in kratos — non-admin actor, password credential.
  // The dedicated role is pure DATA: the composite object on the mirror row
  // below plus the role_mappings row — no external role entity exists.
  const identityId = await createKratosIdentity(compositeLoginId(spec.name), spec.email, spec.display, password);

  // 4. Mirror into public.user_profiles — idp_is_admin=false, roles as
  // composite objects (era-ory wire shape, cf. provision-user.ts).
  const uuid = e2eUuidV7();
  const now = new Date();
  await pool.query(
    `INSERT INTO public.user_profiles
     (uuid, idp_code, email, display_name, idp_org, idp_username, avatar_color, avatar_initials,
      idp_is_admin, idp_is_verified, idp_email_verified, roles, onboarding_completed,
      created_at, created_by, updated_at, updated_by, version,
      auth_method_enforcer_dismissed)
     VALUES ($1,$2,$3,$4,$5,$6,$8,$9,false,true,true,$7::jsonb,true,$10,'e2e-setup',$10,'e2e-setup',1,true)`,
    [uuid, identityId, spec.email, spec.display, E2E_ORG, spec.name,
     extJsonStringify(compositeRolesObject([spec.role])), spec.avatarColor, spec.avatarInitials, now],
  );

  // 5. Local role_mapping — raw insert keeps the setup self-contained;
  //    the DEL below forces the BE to re-read the mapping immediately.
  await pool.query(
    `INSERT INTO public.role_mappings
     (uuid, idp_role, idp_org, permissions, is_admin,
      created_at, created_by, updated_at, updated_by, version)
     VALUES ($1,$2,$3,$4::json,false,$5,'e2e-setup',$5,'e2e-setup',1)`,
    [e2eUuidV7(), spec.role, E2E_ORG, extJsonStringify(spec.permissions), now],
  );
  await invalidateRoleMappingsCache();

  process.env[`${spec.envPrefix}_USERNAME`] = spec.name;
  process.env[`${spec.envPrefix}_PASSWORD`] = password;
  return { username: spec.name, password };
}

async function destroyE2eScopedActor(spec: Pick<ScopedActorSpec, "name" | "role">): Promise<void> {
  const pool = getPool();
  await deleteKratosIdentity(compositeLoginId(spec.name));

  await pool.query(`DELETE FROM public.role_mappings WHERE idp_role = $1`, [spec.role]);
  await invalidateRoleMappingsCache();
  await pool.query(
    `DELETE FROM public.user_mfa_factors WHERE user_profile_uuid IN
       (SELECT uuid FROM public.user_profiles WHERE idp_username = $1)`,
    [spec.name],
  );
  await pool.query(`DELETE FROM public.user_profiles WHERE idp_username = $1`, [spec.name]);
}

export function createE2eUserActor(): Promise<{ username: string; password: string }> {
  return createE2eScopedActor({
    name: USER_ACTOR_NAME,
    display: USER_ACTOR_DISPLAY,
    email: USER_ACTOR_EMAIL,
    role: USER_ROLE,
    roleDisplay: "E2E User",
    permissions: USER_ROLE_PERMISSIONS,
    envPrefix: "E2E_USER",
    avatarColor: "#0ea5e9",
    avatarInitials: "TU",
  });
}

/** Destroy the ephemeral non-admin actor + its dedicated role/mapping. */
export function destroyE2eUserActor(): Promise<void> {
  return destroyE2eScopedActor({ name: USER_ACTOR_NAME, role: USER_ROLE });
}

/**
 * Create the ephemeral fieldsecurity-suite actor (`e2e_fle_user` / role
 * `e2e_fle`) — base permissions deliberately carry NO `fieldsecurity.*`
 * grant: the masked rendering is the default state the suite asserts first.
 * Publishes `E2E_FLE_USERNAME` / `E2E_FLE_PASSWORD` for `loginAsFleUser()`.
 */
export function createE2eFleActor(): Promise<{ username: string; password: string }> {
  return createE2eScopedActor({
    name: FLE_ACTOR_NAME,
    display: FLE_ACTOR_DISPLAY,
    email: FLE_ACTOR_EMAIL,
    role: FLE_ROLE,
    roleDisplay: "E2E FLE User",
    permissions: FLE_ROLE_PERMISSIONS,
    envPrefix: "E2E_FLE",
    avatarColor: "#d946ef",
    avatarInitials: "FU",
  });
}

/** Destroy the ephemeral fieldsecurity-suite actor + its role/mapping. */
export function destroyE2eFleActor(): Promise<void> {
  return destroyE2eScopedActor({ name: FLE_ACTOR_NAME, role: FLE_ROLE });
}

// The audit/export/clone due-diligence suite (`crm-customer-fieldsecurity-
// audit.spec.ts`) gets its OWN dedicated actor — never the shield-rendering
// one: playwright is fullyParallel, and two files minting the same fixed-name
// actor in different workers would race the shared DB role/user rows. The
// base set carries every entity-level ACTION permission the suite exercises
// (read/create/update/audit/export/duplicate) but still NO `fieldsecurity.*`
// leaf: leaves are the ONLY variable the suite mutates mid-run, one orthogo-
// nality axis at a time. `customer.export` is the entity-level ACTION grant —
// the leaf `fieldsecurity.customer.<col>.export` is data-access in the export
// channel, never the action itself (plan binding 2026-12-15).
const FLE_AUDIT_ACTOR_NAME = process.env.E2E_FLE_AUDIT_ACTOR_NAME ?? "e2e_fle_audit_user";
const FLE_AUDIT_ACTOR_DISPLAY = "E2E FLE Audit User";
const FLE_AUDIT_ACTOR_EMAIL = `${FLE_AUDIT_ACTOR_NAME}@e2e.local`;
const FLE_AUDIT_ROLE = "e2e_fle_audit";
export const FLE_AUDIT_BASE_PERMISSIONS = [
  "access.crm.*",
  "customer.read.all",
  "customer.read.single",
  "customer.create.single",
  "customer.update.single",
  "customer.read.audit",
  "customer.export",
  "customer.duplicate.bulk",
  // Reference-dictionary reads mirroring a realistic CRM operator: the
  // record sheet loads the meta of every lazy-ref entity the customer
  // carries (customer_entity.ts:63-75) and those meta routes require the
  // dictionary's own read permission (entities-route.ts:234+). Without
  // them the sheet load crashes with ApiListError. Exact grants, never
  // wildcards — the FLE measure must stay narrow.
  "crm.customer_type.read.all",
  "crm.qualification.read.all",
  "crm.marketing_qualification.read.all",
  "crm.company_dimension.read.all",
  // The export journey ends with the download: avalon's
  // create_presigned_download_url route gates on `avalon.download`
  // (actions-route.ts:114) BEFORE the object ACL — the leaf a realistic
  // operator carries alongside the export action, exact and narrow as the
  // rest of the set. The object's own ACL already passes: the generation
  // deposits the artifact owned by the requesting user (measured
  // 2027-01-01 — owner_user_uuid = requester on Downloads/customer-export-*).
  "avalon.download",
];

/**
 * Create the ephemeral fieldsecurity-audit-suite actor — publishes
 * `E2E_FLE_AUDIT_USERNAME` / `E2E_FLE_AUDIT_PASSWORD` for
 * `loginAsFleAuditUser()`.
 */
export function createE2eFleAuditActor(): Promise<{ username: string; password: string }> {
  return createE2eScopedActor({
    name: FLE_AUDIT_ACTOR_NAME,
    display: FLE_AUDIT_ACTOR_DISPLAY,
    email: FLE_AUDIT_ACTOR_EMAIL,
    role: FLE_AUDIT_ROLE,
    roleDisplay: "E2E FLE Audit User",
    permissions: FLE_AUDIT_BASE_PERMISSIONS,
    envPrefix: "E2E_FLE_AUDIT",
    avatarColor: "#0ea5e9",
    avatarInitials: "FA",
  });
}

/** Destroy the ephemeral fieldsecurity-audit-suite actor + its role/mapping. */
export function destroyE2eFleAuditActor(): Promise<void> {
  return destroyE2eScopedActor({ name: FLE_AUDIT_ACTOR_NAME, role: FLE_AUDIT_ROLE });
}

/** The suite-owned role key — permission mutations MUST target this role
 *  only, never a shared one (updateE2eRolePermissions contract). */
export const FLE_AUDIT_ROLE_NAME = FLE_AUDIT_ROLE;

/**
 * Replace a spec-owned role's permission set mid-run, then bust the BE's
 * role_mappings cache. Permissions resolve server-side per request, so
 * already-issued JWTs pick the change up on the NEXT request — no re-login
 * needed (the JWT freezes the role LINKS at issuance, never the permission
 * expansion). Suites MUST only mutate roles they own — never a shared one.
 */
export async function updateE2eRolePermissions(idpRole: string, permissions: string[]): Promise<void> {
  const pool = getPool();
  await pool.query(
    `UPDATE public.role_mappings
       SET permissions = $2::json, updated_at = now(), updated_by = 'e2e-spec', version = version + 1
     WHERE idp_role = $1`,
    [idpRole, extJsonStringify(permissions)],
  );
  await invalidateRoleMappingsCache();
}

// ─── Ownership suite actors (ai-conversations-ownership.spec.ts) ─────────
// TWO non-admin plain users, each with its OWN dedicated role: the suite
// proves row-level ownership isolation between them, and mutates ONLY A's
// role mid-run for the `.all` escalation proof. Base permission sets are
// deliberately EMPTY — the conversations surface is gated by the
// AUTHENTICATED_USER sentinel (every user may use the assistant — product
// reality), so protection must come from ownership scoping alone, never
// from grants. If the suite passes only because a grant exists, the design
// has failed its own purpose.
const OWN_A_ACTOR_NAME = process.env.E2E_OWN_A_ACTOR_NAME ?? "e2e_own_user_a";
const OWN_B_ACTOR_NAME = process.env.E2E_OWN_B_ACTOR_NAME ?? "e2e_own_user_b";
const OWN_A_ROLE = "e2e_ownership_a";
const OWN_B_ROLE = "e2e_ownership_b";

export const OWNERSHIP_A_ROLE_NAME = OWN_A_ROLE;

export function createE2eOwnershipActorA(): Promise<{ username: string; password: string }> {
  return createE2eScopedActor({
    name: OWN_A_ACTOR_NAME,
    display: "E2E Ownership User A",
    email: `${OWN_A_ACTOR_NAME}@e2e.local`,
    role: OWN_A_ROLE,
    roleDisplay: "E2E Ownership A",
    permissions: [],
    envPrefix: "E2E_OWN_A",
    avatarColor: "#f59e0b",
    avatarInitials: "OA",
  });
}

export function createE2eOwnershipActorB(): Promise<{ username: string; password: string }> {
  return createE2eScopedActor({
    name: OWN_B_ACTOR_NAME,
    display: "E2E Ownership User B",
    email: `${OWN_B_ACTOR_NAME}@e2e.local`,
    role: OWN_B_ROLE,
    roleDisplay: "E2E Ownership B",
    permissions: [],
    envPrefix: "E2E_OWN_B",
    avatarColor: "#10b981",
    avatarInitials: "OB",
  });
}

export function destroyE2eOwnershipActorA(): Promise<void> {
  return destroyE2eScopedActor({ name: OWN_A_ACTOR_NAME, role: OWN_A_ROLE });
}

export function destroyE2eOwnershipActorB(): Promise<void> {
  return destroyE2eScopedActor({ name: OWN_B_ACTOR_NAME, role: OWN_B_ROLE });
}
