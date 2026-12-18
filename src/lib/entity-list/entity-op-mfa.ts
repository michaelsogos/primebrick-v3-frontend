/**
 * entity-op-mfa — the ONE step-up driver for entity ops (host realm).
 *
 * Batch E2: the invoker moved to `@primebrick/ui` and rides the
 * overwrite-immune `hostStepUp` bridge — remote mounts rebind the shared
 * `mfaStepUp` slot per-mount, so entity-op execution must never read it.
 * This module owns the singleton `useMfaStepUp` instance: host-bindings
 * imports it for side effects at boot, `EntityOpConfirmHost` mounts the
 * ONE `<MfaStepUpDialog>` on it, and the bridge binding makes the moved
 * invoker drive the same instance. Pages never mount per-page instances
 * for entity ops.
 */
import { bindHostStepUp } from '@primebrick/ui/bridges';
import { useMfaStepUp } from '$lib/composables/useMfaStepUp.svelte';

export const entityOpMfa = useMfaStepUp();

bindHostStepUp((requestFn, context) => entityOpMfa.executeWithToken(requestFn, context));
