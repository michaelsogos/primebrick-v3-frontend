/**
 * MAX_CONCURRENT_CLIENTS — the single canonical cap on parallel e2e workers.
 *
 * Doctrine: the e2e suite runs against the DEV server (vite HMR, unbundled
 * module serving, single-threaded node event loop). Dev HMR is not a load
 * target: beyond a few concurrent clients the vite pipeline saturates and
 * every wait budget becomes a contention measurement, not a behavior
 * assertion. Stress/scale validation belongs to prod/UAT builds, never dev.
 *
 * NEVER write numeric `workers` literals in playwright configs or specs —
 * import this constant. Copy-pasting it propagates the doctrine-correct
 * value by construction; a literal drifts. CI already runs workers:1
 * (serial, contention-free) and is unaffected.
 */
export const MAX_CONCURRENT_CLIENTS = 4;
