import { SvelteDate } from 'svelte/reactivity';
import { apiFetch } from '$lib/api';
import { pushNotification } from '$lib/errors/app-errors';
import type { EntityMeta } from '$lib/entity-list/types';
import type { DeepReadonly } from '@primebrick/ui';
import { extJsonParse, extJsonStringify } from '$lib/api-ext';
import { toDisplayString } from '@primebrick/ui';
import { createLogger } from '$lib/observability/logger';

const logger = createLogger('useEntityMetadata.svelte');

/** @deprecated use `EntityMeta` from `$lib/entity-list/types` — kept as an
 *  alias during the canonical-schema migration. */
export type EntityMetadata = EntityMeta;

export interface UseEntityMetadataOptions {
  endpoint: string;
  entityName: string;
}

export function useEntityMetadata(options: UseEntityMetadataOptions) {
  const { endpoint, entityName } = options;

  const _state = $state({
    meta: null as EntityMeta | null,
    loading: true,
    error: null as string | null,
  });

  async function loadMetadata() {
    _state.loading = true;
    _state.error = null;

    try {
      const res = await apiFetch(endpoint);
      if (res.ok) {
        const data = await res.text().then((t) => extJsonParse<EntityMeta>(t));

        // Code Guardrail: Check if metadata becomes null after loading
        if (!data || !data.columns || data.columns.length === 0) {
          logger.error('[METADATA PARSING ERROR] Metadata loaded but columns is null or empty:', {
            endpoint,
            entity: entityName,
            response: data,
            timestamp: new SvelteDate().toISOString()
          });

          // RFC ERROR TOAST - Metadata parsing error
          pushNotification({
            impact: 'HIGH',
            message: 'Metadata parsing error: columns is null or empty',
            scope: `Endpoint: ${endpoint}, Entity: ${entityName}`,
            detail: extJsonStringify(data, 2),
            tags: [{ label: 'METADATA', tone: 'danger' }],
            toast: true
          });

          _state.meta = data; // Still set meta even if empty
        } else {
          _state.meta = data;
        }
      } else {
        // Code Guardrail: Metadata endpoint error
        logger.error('[METADATA ENDPOINT ERROR] Failed to load metadata:', {
          endpoint,
          entity: entityName,
          status: res.status,
          statusText: res.statusText,
          timestamp: new SvelteDate().toISOString()
        });

        // RFC ERROR TOAST - Metadata endpoint error
        pushNotification({
          impact: 'HIGH',
          message: `Failed to load metadata: ${res.status} ${res.statusText}`,
          scope: `Endpoint: ${endpoint}, Entity: ${entityName}`,
          tags: [{ label: 'METADATA', tone: 'danger' }],
          toast: true
        });

        _state.error = `Failed to load metadata: ${res.status} ${res.statusText}`;
      }
    } catch (err) {
      // Code Guardrail: Network/other error
      logger.error('[METADATA NETWORK ERROR] Failed to load entity metadata:', {
        endpoint,
        entity: entityName,
        error: err instanceof Error ? err.message : toDisplayString(err),
        timestamp: new SvelteDate().toISOString()
      });

      // RFC ERROR TOAST - Network error
      pushNotification({
        impact: 'HIGH',
        message: `Network error: ${err instanceof Error ? err.message : toDisplayString(err)}`,
        scope: `Endpoint: ${endpoint}, Entity: ${entityName}`,
        tags: [{ label: 'METADATA', tone: 'danger' }],
        toast: true
      });

      _state.error = err instanceof Error ? err.message : toDisplayString(err);
    } finally {
      _state.loading = false;
    }
  }

  return {
    get state(): DeepReadonly<typeof _state> { return _state as DeepReadonly<typeof _state>; },
    loadMetadata
  };
}
