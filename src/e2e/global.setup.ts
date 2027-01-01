/**
 * Playwright global setup — runs ONCE before all test suites.
 *
 * Responsibilities:
 *   1. Precondition checks: verify the dev stack is reachable
 *      (FE 5173, BE 3001, Postgres 5432). Per .devin/rules/dev-server.md,
 *      we do NOT start any dev server — we connect to already-running ones.
 *   2. Start the fake Brevo HTTP server (random port).
 *   3. Upsert the `herald.providers` row pointing at the fake Brevo URL
 *      so the herald microservice sends to our fake instead of the real
 *      Brevo SaaS.
 *   4. Expose the fake Brevo port to the teardown via a global variable.
 *
 * If any precondition fails, the setup throws and the test run aborts —
 * no point running E2E tests against a half-up stack.
 */
import { startFakeBrevoServer } from "./helpers/fake-brevo";
import {
  getPool,
  snapshotBrevoProviderGuarded,
  upsertFakeBrevoProvider,
  writeBrevoSentinel,
} from "./helpers/db";
import { setBrevoProviderSnapshot, setFakeBrevo } from "./helpers/global-state";
import { createE2eAdminActor, createE2eCollabActor, createE2eMfaActor, createE2eMfaEnforcerActor, createE2eUserActor, createE2eWorkerAdminActor, loginE2eActorCookie } from "./helpers/test-users";
import { MAX_CONCURRENT_CLIENTS } from "./helpers/parallelism-budget";
import { createLogger } from '../lib/observability/logger';
import { assertReachable } from './helpers/reachable';
import { e2eProbeTargets, e2eNetHeaders } from './helpers/edge';

const logger = createLogger('global.setup');

export default async function globalSetup(): Promise<void> {
  // ai-bench-quality is a fully self-contained measurement harness: dedicated
  // bench browser profile (CDP 9334), dedicated bench server (49334), no auth,
  // no actors, no herald, no dev DB. Bench runs are always invoked with
  // BENCH_BATCH set (the marathon contract) — dev-stack preconditions and
  // dev-DB schema state must never block a measurement marathon (2026-12-16:
  // herald FLE migration dropped providers.api_key mid-day, killing the
  // bench launch on a table it never uses). Logged loudly: a non-bench run
  // never skips, because product specs genuinely need actors and fake Brevo.
  if (process.env.BENCH_BATCH) {
    logger.info(`[globalSetup] BENCH_BATCH=${process.env.BENCH_BATCH} — bench-only run: dev-stack preconditions, fake Brevo and actor minting skipped (self-contained harness)`);
    return;
  }
  logger.info("[globalSetup] Starting E2E preconditions...");

  // 1+2. Preconditions: FE and BE reachable — lane-edge geometry aware
  //    (helpers/edge.ts): when E2E_EDGE_HOST is set the probes dial the
  //    loopback edge port with the explicit lane Host rule, measuring the
  //    exact path the run will use; machine mode is byte-identical to before.
  const probes = e2eProbeTargets();
  await assertReachable(probes.fe.url, probes.fe.label, { headers: e2eNetHeaders() });
  await assertReachable(probes.be.url, probes.be.label, { headers: e2eNetHeaders() });

  // 3. Precondition: Postgres reachable (the Pool constructor doesn't connect
  //    immediately, so we run a trivial query to force a connection).
  try {
    const pool = getPool();
    await pool.query("SELECT 1");
    logger.info("[globalSetup] Postgres reachable.");
  } catch (err) {
    throw new Error(
      `[globalSetup] Postgres not reachable at ${process.env.DATABASE_URL ?? "default"}: ${err}`,
      { cause: err },
    );
  }

  // 4. Start the fake Brevo server.
  const fakeBrevo = await startFakeBrevoServer();
  setFakeBrevo(fakeBrevo);
  logger.info(`[globalSetup] Fake Brevo listening on ${fakeBrevo.url}`);

  // 5. Mint the per-worker ephemeral admin actors (random passwords, destroyed
  //    in teardown) and publish credentials to the test workers via env.
  //    Shared-worker-session refactor: worker N authenticates as
  //    `e2e_admin_w{N}` (env E2E_ADMIN_W{N}_*) — one actor per worker keeps the
  //    per-user auth-public rate-limit bucket structurally unreachable
  //    (1-2 logins per actor per run vs a 5/300s cap).
  //    ORDERING (post-FLE, 2026-12-16): actors come BEFORE the provider
  //    fixture write because that write goes through the governed entity API
  //    and needs an authenticated admin — worker-1's credentials are captured
  //    here for exactly that purpose.
  let workerOneCreds: { username: string; password: string } | null = null;
  try {
    for (let i = 1; i <= MAX_CONCURRENT_CLIENTS; i++) {
      const actor = await createE2eWorkerAdminActor(i);
      if (i === 1) workerOneCreds = actor;
      logger.info(`[globalSetup] Ephemeral worker actor created: ${actor.username}`);
    }
    // Legacy shared actor — consumed ONLY by the edge-ai project (persistent
    // human-session browser, manual form logins) and by specs that mutate or
    // look up the actor by name. Kept so the out-of-scope edge surface never
    // competes with the chromium workers for the same per-user bucket.
    const legacy = await createE2eAdminActor();
    logger.info(`[globalSetup] Ephemeral legacy E2E actor created: ${legacy.username}`);
  } catch (err) {
    await fakeBrevo.close();
    throw new Error(`[globalSetup] Failed to create E2E test actor: ${err}`, { cause: err });
  }

  // 7. Mint the ephemeral NON-admin actor (dedicated `e2e_user` role —
  //    access-axis + entity grants only, no is_admin) for the
  //    access-filtering suite.
  try {
    const actor = await createE2eUserActor();
    logger.info(`[globalSetup] Ephemeral non-admin actor created: ${actor.username}`);
  } catch (err) {
    await fakeBrevo.close();
    throw new Error(`[globalSetup] Failed to create non-admin E2E actor: ${err}`, { cause: err });
  }

  // 8. Mint the dedicated MFA-suite actor. Enrolling a TOTP factor on the
  //    shared admin actor gates EVERY concurrent login with a TOTP challenge
  //    until the suite's afterAll removes it — under parallel workers that
  //    window caused ~40 collateral failures. This twin keeps MFA churn
  //    isolated; only auth-mfa.spec.ts may authenticate as it.
  try {
    const actor = await createE2eMfaActor();
    logger.info(`[globalSetup] Ephemeral MFA actor created: ${actor.username}`);
  } catch (err) {
    await fakeBrevo.close();
    throw new Error(`[globalSetup] Failed to create MFA E2E actor: ${err}`, { cause: err });
  }
  try {
    const actor = await createE2eMfaEnforcerActor();
    logger.info(`[globalSetup] Ephemeral MFA enforcer actor created: ${actor.username}`);
  } catch (err) {
    await fakeBrevo.close();
    throw new Error(`[globalSetup] Failed to create MFA enforcer E2E actor: ${err}`, { cause: err });
  }

  // 9. Mint the collaboration-suite admin twin — merge/conflict assertions
  //    need a second identity (a same-user save is filtered as self-change).
  try {
    const actor = await createE2eCollabActor();
    logger.info(`[globalSetup] Ephemeral collab actor created: ${actor.username}`);
  } catch (err) {
    await fakeBrevo.close();
    throw new Error(`[globalSetup] Failed to create collab E2E actor: ${err}`, { cause: err });
  }

  // 10. Upsert the providers row so herald points at the fake Brevo.
  //     POST-FLE (2026-12-16): `api_key` is a @FieldSecured writeMode:"only"
  //     column — the write MUST go through the governed entity API (the
  //     service seals service-side); there is no plaintext column left to
  //     write via SQL. Authenticated as the worker-1 ephemeral admin minted
  //     above — the fixture is a real client of the platform.
  //     NOTE: if herald caches the provider config in-memory, this row
  //     must be set BEFORE herald starts. In dev, herald should be
  //     (re)started after this row is seeded. See plan Risks #8.
  try {
    if (!workerOneCreds) throw new Error("worker-1 actor credentials missing — cannot authenticate the fixture write");
    const fixtureCookie = await loginE2eActorCookie(workerOneCreds.username, workerOneCreds.password);
    // anti-ratchet (2026-12-21 incident): the guarded snapshot self-heals any
    // previous killed run first and refuses to capture fixture identity; the
    // sentinel hits disk BEFORE the fake upsert so any kill leaves recovery
    // possible — the real configuration can never be silently eaten again.
    const snap = await snapshotBrevoProviderGuarded();
    setBrevoProviderSnapshot(snap);
    writeBrevoSentinel(snap);
    await upsertFakeBrevoProvider(fakeBrevo.url, fixtureCookie);
    logger.info("[globalSetup] Upserted fake Brevo provider row through the governed entity API.");
  } catch (err) {
    await fakeBrevo.close();
    throw new Error(`[globalSetup] Failed to snapshot or upsert fake Brevo provider row: ${err}`, { cause: err });
  }

  logger.info("[globalSetup] All preconditions OK. E2E tests can start.");
}

// assertReachable lives in ./helpers/reachable.ts — extracted for unit
// spec coverage (retry-budget contract, see test-infra-hardening plan).
