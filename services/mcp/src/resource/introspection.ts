import type { McpConfig } from '../config.js';

export interface IntrospectionResult {
  active: boolean;
  grantId?: string;
  memberUid?: string;
  clientId?: string;
  scopes?: string[];
  resource?: string;
  exp?: number;
}

export type Introspector = (token: string) => Promise<IntrospectionResult>;

/**
 * Asks the authorization service about a token on every MCP request, so a revoked connection or a
 * flipped kill switch takes effect immediately. The call carries a Google identity token for this
 * service's runtime account; emulator runs use a shared secret instead.
 */
export function createIntrospector(config: McpConfig, fetchImpl: typeof fetch = fetch): Introspector {
  let idTokenClient: { getRequestHeaders(url?: string): Promise<Headers | Record<string, string>> } | null = null;

  async function serviceHeaders(): Promise<Record<string, string>> {
    if (config.serviceAuthMode === 'local') return { 'x-mcp-introspection-secret': config.localIntrospectionSecret ?? '' };
    if (!idTokenClient) {
      const { GoogleAuth } = await import('google-auth-library');
      idTokenClient = (await new GoogleAuth().getIdTokenClient(config.issuer)) as never;
    }
    const headers = await idTokenClient!.getRequestHeaders(config.issuer);
    const authorization = headers instanceof Headers ? headers.get('authorization') : headers.Authorization ?? headers.authorization;
    return authorization ? { authorization } : {};
  }

  return async (token) => {
    const response = await fetchImpl(`${config.issuer}/introspect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(await serviceHeaders()) },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Introspection failed with ${response.status}`);
    return (await response.json()) as IntrospectionResult;
  };
}
