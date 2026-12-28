import { z } from 'zod';

/** The fields of a client ID metadata document that the authorization service relies on. */
const clientDocumentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string()).min(1).max(20),
  token_endpoint_auth_method: z.string().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).max(20).optional(),
  grant_types: z.unknown().optional(),
});

/**
 * MCP SEP-3149: the plural field lists every method the client can use, and the client picks from the
 * intersection with this server's `token_endpoint_auth_methods_supported` (only `none`). The legacy
 * singular field is a preference, so ChatGPT's `private_key_jwt` preference still allows `none`.
 */
export function clientSupportsPublicAuth(document: { token_endpoint_auth_method?: string; token_endpoint_auth_methods_supported?: string[] }): boolean {
  if (document.token_endpoint_auth_methods_supported) return document.token_endpoint_auth_methods_supported.includes('none');
  return (document.token_endpoint_auth_method ?? 'none') === 'none';
}

export interface ResolvedClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  supportsRefresh?: boolean;
}

export type ClientFetcher = (url: string) => Promise<unknown>;

const MAX_DOCUMENT_BYTES = 64 * 1024;

/** Fetches a document with no redirects, a short timeout and a size cap. */
export const fetchClientDocument: ClientFetcher = async (url) => {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Client document returned ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_DOCUMENT_BYTES) throw new Error('Client document is too large');
  return JSON.parse(text);
};

export class ClientResolutionError extends Error {}

/**
 * Resolves only allowlisted client ids. Dynamic client registration is not offered, so an unknown
 * client can never start an authorization.
 */
export class ClientResolver {
  private readonly cache = new Map<string, { client: ResolvedClient; fetchedAt: number }>();
  private readonly pending = new Map<string, Promise<ResolvedClient>>();

  constructor(
    private readonly options: {
      allowedClientIds: string[];
      allowedRedirectUris: string[];
      fetcher?: ClientFetcher;
      localDocuments?: Record<string, unknown> | null;
      cacheMs?: number;
      now?: () => number;
    },
  ) {}

  async resolve(clientId: string): Promise<ResolvedClient> {
    if (!this.options.allowedClientIds.includes(clientId)) {
      throw new ClientResolutionError('This client is not allowed to connect to 1907.fyi.');
    }
    const now = (this.options.now ?? Date.now)();
    const cached = this.cache.get(clientId);
    if (cached && now - cached.fetchedAt < (this.options.cacheMs ?? 3600_000)) return cached.client;

    const existing = this.pending.get(clientId);
    if (existing) return existing;
    const loading = this.load(clientId, now).finally(() => {
      this.pending.delete(clientId);
    });
    this.pending.set(clientId, loading);
    return loading;
  }

  private async load(clientId: string, now: number): Promise<ResolvedClient> {
    let raw: unknown;
    const local = this.options.localDocuments?.[clientId];
    try {
      raw = local ?? (await (this.options.fetcher ?? fetchClientDocument)(clientId));
    } catch {
      throw new ClientResolutionError('The client metadata document could not be loaded.');
    }
    const parsed = clientDocumentSchema.safeParse(raw);
    if (!parsed.success || parsed.data.client_id !== clientId) {
      throw new ClientResolutionError('The client metadata document is not valid.');
    }
    if (!clientSupportsPublicAuth(parsed.data)) throw new ClientResolutionError('Only public clients using PKCE are supported.');

    const client: ResolvedClient = {
      clientId,
      clientName: parsed.data.client_name?.trim() || new URL(clientId).hostname,
      redirectUris: parsed.data.redirect_uris.filter((uri) => this.options.allowedRedirectUris.includes(uri)),
      supportsRefresh: Array.isArray(parsed.data.grant_types) && parsed.data.grant_types.includes('refresh_token'),
    };
    this.cache.set(clientId, { client, fetchedAt: now });
    return client;
  }
}
