/**
 * brevo-ratchet — the anti-ratchet contract, end-user truth:
 * "after ANY test run — finished, killed, crashed — my real provider
 * configuration is never lost". Measured against the REAL dev database,
 * because the ratchet only exists in the real shared state.
 *
 * Incident it kills (2026-12-21): harness upserts fake provider → run killed
 * → no teardown → fake persists → next snapshot captures THE FAKE → the real
 * key is lost irreversibly. The user never revoked anything; the tests ate it.
 *
 * The contract in three end-user truths:
 *  1. SELF-HEAL — a sentinel on disk survives the kill; the NEXT setup run
 *     finds it and restores the real configuration before anything else.
 *  2. ANTI-RATCHET — snapshot logic REFUSES to capture fake-identity values
 *     as if they were real: loud failure, never silent loss.
 *  3. CLEAN CYCLE — a completed run leaves no sentinel and the original row.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import pg from "pg";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://primebrick:primebrick_dev@127.0.0.1:5432/primebrick";
const pool = new pg.Pool({ connectionString: DATABASE_URL });

// the contract surface — implementation lives in src/e2e/helpers/db.ts
const {
  SENTINEL_PATH,
  writeBrevoSentinel,
  readBrevoSentinel,
  deleteBrevoSentinel,
  selfHealBrevoProviderIfNeeded,
  snapshotBrevoProviderGuarded,
} = await import("../src/e2e/helpers/db.ts").catch(() => ({}));

let original;
before(async () => {
  const { rows } = await pool.query(
    `SELECT p.uuid, p.api_endpoint, p.from_email, p.version, pii.api_key AS api_key_ciphertext
     FROM herald.providers p LEFT JOIN herald.providers_pii pii ON pii.entity_uuid = p.uuid
     WHERE p.provider = 'brevo' AND p.deleted_at IS NULL`);
  original = rows[0];
  assert.ok(original, "a real brevo row must exist in dev for this spec");
  deleteBrevoSentinel?.();
});
after(async () => {
  // the spec's own cleanup contract: whatever happened, the row goes back and no sentinel remains
  if (original) {
    await pool.query(`UPDATE herald.providers SET api_endpoint=$1, from_email=$2 WHERE uuid=$3`,
      [original.api_endpoint, original.from_email, original.uuid]);
    await pool.query(`UPDATE herald.providers_pii SET api_key=$1 WHERE entity_uuid=$2`,
      [original.api_key_ciphertext, original.uuid]);
  }
  deleteBrevoSentinel?.();
  await pool.end();
});

const FAKE = { endpoint: "http://localhost:41999", from: "test@primebrick.local" };
async function makeRowFake() {
  await pool.query(`UPDATE herald.providers SET api_endpoint=$1, from_email=$2 WHERE uuid=$3`,
    [FAKE.endpoint, FAKE.from, original.uuid]);
  await pool.query(`UPDATE herald.providers_pii SET api_key='enc:v1:fakeciphertext' WHERE entity_uuid=$1`, [original.uuid]);
}
async function rowState() {
  const { rows } = await pool.query(
    `SELECT p.api_endpoint, p.from_email, pii.api_key AS ct FROM herald.providers p
     LEFT JOIN herald.providers_pii pii ON pii.entity_uuid=p.uuid WHERE p.uuid=$1`, [original.uuid]);
  return rows[0];
}

test("contract surface exists", () => {
  for (const fn of [writeBrevoSentinel, readBrevoSentinel, deleteBrevoSentinel, selfHealBrevoProviderIfNeeded, snapshotBrevoProviderGuarded])
    assert.equal(typeof fn, "function", "missing contract function in helpers/db.ts");
  assert.ok(SENTINEL_PATH, "SENTINEL_PATH must be exported");
});

test("1. SELF-HEAL — kill simulation: sentinel on disk + fake in row → heal restores the real configuration", async () => {
  writeBrevoSentinel({ exists: true, ...original, api_key_ciphertext: original.api_key_ciphertext });
  assert.ok(existsSync(SENTINEL_PATH), "sentinel must be on disk");
  await makeRowFake(); // what the killed run left behind
  await selfHealBrevoProviderIfNeeded();
  const st = await rowState();
  assert.equal(st.api_endpoint, original.api_endpoint, "endpoint restored to the real brevo API");
  assert.equal(st.from_email, original.from_email, "from_email restored");
  assert.equal(st.ct, original.api_key_ciphertext, "the REAL key ciphertext restored verbatim — no ratchet");
  assert.ok(!existsSync(SENTINEL_PATH), "sentinel consumed after healing");
});

test("2. ANTI-RATCHET — fake identity in row + no sentinel → guarded snapshot REFUSES loudly", async () => {
  deleteBrevoSentinel();
  await makeRowFake();
  await assert.rejects(
    () => snapshotBrevoProviderGuarded(),
    /ratchet|fake|unrecoverable/i,
    "must refuse loud — silent capture of the fake IS the incident",
  );
  // restore for the next test
  await pool.query(`UPDATE herald.providers SET api_endpoint=$1, from_email=$2 WHERE uuid=$3`,
    [original.api_endpoint, original.from_email, original.uuid]);
  await pool.query(`UPDATE herald.providers_pii SET api_key=$1 WHERE entity_uuid=$2`,
    [original.api_key_ciphertext, original.uuid]);
});

test("3. CLEAN STATE — real row + no sentinel → guarded snapshot succeeds and returns the real values", async () => {
  const snap = await snapshotBrevoProviderGuarded();
  assert.equal(snap.api_endpoint, original.api_endpoint);
  assert.equal(snap.api_key_ciphertext, original.api_key_ciphertext, "snapshot captures the REAL key — the ratchet can never start");
});
