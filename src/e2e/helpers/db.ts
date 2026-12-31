/**
 * E2E DB helper — direct Postgres access for test assertions and cleanup.
 *
 * The E2E tests need to:
 *   - Read the OTP / invitation token from `herald.sender_log`
 *     (the herald microservice writes rendered email bodies there).
 *   - Clean up test data (users, invitations, sender_log rows) after each run.
 *
 * This helper opens a single `pg` Pool per test run and exposes focused
 * query functions. The pool is closed by the global teardown.
 *
 * Connection string: `DATABASE_URL` env var, defaulting to the local dev
 * Postgres (matches `primebrick-be-v3/.env` and `primebrick-us-v3/herald/.env`).
 */
import { createHash } from "crypto";
import { Pool, type PoolClient } from "pg";

import { extJsonStringify, extJsonParse } from '@primebrick/core/ext-json';
export const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgres://primebrick:primebrick_dev@127.0.0.1:5432/primebrick";

/**
 * Kratos admin API — the identity engine holds live MFA credentials.
 * Default matches the dev-stack published port (4434).
 */
export const E2E_KRATOS_ADMIN = process.env.E2E_KRATOS_ADMIN ?? "http://127.0.0.1:4434";

let pool: Pool | null = null;

/** Get the shared Pool (lazily created on first call). */
export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: DATABASE_URL });
  }
  return pool;
}

/**
 * Casdoor database URL — same Postgres instance, `casdoor` database
 * (mirrors primebrick-be-v3/scripts/setup-casdoor.ts). The IDP persists
 * its own data there; the application machine credential lives ONLY in
 * casdoor post-migration (arch-vault-kms V2 swept primebrick's mirror copy).
 */
export const CASDOOR_DATABASE_URL = DATABASE_URL.endsWith("/primebrick")
  ? DATABASE_URL.replace(/\/primebrick$/, "/casdoor")
  : DATABASE_URL;

let casdoorPool: Pool | null = null;

/** Get the casdoor-database Pool (lazily created on first call). */
export function getCasdoorPool(): Pool {
  if (!casdoorPool) {
    casdoorPool = new Pool({ connectionString: CASDOOR_DATABASE_URL });
  }
  return casdoorPool;
}

/** Close the shared Pools. Called by global teardown. */
export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
  if (casdoorPool) {
    await casdoorPool.end();
    casdoorPool = null;
  }
}

// ─── sender_log queries ─────────────────────────────────────────────────────

/**
 * Find the most recent `sender_log` row for a given recipient email and
 * template code. Returns the row's `interpolated_sent_message` (rendered HTML
 * body) and `sent_at`, or null if no matching row exists.
 *
 * The herald writes one row per send attempt (success or failure). The
 * `recipients` jsonb column has shape `{ to: [email, ...], cc, bcc }`. We
 * filter with the `?` jsonb operator (recipient email appears in the `to` array).
 */
export async function findEmailLog(
  recipientEmail: string,
  template_code?: string,
  timeoutMs = 15000,
): Promise<{ interpolated_sent_message: string | null; sent_at: Date | null } | null> {
  const pool = getPool();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await pool.query(
      `SELECT interpolated_sent_message, sent_at
       FROM herald.sender_log
       WHERE recipients->'to' ? $1
         ${template_code ? "AND template_uuid IN (SELECT uuid FROM herald.email_templates WHERE code = $2)" : ""}
       ORDER BY sent_at DESC NULLS LAST
       LIMIT 1`,
      template_code ? [recipientEmail, template_code] : [recipientEmail],
    );
    if (res.rows.length > 0) {
      return {
        interpolated_sent_message: res.rows[0].interpolated_sent_message as string | null,
        sent_at: res.rows[0].sent_at as Date | null,
      };
    }
    await sleep(500);
  }
  return null;
}

/**
 * Delete all `sender_log` rows for a given recipient email. Used in test
 * cleanup to avoid log accumulation across runs.
 */
export async function deleteEmailLogsForRecipient(recipientEmail: string): Promise<void> {
  const pool = getPool();
  await pool.query(
    `DELETE FROM herald.sender_log WHERE recipients->'to' ? $1`,
    [recipientEmail],
  );
}

// ─── Upsert fake Brevo provider row ─────────────────────────────────────────

/**
 * Upsert the `herald.providers` row pointing at the fake Brevo server.
 * Called by global setup before the test run starts. The herald reads
 * this row to construct its BrevoClient.
 *
 * POST-FLE SHAPE (2026-12-16 — `api_key` became `@FieldSecured() +
 * writeMode:"only"`): the key physically lives as per-record sealed ciphertext
 * in `herald.providers_pii` and is excluded from every read projection.
 * Consequences for this fixture:
 *   - the WRITE must go through the governed entity API — the service seals
 *     service-side; raw SQL here is impossible BY DESIGN, not by convention
 *     (there is no plaintext column left to write, and a hand-forged
 *     ciphertext would fail GCM authentication at open time);
 *   - the SNAPSHOT captures plaintext columns plus the opaque ciphertext
 *     verbatim — never any plaintext key (unreadable by design);
 *   - the RESTORE writes the ciphertext back verbatim — sound because the
 *     record DEK is stable per row-subject (the write path upserts one key
 *     binding per subject and reuses it across rewrites), so the original
 *     ciphertext decrypts exactly as before once restored.
 */
export type FakeBrevoProviderSnapshot =
  | { exists: false }
  | {
      exists: true;
      uuid: string;
      /** Opaque sealed ciphertext verbatim from `providers_pii` — never plaintext. */
      api_key_ciphertext: string | null;
      api_endpoint: string | null;
      from_email: string | null;
      version: number;
    };

export async function snapshotBrevoProvider(): Promise<FakeBrevoProviderSnapshot> {
  const { rows } = await getPool().query<{
    uuid: string;
    api_key_ciphertext: string | null;
    api_endpoint: string | null;
    from_email: string | null;
    version: number;
  }>(
    `SELECT p.uuid, p.api_endpoint, p.from_email, p.version,
            pii.api_key AS api_key_ciphertext
     FROM herald.providers p
     LEFT JOIN herald.providers_pii pii ON pii.entity_uuid = p.uuid
     WHERE p.provider = 'brevo' AND p.deleted_at IS NULL`,
  );
  const row = rows[0];
  return row ? { exists: true, ...row } : { exists: false };
}

/** Restore only if the provider row is still the fixture value this run wrote. */
export async function restoreBrevoProvider(
  snapshot: FakeBrevoProviderSnapshot,
  fakeEndpoint: string,
): Promise<void> {
  const pool = getPool();
  if (!snapshot.exists) {
    // The fixture created the row — hard-delete it (same test-data cleanup
    // posture as every other helper here) plus its `_pii` ciphertext row and
    // the per-row DEK. Deletion touches neither plaintext nor crypto — the
    // governed write path is only needed where sealing happens. The fixture
    // identity is the random-port endpoint: no two runs share one, and no
    // real configuration ever points at it.
    const { rows: fixtureRows } = await pool.query<{ uuid: string }>(
      `SELECT uuid FROM herald.providers
       WHERE provider = 'brevo'
         AND api_endpoint = $1
         AND from_email = 'test@primebrick.local'
         AND version = 1`,
      [fakeEndpoint],
    );
    if (fixtureRows.length !== 1) {
      throw new Error('E2E Brevo provider fixture changed before cleanup; refusing to delete it');
    }
    const fixtureUuid = fixtureRows[0].uuid;
    await pool.query(`DELETE FROM herald.providers_pii WHERE entity_uuid = $1`, [fixtureUuid]);
    await pool.query(`DELETE FROM herald.crypto_keys WHERE subject_id = $1`, [fixtureUuid]);
    const deleted = await pool.query(`DELETE FROM herald.providers WHERE uuid = $1`, [fixtureUuid]);
    if (deleted.rowCount !== 1) {
      throw new Error('E2E Brevo provider fixture row vanished mid-cleanup; refusing to proceed');
    }
    return;
  }

  // A real pre-existing brevo row was overwritten — restore the plaintext
  // columns in the base table and the ciphertext verbatim in the `_pii` ext
  // table. Guard: the row must still carry the fixture identity we wrote.
  const { rows: current } = await pool.query<{ uuid: string }>(
    `SELECT uuid FROM herald.providers
     WHERE uuid = $1
       AND provider = 'brevo'
       AND api_endpoint = $2
       AND from_email = 'test@primebrick.local'`,
    [snapshot.uuid, fakeEndpoint],
  );
  if (current.length !== 1) {
    throw new Error('E2E Brevo provider fixture changed before cleanup; refusing to overwrite it');
  }
  await pool.query(
    `UPDATE herald.providers
     SET api_endpoint = $1, from_email = $2,
         updated_at = now(), version = version + 1
     WHERE uuid = $3`,
    [snapshot.api_endpoint, snapshot.from_email, snapshot.uuid],
  );
  if (snapshot.api_key_ciphertext !== null) {
    await pool.query(
      `UPDATE herald.providers_pii SET api_key = $1 WHERE entity_uuid = $2`,
      [snapshot.api_key_ciphertext, snapshot.uuid],
    );
  }
}

/**
 * ─── Anti-ratchet sentinel (2026-12-21 incident) ───────────────────────────
 * The ratchet: setup snapshots → upserts fake → run killed → no teardown →
 * fake persists → next snapshot captures THE FAKE → the real configuration is
 * lost irreversibly (measured: the live Brevo key overwritten by the literal
 * string "fake", delivery dead until manual restore).
 *
 * The sentinel kills it by construction: the pre-test snapshot is written to
 * DISK before the fake upsert; the next setup run finds it and self-heals
 * before anything else. The guarded snapshot REFUSES to capture fixture
 * identity as if it were real — silent capture is the incident itself.
 * Contract spec: scripts/brevo-ratchet.test.mjs.
 */
import { writeFileSync, readFileSync, existsSync, unlinkSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const SENTINEL_PATH = join(repoRoot, "temp", "e2e-brevo-provider-sentinel.json");

export interface BrevoSentinel {
  exists: boolean;
  uuid?: string;
  api_key_ciphertext?: string | null;
  api_endpoint?: string | null;
  from_email?: string | null;
  written_at: string;
}

export function writeBrevoSentinel(snapshot: Record<string, unknown>): void {
  mkdirSync(dirname(SENTINEL_PATH), { recursive: true });
  writeFileSync(SENTINEL_PATH, extJsonStringify({ ...snapshot, written_at: new Date().toISOString() }), "utf8");
}

export function readBrevoSentinel(): BrevoSentinel | null {
  if (!existsSync(SENTINEL_PATH)) return null;
  try {
    return extJsonParse<BrevoSentinel>(readFileSync(SENTINEL_PATH, "utf8"));
  } catch {
    return null;
  }
}

export function deleteBrevoSentinel(): void {
  if (existsSync(SENTINEL_PATH)) unlinkSync(SENTINEL_PATH);
}

/** Fixture identity marker — the same one restoreBrevoProvider guards on. */
const FIXTURE_FROM_EMAIL = "test@primebrick.local";

/**
 * Self-heal: if a sentinel exists, a previous run died mid-test — restore the
 * real configuration from it BEFORE anything else, then consume the sentinel.
 * Restore is ciphertext-verbatim (FLE-safe: same subject, same DEK — no
 * plaintext ever involved). Handles both the pre-existing-row case (UPDATE)
 * and the no-row-before case (the fixture row gets hard-deleted).
 */
export async function selfHealBrevoProviderIfNeeded(): Promise<boolean> {
  const sentinel = readBrevoSentinel();
  if (!sentinel) return false;
  const pool = getPool();
  if (sentinel.exists === true && sentinel.uuid) {
    const { rows } = await pool.query<{ uuid: string }>(
      `SELECT uuid FROM herald.providers WHERE uuid = $1`, [sentinel.uuid]);
    if (rows.length === 1) {
      await pool.query(
        `UPDATE herald.providers SET api_endpoint = $1, from_email = $2, updated_at = now(), version = version + 1 WHERE uuid = $3`,
        [sentinel.api_endpoint, sentinel.from_email, sentinel.uuid]);
      if (sentinel.api_key_ciphertext) {
        await pool.query(`UPDATE herald.providers_pii SET api_key = $1 WHERE entity_uuid = $2`,
          [sentinel.api_key_ciphertext, sentinel.uuid]);
      }
    }
  } else if (sentinel.exists === false) {
    // no row existed before the run — the fixture row is test residue, delete it.
    // STRICT shape contract (2026-12-21 spec-incident): a malformed sentinel
    // (exists undefined) falls through BOTH branches inert — consuming it can
    // never destroy a real row. Destruction requires an explicit false.
    await pool.query(`DELETE FROM herald.providers_pii WHERE entity_uuid IN (SELECT uuid FROM herald.providers WHERE provider = 'brevo' AND from_email = $1)`, [FIXTURE_FROM_EMAIL]);
    await pool.query(`DELETE FROM herald.providers WHERE provider = 'brevo' AND from_email = $1`, [FIXTURE_FROM_EMAIL]);
  }
  deleteBrevoSentinel();
  return true;
}

/**
 * The anti-ratchet guarded snapshot — the ONLY snapshot path setup may use.
 * Refuses loudly when the row carries fixture identity and no sentinel can
 * explain it: capturing the fake as if real IS the incident, so it must be
 * impossible by construction. Self-heals first when a sentinel exists.
 */
export async function snapshotBrevoProviderGuarded(): Promise<FakeBrevoProviderSnapshot> {
  await selfHealBrevoProviderIfNeeded();
  const snap = await snapshotBrevoProvider();
  if (snap.exists && snap.from_email === FIXTURE_FROM_EMAIL) {
    throw new Error(
      `[E2E] ANTI-RATCHET REFUSAL: the brevo provider row carries fixture identity ` +
      `(${FIXTURE_FROM_EMAIL}) with no sentinel to explain it — the real configuration ` +
      `is unrecoverable automatically. Restore it manually (restore-provider-key.ts ` +
      `precedent in herald) before running tests. Never patched over silently.`,
    );
  }
  return snap;
}

/**
 * Write the fake Brevo provider row THROUGH THE GOVERNED ENTITY API — the
 * only correct write path post-FLE (the service seals `api_key` service-side
 * into `providers_pii`). `authCookie` is the session cookie of an ephemeral
 * admin actor minted by global setup — the fixture is a real client of the
 * platform, never a crypto implementer.
 */
export async function upsertFakeBrevoProvider(
  fakeEndpoint: string,
  authCookie: string,
  apiKey = "fake",
  fromEmail = "test@primebrick.local",
): Promise<void> {
  const pool = getPool();
  const { rows } = await pool.query<{ uuid: string; version: number }>(
    `SELECT uuid, version FROM herald.providers
     WHERE provider = 'brevo' AND deleted_at IS NULL`,
  );
  const existing = rows[0];
  const entity: Record<string, unknown> = {
    provider: "brevo",
    api_key: apiKey,
    api_endpoint: fakeEndpoint,
    from_email: fromEmail,
    from_name: "Primebrick E2E",
  };
  if (existing) entity.version = existing.version;
  const beBase = process.env.PLAYWRIGHT_BE_URL ?? "http://localhost:3001";
  const url = existing
    ? `${beBase}/svc/herald/api/v1/entities/provider/${existing.uuid}`
    : `${beBase}/svc/herald/api/v1/entities/provider`;
  const res = await fetch(url, {
    method: existing ? "PUT" : "POST",
    headers: { "content-type": "application/json", cookie: authCookie },
    body: extJsonStringify({ entity }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `[E2E] fake Brevo provider write through the governed entity API failed: ${res.status} ${text.slice(0, 300)}`,
    );
  }
}

// ─── Email template fixtures ────────────────────────────────────────────────

/**
 * Deterministic `email_templates` row for payload_map E2E — the
 * `x_map_keys` hint reads the row's `variables` declaration through the
 * catalog list API. Delete-then-insert by `code` so reruns are clean.
 */
export async function upsertEmailTemplateFixture(template: {
  code: string;
  language_iso?: string;
  subject?: string;
  variables?: Record<string, unknown>;
}): Promise<void> {
  const pool = getPool();
  await pool.query(`DELETE FROM herald.email_templates WHERE code = $1`, [template.code]);
  await pool.query(
    `INSERT INTO herald.email_templates
       (uuid, code, language_iso, subject, body_html, body_text, variables,
        created_by, updated_by, version)
     VALUES (uuidv7(), $1, $2, $3, '<p>x</p>', 'x', $4::jsonb,
        'e2e', 'e2e', 1)`,
    [
      template.code,
      template.language_iso ?? "en-GB",
      template.subject ?? template.code,
      template.variables ? extJsonStringify(template.variables) : null,
    ],
  );
}

export async function deleteEmailTemplateFixture(code: string): Promise<void> {
  await getPool().query(`DELETE FROM herald.email_templates WHERE code = $1`, [code]);
}

// ─── Test user cleanup ──────────────────────────────────────────────────────

/**
 * Enforcer: the dev bootstrap `admin` user must never be mutated by tests.
 * Cleanup/mutation helpers refuse to run against it — tests operate on the
 * ephemeral E2E actors (`e2e_test_admin`, `e2e_test_user`) or on users
 * generated by the suite itself. See helpers/admin-login.ts.
 */
const RESERVED_DEV_USERNAMES = new Set(["admin"]);

function assertNotReservedActor(username: string, op: string): void {
  if (RESERVED_DEV_USERNAMES.has(username)) {
    throw new Error(
      `[E2E] ${op} refused on "${username}" — never destroy/recreate the dev ` +
        `admin's credentials, MFA factors, or profile from tests. Use the ` +
        `ephemeral test actors (e2e_test_admin / e2e_test_user) instead.`,
    );
  }
}

/**
 * Delete a test user from the Primebrick `user_profiles` table.
 * Soft-delete is the BE convention, but for E2E cleanup we hard-delete to
 * avoid accumulation. The Casdoor-side user is deleted via the BE API
 * (admin DELETE /api/v1/auth/users/:uuid) in the test itself; this function
 * is a safety net for the local DB row.
 */
export async function deleteUserProfileByEmail(email: string): Promise<void> {
  const pool = getPool();
  await pool.query(
    `DELETE FROM public.user_profiles WHERE email = $1`,
    [email],
  );
}

/**
 * Delete a test invitation by recipient email. Used in cleanup to remove
 * any leftover invitation rows from a failed/aborted test run.
 */
export async function deleteInvitationByEmail(email: string): Promise<void> {
  const pool = getPool();
  await pool.query(
    `DELETE FROM public.user_invitations WHERE email = $1`,
    [email],
  );
}

/**
 * Rewrite an invitation's token_hash to a KNOWN test token (SHA-256, same
 * algorithm as InvitationService.hashToken). The email-delivery path is a
 * microservice concern (herald + Brevo) and is intentionally NOT part of
 * BE/FE E2E — instead of scraping the token from sender_log we inject it.
 */
export async function setInvitationToken(email: string, rawToken: string): Promise<void> {
  const pool = getPool();
  const hash = createHash("sha256").update(rawToken).digest("hex");
  const res = await pool.query(
    `UPDATE public.user_invitations SET token_hash = $2 WHERE email = $1`,
    [email, hash],
  );
  if (res.rowCount !== 1) {
    throw new Error(`[setInvitationToken] expected 1 invitation for ${email}, updated ${res.rowCount}`);
  }
}

/**
 * Rewrite an invitation's otp_hash to a KNOWN test OTP (SHA-256, same
 * algorithm as InvitationService.hashOtp). Call after the welcome page has
 * sent the OTP (otp_sent step), so the row has a fresh otp_hash/expires.
 */
export async function setInvitationOtp(email: string, otp: string): Promise<void> {
  const pool = getPool();
  const hash = createHash("sha256").update(otp).digest("hex");
  const res = await pool.query(
    `UPDATE public.user_invitations SET otp_hash = $2, otp_attempts = 0 WHERE email = $1`,
    [email, hash],
  );
  if (res.rowCount !== 1) {
    throw new Error(`[setInvitationOtp] expected 1 invitation for ${email}, updated ${res.rowCount}`);
  }
}

/**
 * Delete all MFA factors for a user by their idp_username (e.g. "e2e_test_admin").
 * Used by MFA E2E tests to reset a TEST ACTOR's MFA state before enrollment.
 * Refuses to run against the dev `admin` user — its MFA state is not test data.
 */
export async function deleteMfaFactorsByUsername(username: string): Promise<void> {
  assertNotReservedActor(username, "deleteMfaFactorsByUsername");
  const pool = getPool();
  await pool.query(
    `DELETE FROM public.user_mfa_factors
     WHERE user_profile_uuid IN (
       SELECT uuid FROM public.user_profiles WHERE idp_username = $1
     )`,
    [username],
  );
  // The ory world: kratos holds the LIVE credentials — the PG rows are a
  // mirror. Deleting rows alone leaves live orphaned TOTP/lookup credentials
  // in the engine and the next login keeps mandating a factor that no longer
  // exists anywhere in the product plane. The cleanup retires the engine-side
  // credentials too (measured primitive: DELETE credentials/{type} → 204,
  // 404 tolerated = the type is absent on this identity).
  try {
    const orgRow = await pool.query(
      `SELECT idp_org FROM public.user_profiles WHERE idp_username = $1 LIMIT 1`,
      [username],
    );
    const org = orgRow.rows[0]?.idp_org as string | undefined;
    if (!org) return;
    const loginId = `${org}:${username}`;
    const listResp = await fetch(
      `${E2E_KRATOS_ADMIN}/admin/identities?credentials_identifier=${encodeURIComponent(loginId)}`,
    );
    if (!listResp.ok) {
      console.warn(`[deleteMfaFactorsByUsername] kratos identity lookup answered ${listResp.status}`);
      return;
    }
    const identities = (await listResp.json()) as Array<{ id: string }>;
    const identityId = identities[0]?.id;
    if (!identityId) return;
    for (const credType of ["totp", "lookup_secret"]) {
      await fetch(`${E2E_KRATOS_ADMIN}/admin/identities/${identityId}/credentials/${credType}`, {
        method: "DELETE",
      }).catch(() => undefined);
    }
  } catch (error) {
    console.warn("[deleteMfaFactorsByUsername] kratos-side cleanup failed:", error);
  }
}

/**
 * Set the `auth_method_enforcer_dismissed` flag on a user profile.
 * Used by E2E tests to dismiss the unified auth method enforcer dialog
 * (passkey/MFA prompt) without going through the UI.
 *
 * @param username The idp_username of a TEST user (e.g. "e2e_test_admin") — never "admin"
 * @param dismissed true to dismiss the dialog permanently, false to re-enable it
 */
export async function setAuthMethodEnforcerDismissed(
  username: string,
  dismissed: boolean,
): Promise<void> {
  assertNotReservedActor(username, "setAuthMethodEnforcerDismissed");
  const pool = getPool();
  await pool.query(
    `UPDATE public.user_profiles
     SET auth_method_enforcer_dismissed = $2, updated_at = now()
     WHERE idp_username = $1`,
    [username, dismissed],
  );
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Acquire a raw client for custom queries (advanced cleanup). */
export async function getClient(): Promise<PoolClient> {
  return getPool().connect();
}
