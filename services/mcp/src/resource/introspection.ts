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

export type IntrospectionFailureReason = 'timeout' | 'network' | 'http' | 'invalid_response';

/** The authorization service could not say whether the token is valid. The token itself was not judged. */
export class IntrospectionUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: IntrospectionFailureReason,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'IntrospectionUnavailableError';
  }
}

export interface IntrospectorOptions {
  timeoutMs?: number;
  attempts?: number;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Covers a measured Cloud Run cold start of mcp-auth, which stays under that service's 30s request timeout. */
export const INTROSPECTION_TIMEOUT_MS = 15_000;
const DEFAULT_ATTEMPTS = 2;
const DEFAULT_RETRY_DELAY_MS = 200;

function logIntrospection(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ message: 'mcp introspection', ...fields }));
}

function failureReason(error: unknown): IntrospectionFailureReason {
  if (error instanceof IntrospectionUnavailableError) return error.reason;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'timeout';
  return 'network';
}

function invalidResponse(status?: number): never {
  throw new IntrospectionUnavailableError('Introspection returned a response that could not be used.', 'invalid_response', status);
}

function requiredClaim(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * RFC 7662 requires a boolean `active` field. An active token also needs the claims `/mcp` uses to
 * authorize the member. A missing or malformed field is not a verdict that the token is inactive.
 */
export function parseIntrospectionResult(value: unknown, status?: number): IntrospectionResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalidResponse(status);
  const record = value as Record<string, unknown>;
  if (record.active === false) return { active: false };
  if (record.active !== true) invalidResponse(status);
  if (!requiredClaim(record.grantId) || !requiredClaim(record.memberUid)) invalidResponse(status);
  if (typeof record.exp !== 'number' || !Number.isFinite(record.exp)) invalidResponse(status);

  const result: IntrospectionResult = {
    active: true,
    grantId: record.grantId,
    memberUid: record.memberUid,
    exp: record.exp,
  };
  if (record.clientId !== undefined) {
    if (typeof record.clientId !== 'string') invalidResponse(status);
    result.clientId = record.clientId;
  }
  if (record.scopes !== undefined) {
    if (!Array.isArray(record.scopes) || !record.scopes.every((scope) => typeof scope === 'string')) invalidResponse(status);
    result.scopes = record.scopes;
  }
  if (record.resource !== undefined) {
    if (typeof record.resource !== 'string') invalidResponse(status);
    try {
      new URL(record.resource);
    } catch {
      invalidResponse(status);
    }
    result.resource = record.resource;
  }
  return result;
}

/**
 * Asks the authorization service about a token on every MCP request, so a revoked connection or a
 * flipped kill switch takes effect immediately. The call carries a Google identity token for this
 * service's runtime account; emulator runs use a shared secret instead.
 *
 * HTTP errors from `/introspect` are not treated as an inactive user token. RFC 7662 reports an
 * unknown or expired token as HTTP 200 with `active: false`.
 */
export function createIntrospector(
  config: McpConfig,
  fetchImpl: typeof fetch = fetch,
  options: IntrospectorOptions = {},
): Introspector {
  const timeoutMs = options.timeoutMs ?? INTROSPECTION_TIMEOUT_MS;
  const attempts = options.attempts ?? DEFAULT_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  let idTokenClient: Promise<{ getRequestHeaders(url?: string): Promise<Headers | Record<string, string>> }> | null = null;

  async function serviceHeaders(): Promise<Record<string, string>> {
    if (config.serviceAuthMode === 'local') return { 'x-mcp-introspection-secret': config.localIntrospectionSecret ?? '' };
    if (!idTokenClient) {
      idTokenClient = (async () => {
        const { GoogleAuth } = await import('google-auth-library');
        return (await new GoogleAuth().getIdTokenClient(config.issuer)) as {
          getRequestHeaders(url?: string): Promise<Headers | Record<string, string>>;
        };
      })();
    }
    try {
      const headers = await (await idTokenClient).getRequestHeaders(config.issuer);
      const authorization = headers instanceof Headers ? headers.get('authorization') : headers.Authorization ?? headers.authorization;
      return authorization ? { authorization } : {};
    } catch (error) {
      idTokenClient = null;
      throw new IntrospectionUnavailableError(
        error instanceof Error ? error.message : 'The service identity token could not be created.',
        'network',
      );
    }
  }

  async function introspectOnce(token: string): Promise<IntrospectionResult> {
    let response: Response;
    try {
      response = await fetchImpl(`${config.issuer}/introspect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(await serviceHeaders()) },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new IntrospectionUnavailableError(
        error instanceof Error ? error.message : 'Introspection request failed.',
        failureReason(error),
      );
    }
    if (!response.ok) {
      throw new IntrospectionUnavailableError(`Introspection failed with ${response.status}`, 'http', response.status);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new IntrospectionUnavailableError('Introspection returned a response that was not JSON.', 'invalid_response', response.status);
    }
    return parseIntrospectionResult(body, response.status);
  }

  return async (token) => {
    let lastError: IntrospectionUnavailableError | undefined;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const started = Date.now();
      try {
        const result = await introspectOnce(token);
        logIntrospection({
          outcome: result.active ? 'active' : 'inactive',
          durationMs: Date.now() - started,
          attempt,
        });
        return result;
      } catch (error) {
        lastError =
          error instanceof IntrospectionUnavailableError
            ? error
            : new IntrospectionUnavailableError(error instanceof Error ? error.message : 'Introspection failed.', failureReason(error));
        logIntrospection({
          outcome: 'unavailable',
          durationMs: Date.now() - started,
          attempt,
          reason: lastError.reason,
          status: lastError.status ?? null,
        });
        if (attempt < attempts) await sleep(retryDelayMs);
      }
    }
    throw lastError ?? new IntrospectionUnavailableError('Introspection failed.', 'network');
  };
}
