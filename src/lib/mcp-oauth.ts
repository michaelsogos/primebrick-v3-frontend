/**
 * MCP OAuth client helpers — server-side transactional consent flow.
 * The consent screen receives only the opaque transaction id plus display
 * metadata; redirect URI, client state and PKCE challenge never enter the FE.
 */

/** Parameters passed from BE → FE consent screen via query string. */
export interface McpConsentParams {
  transaction_id: string;
  mcp_client_name: string;
  scope: string;
}

/** Scope metadata for display in the consent UI. */
export interface ScopeInfo {
  name: string;
  description: string;
}

/** Human-readable descriptions for known OAuth scopes. */
const SCOPE_DESCRIPTIONS: Record<string, string> = {
  'mcp:tools': 'Access MCP tools (list entities, CRUD operations, service management)',
  openid: 'Verify your identity',
  profile: 'Read your profile information',
  email: 'Read your email address',
};

/**
 * Parse consent parameters from the current URL query string.
 * Returns null if required parameters are missing.
 */
export function parseConsentParams(searchParams: URLSearchParams): McpConsentParams | null {
  const transaction_id = searchParams.get('transaction_id');
  const mcp_client_name = searchParams.get('mcp_client_name');
  const scope = searchParams.get('scope');

  if (!transaction_id || !mcp_client_name || !scope) {
    return null;
  }

  return { transaction_id, mcp_client_name, scope };
}

/** Parse the scope string into individual scope info objects for display. */
export function parseScopes(scopeString: string): ScopeInfo[] {
  return scopeString
    .split(' ')
    .filter((s) => s.length > 0)
    .map((name) => ({
      name,
      description: SCOPE_DESCRIPTIONS[name] ?? `Access: ${name}`,
    }));
}

/** Continue an approved server-side transaction at the BE authorize endpoint. */
export function buildAuthorizeContinuationUrl(transactionId: string, beBaseUrl: string): string {
  const url = new URL('/mcp/oauth/authorize', beBaseUrl);
  url.searchParams.set('transaction_id', transactionId);
  return url.toString();
}
