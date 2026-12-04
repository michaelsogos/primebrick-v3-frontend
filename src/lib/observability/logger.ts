/**
 * FE logger — createLogger(scope) on the @primebrick/core floor.
 *
 * Minimal slice of ai-plans/observability-fe-logs-rum-apm.md Part 1:
 * scoped diagnostics routed through the core logger (env-neutral, transport
 * hook, buffer-and-replay) instead of raw console.*. Scope prefixes follow
 * the established `[scope]` line convention so output stays readable in the
 * vite-mirrored browser console.
 *
 * Env-neutral by construction: no $app/* imports, no DOM, no Node APIs —
 * importable from browser code, SSR modules and playwright Node contexts
 * alike. OTel/ingest/trace correlation land in the observability slice and
 * must not require call-site changes: the scope contract is already here.
 */

import { logger as coreLogger, wireCoreConsoleTransport } from '@primebrick/core';

// The FE runtime owns its logging pipeline: until the OTel ingest slice lands,
// the transport is the environment console floor (owned by core). Wiring at
// this module's load means every importer — browser, SSR or playwright — gets
// formatted output instead of a pre-wire buffer black hole. The OTel slice
// replaces this single wiring point; call sites never change.
wireCoreConsoleTransport();

export interface ScopedLogger {
  debug: (msg: string, ...rest: unknown[]) => void;
  info: (msg: string, ...rest: unknown[]) => void;
  warn: (msg: string, ...rest: unknown[]) => void;
  error: (msg: string, ...rest: unknown[]) => void;
}

export function createLogger(scope: string): ScopedLogger {
  const prefix = `[${scope}]`;
  const scoped = (msg: string): string => (msg.startsWith('[') ? msg : `${prefix} ${msg}`);
  return {
    debug: (msg, meta) => coreLogger.debug(scoped(msg), meta),
    info: (msg, meta) => coreLogger.info(scoped(msg), meta),
    warn: (msg, meta) => coreLogger.warn(scoped(msg), meta),
    error: (msg, meta) => coreLogger.error(scoped(msg), meta),
  };
}
