import type { McpConfig } from '../config.js';
import { diagnostic, errorKind } from '../shared/diagnostics.js';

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

/** The authorization service could not determine whether a token is valid. The request must still be refused. */
export class IntrospectionUnavailableError extends Error {
  constructor(
    readonly reason: string,
    readonly retryable = false,
  ) {
    super('Token verification is temporarily unavailable.');
    this.name = 'IntrospectionUnavailableError';
  }
}

type IdClient = { getRequestHeaders(url?: string): Promise<Headers | Record<string, string>> };

export interface IntrospectionOptions {
  /** Leaves time within the 60-second resource request and the 30-second authorization service limit. */
  attemptTimeoutMs?: number;
  totalTimeoutMs?: number;
  retryDelayMs?: number;
  loadClient?: () => Promise<IdClient>;
}

function parseResult(value: unknown): IntrospectionResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new IntrospectionUnavailableError('invalid_response');
  const result = value as Record<string, unknown>;
  if (result.active === false) return { active: false };
  if (result.active !== true) throw new IntrospectionUnavailableError('invalid_response');
  for (const key of ['grantId', 'memberUid', 'clientId', 'resource']) {
    if (result[key] !== undefined && typeof result[key] !== 'string') throw new IntrospectionUnavailableError('invalid_response');
  }
  if (result.scopes !== undefined && (!Array.isArray(result.scopes) || !result.scopes.every((scope) => typeof scope === 'string'))) {
    throw new IntrospectionUnavailableError('invalid_response');
  }
  if (result.exp !== undefined && (typeof result.exp !== 'number' || !Number.isFinite(result.exp))) {
    throw new IntrospectionUnavailableError('invalid_response');
  }
  if (typeof result.resource === 'string') {
    try {
      new URL(result.resource);
    } catch {
      throw new IntrospectionUnavailableError('invalid_response');
    }
  }
  return result as unknown as IntrospectionResult;
}

/**
 * Asks the authorization service about a token on every MCP request, so a revoked connection or a
 * flipped kill switch takes effect immediately. The call carries a Google identity token for this
 * service's runtime account; emulator runs use a shared secret instead.
 */
export function createIntrospector(config: McpConfig, fetchImpl: typeof fetch = fetch, options: IntrospectionOptions = {}): Introspector {
  const attemptTimeoutMs = options.attemptTimeoutMs ?? 15_000;
  const totalTimeoutMs = options.totalTimeoutMs ?? 25_000;
  const retryDelayMs = options.retryDelayMs ?? 250;
  let clientPromise: Promise<IdClient> | null = null;

  function getClient(): Promise<IdClient> {
    if (!clientPromise) {
      const begin = performance.now();
      const loading = (async () => {
        if (options.loadClient) return options.loadClient();
        const { GoogleAuth } = await import('google-auth-library');
        return (await new GoogleAuth().getIdTokenClient(config.issuer)) as IdClient;
      })();
      clientPromise = loading;
      loading.then(
        () => diagnostic('introspection_client_initialized', { durationMs: Math.round(performance.now() - begin) }),
        (error: unknown) => {
          if (clientPromise === loading) clientPromise = null;
          diagnostic('introspection_client_initialization_failed', { error: errorKind(error) }, 'WARNING');
        },
      );
    }
    return clientPromise;
  }

  async function serviceHeaders(): Promise<Record<string, string>> {
    if (config.serviceAuthMode === 'local') return { 'x-mcp-introspection-secret': config.localIntrospectionSecret ?? '' };
    const client = await getClient();
    const headers = await client.getRequestHeaders(config.issuer);
    const authorization = headers instanceof Headers ? headers.get('authorization') : headers.Authorization ?? headers.authorization;
    return authorization ? { authorization } : {};
  }

  async function attempt(token: string, timeoutMs: number): Promise<IntrospectionResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new IntrospectionUnavailableError('timeout', true);
        controller.abort(error);
        reject(error);
      }, timeoutMs);
    });
    const work = (async () => {
      const headers = await serviceHeaders();
      if (controller.signal.aborted) throw new IntrospectionUnavailableError('timeout', true);
      const response = await fetchImpl(`${config.issuer}/introspect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ token }),
        signal: controller.signal,
        redirect: 'error',
      });
      if (!response.ok) {
        let disabled = false;
        if (response.status === 503) {
          try {
            const body = (await response.json()) as { connectorDisabled?: unknown };
            disabled = body?.connectorDisabled === true;
          } catch {
            // An unreadable error body is still a service failure.
          }
        } else {
          await response.body?.cancel().catch(() => undefined);
        }
        if (disabled) throw new IntrospectionUnavailableError('connector_disabled');
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        throw new IntrospectionUnavailableError(`http_${response.status}`, retryable);
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw new IntrospectionUnavailableError('timeout', true);
        if (error instanceof SyntaxError) throw new IntrospectionUnavailableError('invalid_response');
        throw error;
      }
      return parseResult(body);
    })();
    try {
      return await Promise.race([work, timeout]);
    } catch (error) {
      if (error instanceof IntrospectionUnavailableError) throw error;
      const kind = errorKind(error);
      throw new IntrospectionUnavailableError(kind === 'timeout' ? 'timeout' : 'network_or_initialization', true);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return async (token) => {
    const begin = performance.now();
    for (let number = 1; ; number += 1) {
      const remaining = totalTimeoutMs - (performance.now() - begin);
      const attemptStart = performance.now();
      try {
        const result = await attempt(token, Math.max(1, Math.min(attemptTimeoutMs, remaining)));
        const durationMs = Math.round(performance.now() - begin);
        if (number > 1 || durationMs >= 2000) {
          diagnostic('introspection_completed', { attempts: number, durationMs, active: result.active });
        }
        return result;
      } catch (error) {
        const failure = error instanceof IntrospectionUnavailableError ? error : new IntrospectionUnavailableError('unexpected');
        const left = totalTimeoutMs - (performance.now() - begin);
        const retry = number < 2 && failure.retryable && left > retryDelayMs;
        diagnostic(
          'introspection_failed',
          {
            attempt: number,
            reason: failure.reason,
            durationMs: Math.round(performance.now() - attemptStart),
            retry,
          },
          'WARNING',
        );
        if (!retry) throw failure;
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  };
}
