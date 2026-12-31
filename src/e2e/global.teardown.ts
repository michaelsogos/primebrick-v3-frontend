/**
 * Playwright global teardown — runs ONCE after all test suites complete.
 *
 * Responsibilities:
 *   1. Stop the fake Brevo HTTP server.
 *   2. Close the shared Postgres Pool.
 *
 * Cleanup of test data (users, invitations, sender_log rows) is handled by
 * each suite's `afterAll` hook, not here — suites own their own data.
 */
import { getBrevoProviderSnapshot, getFakeBrevo } from "./helpers/global-state";
import { closePool, restoreBrevoProvider, deleteBrevoSentinel } from "./helpers/db";
import { destroyE2eAdminActor, destroyE2eCollabActor, destroyE2eMfaActor, destroyE2eMfaEnforcerActor, destroyE2eUserActor, destroyE2eWorkerAdminActor } from "./helpers/test-users";
import { MAX_CONCURRENT_CLIENTS } from "./helpers/parallelism-budget";
import { createLogger } from '../lib/observability/logger';

const logger = createLogger('global.teardown');

export default async function globalTeardown(): Promise<void> {
  // Symmetric with global.setup.ts: bench-only runs (BENCH_BATCH set) never
  // touched dev-DB state — no actors minted, no Brevo provider row written —
  // so there is nothing to destroy or restore. Skipping also guarantees a
  // bench teardown can never interfere with a parallel product-lane run.
  if (process.env.BENCH_BATCH) {
    logger.info(`[globalTeardown] BENCH_BATCH=${process.env.BENCH_BATCH} — bench-only run: dev-DB cleanup skipped (nothing was minted)`);
    return;
  }
  logger.info("[globalTeardown] Cleaning up E2E resources...");

  for (let i = 1; i <= MAX_CONCURRENT_CLIENTS; i++) {
    try {
      await destroyE2eWorkerAdminActor(i);
      logger.info(`[globalTeardown] Ephemeral worker actor w${i} destroyed.`);
    } catch (e) {
      logger.warn(`[globalTeardown] Worker actor w${i} cleanup failed:`, e);
    }
  }
  try {
    await destroyE2eAdminActor();
    logger.info("[globalTeardown] Ephemeral legacy E2E actor destroyed.");
  } catch (e) {
    logger.warn("[globalTeardown] Legacy actor cleanup failed:", e);
  }
  try {
    await destroyE2eUserActor();
    logger.info("[globalTeardown] Ephemeral non-admin actor destroyed.");
  } catch (e) {
    logger.warn("[globalTeardown] Non-admin actor cleanup failed:", e);
  }
  try {
    await destroyE2eMfaActor();
    logger.info("[globalTeardown] Ephemeral MFA actor destroyed.");
  } catch (e) {
    logger.warn("[globalTeardown] MFA actor cleanup failed:", e);
  }
  try {
    await destroyE2eMfaEnforcerActor();
    logger.info("[globalTeardown] Ephemeral MFA enforcer actor destroyed.");
  } catch (e) {
    logger.warn("[globalTeardown] MFA enforcer actor cleanup failed:", e);
  }
  try {
    await destroyE2eCollabActor();
    logger.info("[globalTeardown] Ephemeral collab actor destroyed.");
  } catch (e) {
    logger.warn("[globalTeardown] Collab actor cleanup failed:", e);
  }

  const fakeBrevo = getFakeBrevo();
  const providerSnapshot = getBrevoProviderSnapshot();
  if (fakeBrevo && providerSnapshot) {
    try {
      await restoreBrevoProvider(providerSnapshot, fakeBrevo.url);
      deleteBrevoSentinel();
      logger.info("[globalTeardown] Previous Brevo provider configuration restored.");
    } catch (e) {
      logger.error("[globalTeardown] Brevo provider changed during E2E; refused to overwrite it:", e);
    }
    await fakeBrevo.close();
    logger.info("[globalTeardown] Fake Brevo server stopped.");
  }

  await closePool();
  logger.info("[globalTeardown] Postgres pool closed.");
  logger.info("[globalTeardown] Done.");
}
