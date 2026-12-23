/**
 * dev-stack-guard — the construction guard for destructive-capability specs.
 *
 * User directive 2026-12-21 (post-Brevo-incident): tests that can fire real
 * outbound email, run custody ceremonies, or mutate shared platform state
 * must be NON-EXECUTABLE in production — by construction, never by discipline.
 *
 * Two independent layers, each covering the other's blind spot:
 *  1. ENV layer — NODE_ENV=production refuses, EXCEPT when the measured
 *     dev-container marker (PRIMEBRICK_DEV_CONTAINER=1) is present: the dev
 *     docker images legitimately run NODE_ENV=production (fleet doctrine),
 *     so NODE_ENV alone cannot discriminate — the pair can.
 *  2. TARGET layer — the spec's target must be loopback; a production
 *     deployment never answers on loopback in this architecture. An explicit
 *     PRIMEBRICK_DESTRUCTIVE_E2E_ALLOW=1 override exists for the day a real
 *     need appears — it is deliberately ugly to type.
 */
export function assertDestructiveSpecGuard(specName: string): void {
  const inDevContainer = process.env.PRIMEBRICK_DEV_CONTAINER === "1";
  const nodeEnvProd = process.env.NODE_ENV === "production";
  const override = process.env.PRIMEBRICK_DESTRUCTIVE_E2E_ALLOW === "1";
  const target = process.env.PLAYWRIGHT_BE_URL ?? "http://localhost:3001";
  const isLoopback = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(target);

  if (override) return;
  if (nodeEnvProd && !inDevContainer) {
    throw new Error(
      `${specName}: REFUSED — NODE_ENV=production without the dev-container marker. ` +
        `Destructive-capability specs never execute in production by construction (user directive 2026-12-21).`,
    );
  }
  if (!isLoopback && !inDevContainer) {
    throw new Error(
      `${specName}: REFUSED — target ${target} is not loopback. ` +
        `A destructive spec may only aim at the local dev stack; production deployments are never loopback.`,
    );
  }
}

/** The ratified test-mailbox doctrine (user directive 2026-12-21): generated
 *  recipients are REAL and deliverable — plus-addressed variants of the
 *  tests@primebrick.dev mailbox — never fabricated domains. example.com is
 *  banned in every spec: a typo in the harness configuration must never be
 *  able to produce a bounce against a real provider. */
export function testMailbox(tag: string): string {
  const safe = tag.replace(/[^a-zA-Z0-9-]/g, "").toLowerCase();
  return `tests+${safe}@primebrick.dev`;
}
