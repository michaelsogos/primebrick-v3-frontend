/**
 * Ephemeral E2E test actor — created in globalSetup, destroyed in teardown.
 *
 * Why: static seeded test users are latent backdoors (a permanent privileged
 * account with a known password). Instead, every E2E run mints a throwaway
 * admin actor with a random password:
 *   1. drop any leftover actor with the same name (previous crashed run)
 *   2. create the user in Casdoor via the machine client credentials
 *   3. assign the `administrators` role, enable + verify it
 *   4. insert the matching `public.user_profiles` row (idp_is_admin)
 *   5. publish credentials via process.env so `helpers/admin-login.ts` can
 *      authenticate
 *   6. globalTeardown deletes the user (Casdoor + DB + MFA rows)
 *
 * Never the dev bootstrap `admin` user — it is a human first-login identity,
 * not test data.
 */
import { randomBytes } from "crypto";
import { e2eUuidV7 } from "./uuid";
import { Socket } from "net";
import { getPool, getCasdoorPool } from "./db";
import { e2eBeBase, e2eNetHeaders, edgeFetch } from "./edge";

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
const MFA_ACTOR_DISPLAY = "E2E Test MFA User";
const MFA_ACTOR_EMAIL = `${MFA_ACTOR_NAME}@e2e.local`;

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
// Casdoor and user_profiles so nothing is implicitly inherited.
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

interface IdpConfig {
  endpoint: string;
  clientId: string;
  clientSecret: string;
  org: string;
}

async function loadIdpConfig(): Promise<IdpConfig> {
  const res = await getPool().query(
    `SELECT key, value FROM system.config_entries
     WHERE key IN ('idp_endpoint', 'idp_client_id', 'idp_client_secret', 'idp_organization')`,
  );
  const map = Object.fromEntries(res.rows.map((r) => [r.key, r.value]));
  if (!map.idp_endpoint || !map.idp_client_id || !map.idp_organization) {
    throw new Error("[E2E] Missing IDP config in config_entries (idp_endpoint/client_id/organization)");
  }
  // idp_client_secret post-migration (arch-vault-kms V2): primebrick's mirror
  // copy in config_entries is DEAD — swept into vault custody. The harness
  // acts as the IDP operator and reads the application credential from its
  // authoritative source: casdoor's own application row. The config fallback
  // serves pre-migration environments only.
  let clientSecret: string | undefined = map.idp_client_secret;
  if (!clientSecret) {
    const appRes = await getCasdoorPool().query(
      `SELECT client_secret FROM application WHERE client_id = $1`,
      [map.idp_client_id],
    );
    clientSecret = appRes.rows[0]?.client_secret;
  }
  if (!clientSecret) {
    throw new Error("[E2E] idp_client_secret unavailable in config_entries AND casdoor application rows");
  }
  // Host-side translation (docker-dev cutover 2026-12-20, mirror of
  // primebrick-workspace/scripts/test-auth-actor.mjs): the runtime config
  // rows are container-shaped — lancelot runs in a prime-bricks container
  // and reaches infra by container name or the universal docker-dev
  // address. This harness runs on the HOST, where the same infra is
  // reachable through the loopback-published ports at the same port
  // numbers. The translation is mechanical and behavior-preserving:
  // localhost/127.0.0.1 pass through untouched; container-only names
  // (primebrick-*) and host.docker.internal map onto the host loopback.
  const rawEndpoint = String(map.idp_endpoint).replace(/\/$/, "");
  const endpoint = rawEndpoint.replace(/^(\w+:\/\/)(host\.docker\.internal|primebrick-[a-z0-9-]+)(?=[:/])/i, "$1" + "127.0.0.1");
  return {
    endpoint,
    clientId: map.idp_client_id,
    clientSecret,
    org: map.idp_organization,
  };
}

async function casdoorFetch(cfg: IdpConfig, path: string, init?: RequestInit): Promise<Record<string, unknown> | null> {
  const url = new URL(`${cfg.endpoint}/api${path}`);
  url.searchParams.set("clientId", cfg.clientId);
  url.searchParams.set("clientSecret", cfg.clientSecret);
  const res = await fetch(url.toString(), {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  return res.text().then((t) => extJsonParse<Record<string, unknown>>(t)).catch(() => null);
}

async function deleteCasdoorUser(cfg: IdpConfig, name: string): Promise<void> {
  // Best-effort: fetch for the id, then delete.
  const got = await casdoorFetch(cfg, `/get-user?id=${encodeURIComponent(`${cfg.org}/${name}`)}`);
  const user = got?.data as { id?: string } | undefined;
  if (!user?.id) return;
  await casdoorFetch(cfg, `/delete-user?id=${encodeURIComponent(`${cfg.org}/${name}`)}`, {
    method: "POST",
    body: extJsonStringify({ id: user.id, owner: cfg.org, name }),
  });
}

/** Fetch the full administrators role object via the Casdoor API. */
async function getRole(cfg: IdpConfig): Promise<Record<string, unknown>> {
  const got = await casdoorFetch(
    cfg,
    `/get-role?id=${encodeURIComponent(`${cfg.org}/${ADMIN_ROLE}`)}`,
  );
  if (!got?.data) throw new Error(`[E2E] Casdoor get-role failed: ${extJsonStringify(got)}`);
  return got.data as Record<string, unknown>;
}

// update-role applies the body verbatim — omitted fields are reset to their
// zero value (a partial update silently disables the role via isEnabled:false).
// Always send the full role object back with only `users` modified.
async function updateRoleUsers(
  cfg: IdpConfig,
  role: Record<string, unknown>,
  users: string[],
): Promise<void> {
  const res = await casdoorFetch(
    cfg,
    `/update-role?id=${encodeURIComponent(`${cfg.org}/${ADMIN_ROLE}`)}`,
    {
      method: "POST",
      body: extJsonStringify({ ...role, users }),
    },
  );
  if (res?.status !== "ok" && res?.success !== true) {
    throw new Error(`[E2E] Casdoor update-role failed: ${extJsonStringify(res)}`);
  }
}

async function linkCasdoorUserToRole(cfg: IdpConfig, userKey: string): Promise<void> {
  const role = await getRole(cfg);
  const users = (role.users as string[]) ?? [];
  if (!users.includes(userKey)) await updateRoleUsers(cfg, role, [...users, userKey]);
}

async function unlinkCasdoorUserFromRole(cfg: IdpConfig, userKey: string): Promise<void> {
  const role = await getRole(cfg);
  const users = (role.users as string[]) ?? [];
  const filtered = users.filter((u) => u !== userKey);
  if (filtered.length !== users.length) await updateRoleUsers(cfg, role, filtered);
}

/** Link/unlink a user into ANY Casdoor role (get-role/update-role by name). */
async function getNamedRole(cfg: IdpConfig, roleName: string): Promise<Record<string, unknown> | null> {
  const got = await casdoorFetch(cfg, `/get-role?id=${encodeURIComponent(`${cfg.org}/${roleName}`)}`);
  return (got?.data ?? null) as Record<string, unknown> | null;
}

async function updateNamedRoleUsers(
  cfg: IdpConfig,
  roleName: string,
  role: Record<string, unknown>,
  users: string[],
): Promise<void> {
  const res = await casdoorFetch(cfg, `/update-role?id=${encodeURIComponent(`${cfg.org}/${roleName}`)}`, {
    method: "POST",
    body: extJsonStringify({ ...role, users }),
  });
  if (res?.status !== "ok" && res?.success !== true) {
    throw new Error(`[E2E] Casdoor update-role(${roleName}) failed: ${extJsonStringify(res)}`);
  }
}

/** Delete a Casdoor role — best-effort (absent role is fine). */
async function deleteCasdoorRole(cfg: IdpConfig, roleName: string): Promise<void> {
  const role = await getNamedRole(cfg, roleName);
  if (!role) return;
  await casdoorFetch(cfg, `/delete-role?id=${encodeURIComponent(`${cfg.org}/${roleName}`)}`, {
    method: "POST",
    body: extJsonStringify({ owner: cfg.org, name: roleName }),
  });
}

/**
 * Bust the BE's role_mappings Redis cache (`be:role_mappings:all`, 5-min
 * TTL) after a raw SQL write — without it a warm cache would keep serving
 * the stale mapping for up to 5 minutes. Dependency-free: one RESP `DEL`
 * over a raw socket, best-effort (no redis_url → cache disabled anyway).
 */
async function invalidateRoleMappingsCache(): Promise<void> {
  const res = await getPool().query(
    `SELECT value FROM system.config_entries WHERE key = 'redis_url'`,
  );
  const redisUrl = res.rows[0]?.value as string | undefined;
  if (!redisUrl) return;
  const key = "be:role_mappings:all";
  const cmd = `*2\r\n$3\r\nDEL\r\n$${key.length}\r\n${key}\r\n`;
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

// ─── Ory-era fixture machinery (dual-mode by auth_engine) ───────────────────
// Ratified interim shape, ported from the drivex-lane reference implementation
// (primebrick-workspace/scripts/test-auth-actor.mjs, proven green against the
// live mesh): fixture creation rides the kratos admin API directly because the
// product onboarding path still writes to casdoor — the iam-lane E4 migration
// moves fixture creation to product APIs. Dual-mode by the platform
// `auth_engine` config row: the casdoor paths above stay byte-intact for
// pre-migration environments; when the row reads `ory` the casdoor dance
// (add-user / add-role / role.users linking) is skipped ENTIRELY — in era-ory
// the role claim lives in user_profiles.roles and the permission resolution
// reads role_mappings, both platform-native, so casdoor has nothing left to do.
const KRATOS_ADMIN =
  process.env.KRATOS_ADMIN ?? process.env.SPEC_KRATOS_ADMIN ?? "http://127.0.0.1:4434";

/** Read the platform auth engine row — null when unresolvable. */
async function readAuthEngine(): Promise<string | null> {
  try {
    const res = await getPool().query(
      `SELECT value FROM system.config_entries WHERE key = 'auth_engine' LIMIT 1`,
    );
    const v = (res.rows[0]?.value as string | undefined)?.trim();
    return v || null;
  } catch {
    return null;
  }
}

async function kratosAdmin(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; json: Record<string, unknown> | null; text: string }> {
  const res = await fetch(`${KRATOS_ADMIN}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = extJsonParse<Record<string, unknown>>(text);
  } catch {
    /* non-json */
  }
  return { status: res.status, json, text };
}

/** era-ory login identifiers are org-composite: `<org>:<username>`. */
function compositeLoginId(org: string, username: string): string {
  return `${org}:${username}`;
}

/** Resolve the fixture org — config first, admin profile fallback, never hardcoded. */
async function resolveFixtureOrg(): Promise<string> {
  const res = await getPool().query(
    `SELECT value FROM system.config_entries WHERE key = 'idp_organization' LIMIT 1`,
  );
  const org = (res.rows[0]?.value as string | undefined)?.trim();
  if (org) return org;
  const fallback = await getPool().query(
    `SELECT idp_org FROM public.user_profiles WHERE idp_username = 'admin' AND deleted_at IS NULL LIMIT 1`,
  );
  const orgRow = (fallback.rows[0]?.idp_org as string | undefined)?.trim();
  if (!orgRow) throw new Error("[E2E] fixture org unresolvable — no config row, admin row carries no idp_org");
  return orgRow;
}

/**
 * Drop a leftover Ory-era actor: the user_profiles row carries idp_code =
 * kratos identity uuid — the linkage home — so the kratos delete is exact,
 * never a search. Tolerant by construction: missing pieces are fine.
 */
async function deleteOryActor(actorName: string): Promise<void> {
  const pool = getPool();
  const rowRes = await pool.query(
    `SELECT idp_code FROM public.user_profiles WHERE idp_username = $1`,
    [actorName],
  );
  const idpCode = rowRes.rows[0]?.idp_code as string | undefined;
  if (idpCode && idpCode.length > 10) {
    await kratosAdmin(`/identities/${idpCode}`, { method: "DELETE" }).catch(() => {});
  }
  await pool.query(
    `DELETE FROM public.user_mfa_factors WHERE user_profile_uuid IN
       (SELECT uuid FROM public.user_profiles WHERE idp_username = $1)`,
    [actorName],
  );
  await pool.query(`DELETE FROM public.user_profiles WHERE idp_username = $1`, [actorName]);
}

/**
 * Mint the actor in kratos + mirror the user_profiles row — the canonical
 * fixture shape of the drivex-lane reference extended with the roles jsonb
 * object shape censited on the live admin row
 * ([{name, display_name, owner}]).
 * Returns the kratos identity uuid (which becomes user_profiles.idp_code).
 */
async function mintOryActor(opts: {
  actorName: string;
  email: string;
  password: string;
  display: string;
  isAdmin: boolean;
  /** roles the profile row carries — owner is stamped with the resolved org. */
  roles: { name: string; display_name: string }[];
  avatarColor: string;
  avatarInitials: string;
}): Promise<{ org: string; identityId: string }> {
  const org = await resolveFixtureOrg();
  const loginId = compositeLoginId(org, opts.actorName);
  const create = await kratosAdmin("/identities", {
    method: "POST",
    body: extJsonStringify({
      schema_id: "default",
      traits: {
        login_id: loginId,
        email: opts.email,
        org_code: org,
        name: { first: "E2E", last: opts.actorName },
      },
      credentials: { password: { config: { password: opts.password } } },
    }),
  });
  if (create.status !== 201) {
    throw new Error(`[E2E] kratos identity creation failed: ${create.status} ${create.text.slice(0, 200)}`);
  }
  const identityId = create.json?.id as string | undefined;
  if (!identityId) throw new Error("[E2E] kratos creation answered 201 but carries no id — contract drift");

  const pool = getPool();
  const now = new Date();
  try {
    await pool.query(
      `INSERT INTO public.user_profiles
       (uuid, idp_code, email, display_name, idp_org, idp_username, avatar_color, avatar_initials,
        idp_is_admin, idp_is_verified, idp_email_verified, roles, last_synced_at,
        created_at, created_by, updated_at, updated_by, version,
        auth_method_enforcer_dismissed, onboarding_completed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,true,$10::json,$11,$11,'e2e-setup',$11,'e2e-setup',1,true,true)`,
      [
        e2eUuidV7(), identityId, opts.email, opts.display, org, opts.actorName,
        opts.avatarColor, opts.avatarInitials, opts.isAdmin,
        extJsonStringify(opts.roles.map((r) => ({ ...r, owner: org }))), now,
      ],
    );
  } catch (err) {
    await kratosAdmin(`/identities/${identityId}`, { method: "DELETE" }).catch(() => {});
    throw err;
  }
  return { org, identityId };
}

/**
 * Create the ephemeral admin test actor. Returns its credentials and also
 * publishes them as E2E_ADMIN_USERNAME / E2E_ADMIN_PASSWORD env vars (visible
 * to all Playwright workers — env set in globalSetup propagates to tests).
 */
/**
 * Mint an admin-capable ephemeral actor (Casdoor `administrators` role +
 * user_profiles idp_is_admin). Parameterized on identity/env so the same flow
 * serves the shared admin actor and the MFA-suite twin.
 */
async function createE2eAdminLikeActor(
  name: string,
  display: string,
  email: string,
  envPrefix: string,
): Promise<{ username: string; password: string }> {
  const password = `E2E-${randomBytes(12).toString("hex")}!`;

  // Dual-mode (auth_engine census): ory mints in kratos + mirrors the profile —
  // no casdoor dance at all; casdoor environments fall through byte-intact.
  if ((await readAuthEngine()) === "ory") {
    await deleteOryActor(name);
    await mintOryActor({
      actorName: name,
      email,
      password,
      display,
      isAdmin: true,
      roles: [{ name: ADMIN_ROLE, display_name: "Administrators" }],
      avatarColor: "#4f46e5",
      avatarInitials: "TA",
    });
    process.env[`${envPrefix}_USERNAME`] = name;
    process.env[`${envPrefix}_PASSWORD`] = password;
    return { username: name, password };
  }

  const cfg = await loadIdpConfig();
  const pool = getPool();

  // 1. Drop leftovers from a previous crashed run (Casdoor + profile + MFA).
  await deleteCasdoorUser(cfg, name);
  await pool.query(
    `DELETE FROM public.user_mfa_factors WHERE user_profile_uuid IN
       (SELECT uuid FROM public.user_profiles WHERE idp_username = $1)`,
    [name],
  );
  await pool.query(`DELETE FROM public.user_profiles WHERE idp_username = $1`, [name]);

  // 2-4. Create in Casdoor — enabled, verified, administrators role.
  // NOTE: do NOT pass `?id=` — with the machine client creds Casdoor answers
  // "Unauthorized operation" when id is set; without it the user lands in the
  // application's organization.
  const addRes = await casdoorFetch(cfg, `/add-user`, {
    method: "POST",
    body: extJsonStringify({
      owner: cfg.org,
      name,
      displayName: display,
      email,
      password,
      isAdmin: true,
      isVerified: true,
      emailVerified: true,
      isForbidden: false,
      signupApplication: "primebrick-api",
      roles: [{ name: ADMIN_ROLE }],
    }),
  });
  if (addRes?.status !== "ok" && addRes?.success !== true) {
    throw new Error(`[E2E] Casdoor add-user for test actor failed: ${extJsonStringify(addRes)}`);
  }

  // add-user returns data:"Affected" — fetch the created user for its id.
  // get-user is eventually consistent right after creation → retry briefly.
  let casdoorUser: Record<string, unknown> | null = null;
  for (let i = 0; i < 10 && !casdoorUser?.id; i++) {
    const created = await casdoorFetch(cfg, `/get-user?id=${encodeURIComponent(`${cfg.org}/${name}`)}`);
    casdoorUser = created?.data as Record<string, unknown> | null;
    if (!casdoorUser?.id) await new Promise((r) => setTimeout(r, 500));
  }
  if (!casdoorUser?.id) {
    throw new Error("[E2E] Casdoor did not return the test actor after creation");
  }

  // 4b. Link the user into the `administrators` role's `users` list via the
  // Casdoor API — the JWT `roles` claim is only populated from role.users;
  // the body `roles` field alone is ignored.
  await linkCasdoorUserToRole(cfg, `${cfg.org}/${name}`);

  // 5. Mirror into public.user_profiles (idp_is_admin → admin bypass).
  const uuid = e2eUuidV7();
  const now = new Date();
  await pool.query(
    `INSERT INTO public.user_profiles
     (uuid, idp_code, email, display_name, idp_org, idp_username, avatar_color, avatar_initials,
      idp_is_admin, idp_is_verified, idp_email_verified, idp_issuer, roles, last_synced_at,
      created_at, created_by, updated_at, updated_by, version,
      auth_method_enforcer_dismissed)
     VALUES ($1,$2,$3,$4,$5,$6,'#4f46e5','TA',true,true,true,$7,$8,$9,$9,'e2e-setup',$9,'e2e-setup',1,true)`,
    [uuid, casdoorUser.id, email, display, cfg.org, name, cfg.endpoint,
     extJsonStringify([ADMIN_ROLE]), now],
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
  const beBase = e2eBeBase();
  const res = await edgeFetch(`${beBase}/api/v1/auth/login`, {
    method: "POST",
    headers: e2eNetHeaders({ "content-type": "application/json" }),
    body: extJsonStringify({ username, password }),
  });
  if (!res.ok) {
    throw new Error(`[E2E] fixture actor login failed ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  // Dual-era extraction (drivex-lane census, integrate-develop 2026-12-31):
  // the ory chain mints pb_at/pb_rt, the casdoor chain access_token/
  // refresh_token — legacy names are gone in era-ory. The login response
  // also emits the cookie twice (a clearing one, then the real JWT) —
  // later wins, never the first match.
  const accessValues = res.headers
    .getSetCookie()
    .filter((c) => c.startsWith("access_token=") || c.startsWith("pb_at="))
    .map((c) => c.split(";")[0])
    .filter((c) => c.slice(c.indexOf("=") + 1).length > 0);
  if (accessValues.length === 0) {
    throw new Error("[E2E] fixture login returned no non-empty access_token/pb_at cookie — MFA challenge or contract drift");
  }
  return accessValues[accessValues.length - 1];
}

/**
 * Remove a Casdoor user created during a test (e.g. an invited user created
 * via the admin UI). Unlinks it from the `administrators` role's `users` list
 * and deletes the Casdoor account. Safe to call when the user doesn't exist.
 */
export async function cleanupCasdoorUser(username: string): Promise<void> {
  const cfg = await loadIdpConfig();
  await unlinkCasdoorUserFromRole(cfg, `${cfg.org}/${username}`);
  await deleteCasdoorUser(cfg, username);
}

/**
 * Destroy an admin-capable ephemeral actor (Casdoor + user_profiles + MFA
 * rows). Safe to call when the actor does not exist.
 */
async function destroyAdminLikeActor(name: string): Promise<void> {
  const pool = getPool();
  // Dual-mode: in era-ory the actor lives in kratos — deleteOryActor covers
  // identity + profile + MFA rows exactly; the casdoor dance below is skipped.
  if ((await readAuthEngine()) === "ory") {
    try {
      await deleteOryActor(name);
    } catch (e) {
      logger.warn("[E2E] Ory cleanup of test actor failed:", e);
    }
    return;
  }
  try {
    const cfg = await loadIdpConfig();
    await deleteCasdoorUser(cfg, name);
  } catch (e) {
    logger.warn("[E2E] Casdoor cleanup of test actor failed:", e);
  }

  // Unlink the actor from the Casdoor role (role.users array) so no dangling
  // reference survives the user deletion.
  try {
    const cfg = await loadIdpConfig();
    await unlinkCasdoorUserFromRole(cfg, `${cfg.org}/${name}`);
  } catch (e) {
    logger.warn("[E2E] Casdoor role unlink of test actor failed:", e);
  }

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

export function destroyE2eCollabActor(): Promise<void> {
  return destroyAdminLikeActor(COLLAB_ACTOR_NAME);
}

/**
 * Create the ephemeral NON-admin test actor (`e2e_test_user` / role
 * `e2e_user`). Same minting flow as the admin actor, plus:
 *   - a dedicated Casdoor role (`e2e_user`) so its grants never pollute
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
 *  suite shares: dedicated Casdoor role, dedicated `role_mappings` row,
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
  const password = `E2E-${randomBytes(12).toString("hex")}!`;

  // Dual-mode (auth_engine census): in era-ory the scoped actor needs NO
  // casdoor role at all — the JWT/session role claim is mirrored from
  // user_profiles.roles and the permission resolution reads role_mappings,
  // both platform-native. Mint = kratos identity + profile mirror + the same
  // role_mappings row the casdoor path writes. The permission mutation mid-run
  // (updateE2eRolePermissions) is already pure platform SQL in both eras.
  if ((await readAuthEngine()) === "ory") {
    const poolOry = getPool();
    await deleteOryActor(spec.name);
    await poolOry.query(`DELETE FROM public.role_mappings WHERE idp_role = $1`, [spec.role]);
    await mintOryActor({
      actorName: spec.name,
      email: spec.email,
      password,
      display: spec.display,
      isAdmin: false,
      roles: [{ name: spec.role, display_name: spec.roleDisplay }],
      avatarColor: spec.avatarColor,
      avatarInitials: spec.avatarInitials,
    });
    const nowOry = new Date();
    await poolOry.query(
      `INSERT INTO public.role_mappings
       (uuid, idp_role, idp_org, permissions, is_admin,
        created_at, created_by, updated_at, updated_by, version)
       VALUES ($1,$2,$3,$4::json,false,$5,'e2e-setup',$5,'e2e-setup',1)`,
      [e2eUuidV7(), spec.role, await resolveFixtureOrg(), extJsonStringify(spec.permissions), nowOry],
    );
    await invalidateRoleMappingsCache();
    process.env[`${spec.envPrefix}_USERNAME`] = spec.name;
    process.env[`${spec.envPrefix}_PASSWORD`] = password;
    return { username: spec.name, password };
  }

  const cfg = await loadIdpConfig();
  const pool = getPool();

  // 1. Drop leftovers from a previous crashed run.
  await deleteCasdoorUser(cfg, spec.name);
  await pool.query(
    `DELETE FROM public.user_mfa_factors WHERE user_profile_uuid IN
       (SELECT uuid FROM public.user_profiles WHERE idp_username = $1)`,
    [spec.name],
  );
  await pool.query(`DELETE FROM public.user_profiles WHERE idp_username = $1`, [spec.name]);
  await pool.query(`DELETE FROM public.role_mappings WHERE idp_role = $1`, [spec.role]);
  await deleteCasdoorRole(cfg, spec.role);

  // 2. Dedicated Casdoor role — kept enabled, zero users until step 4.
  const addRoleRes = await casdoorFetch(cfg, `/add-role`, {
    method: "POST",
    body: extJsonStringify({
      owner: cfg.org,
      name: spec.role,
      displayName: spec.roleDisplay,
      isEnabled: true,
      users: [],
    }),
  });
  if (addRoleRes?.status !== "ok" && addRoleRes?.success !== true) {
    throw new Error(`[E2E] Casdoor add-role(${spec.role}) failed: ${extJsonStringify(addRoleRes)}`);
  }

  // 3. Casdoor user — NON-admin, verified, no MFA requirements.
  const addRes = await casdoorFetch(cfg, `/add-user`, {
    method: "POST",
    body: extJsonStringify({
      owner: cfg.org,
      name: spec.name,
      displayName: spec.display,
      email: spec.email,
      password,
      isAdmin: false,
      isVerified: true,
      emailVerified: true,
      isForbidden: false,
      signupApplication: "primebrick-api",
      roles: [{ name: spec.role }],
    }),
  });
  if (addRes?.status !== "ok" && addRes?.success !== true) {
    throw new Error(`[E2E] Casdoor add-user for non-admin actor failed: ${extJsonStringify(addRes)}`);
  }

  let casdoorUser: Record<string, unknown> | null = null;
  for (let i = 0; i < 10 && !casdoorUser?.id; i++) {
    const created = await casdoorFetch(cfg, `/get-user?id=${encodeURIComponent(`${cfg.org}/${spec.name}`)}`);
    casdoorUser = created?.data as Record<string, unknown> | null;
    if (!casdoorUser?.id) await new Promise((r) => setTimeout(r, 500));
  }
  if (!casdoorUser?.id) {
    throw new Error("[E2E] Casdoor did not return the non-admin actor after creation");
  }

  // 4. Link the user into the role's `users` list — the JWT `roles` claim
  //    is populated from role.users, not from the body `roles` field.
  const role = await getNamedRole(cfg, spec.role);
  if (!role) throw new Error(`[E2E] Casdoor role ${spec.role} missing after add-role`);
  await updateNamedRoleUsers(cfg, spec.role, role, [`${cfg.org}/${spec.name}`]);

  // 5. Mirror into public.user_profiles — idp_is_admin=false.
  const uuid = e2eUuidV7();
  const now = new Date();
  await pool.query(
    `INSERT INTO public.user_profiles
     (uuid, idp_code, email, display_name, idp_org, idp_username, avatar_color, avatar_initials,
      idp_is_admin, idp_is_verified, idp_email_verified, idp_issuer, roles, last_synced_at,
      created_at, created_by, updated_at, updated_by, version,
      auth_method_enforcer_dismissed)
     VALUES ($1,$2,$3,$4,$5,$6,$10,$11,false,true,true,$7,$8,$9,$9,'e2e-setup',$9,'e2e-setup',1,true)`,
    [uuid, casdoorUser.id, spec.email, spec.display, cfg.org, spec.name, cfg.endpoint,
     extJsonStringify([spec.role]), now, spec.avatarColor, spec.avatarInitials],
  );

  // 6. Local role_mapping — raw write + explicit cache bust (the API path
  //    would 409 because the Casdoor role already exists by then… actually
  //    no: createRole checks Casdoor FIRST — the dedicated role makes the
  //    API path viable, but a raw insert is equivalent here and keeps the
  //    setup self-contained; the DEL below forces the BE to re-read.
  await pool.query(
    `INSERT INTO public.role_mappings
     (uuid, idp_role, idp_org, permissions, is_admin,
      created_at, created_by, updated_at, updated_by, version)
     VALUES ($1,$2,$3,$4::json,false,$5,'e2e-setup',$5,'e2e-setup',1)`,
    [e2eUuidV7(), spec.role, cfg.org, extJsonStringify(spec.permissions), now],
  );
  await invalidateRoleMappingsCache();

  process.env[`${spec.envPrefix}_USERNAME`] = spec.name;
  process.env[`${spec.envPrefix}_PASSWORD`] = password;
  return { username: spec.name, password };
}

async function destroyE2eScopedActor(spec: Pick<ScopedActorSpec, "name" | "role">): Promise<void> {
  const pool = getPool();
  // Dual-mode: in era-ory there is no casdoor role to unlink/delete — the
  // identity lives in kratos, the mapping row is platform SQL below.
  if ((await readAuthEngine()) === "ory") {
    try {
      await deleteOryActor(spec.name);
    } catch (e) {
      logger.warn("[E2E] Ory cleanup of non-admin actor failed:", e);
    }
  } else try {
    const cfg = await loadIdpConfig();
    const role = await getNamedRole(cfg, spec.role);
    if (role) {
      const users = ((role.users as string[]) ?? []).filter((u) => u !== `${cfg.org}/${spec.name}`);
      await updateNamedRoleUsers(cfg, spec.role, role, users);
    }
    await deleteCasdoorUser(cfg, spec.name);
    await deleteCasdoorRole(cfg, spec.role);
  } catch (e) {
    logger.warn("[E2E] Casdoor cleanup of non-admin actor failed:", e);
  }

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
