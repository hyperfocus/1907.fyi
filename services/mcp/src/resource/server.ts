import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  bearerAuthChallengeResponse,
  createMcpHandler,
  OAuthError,
  OAuthErrorCode,
  verifyBearerToken,
  type AuthInfo,
} from '@modelcontextprotocol/server';
import express, { type NextFunction, type Request, type Response } from 'express';
import { supportedScopes, type McpConfig } from '../config.js';
import { sendHealth } from '../shared/health.js';
import { clientIp, hostGuard, securityHeaders } from '../shared/http.js';
import { RateLimiter } from '../shared/rate-limit.js';
import type { ToolContext } from './calendar.js';
import { IntrospectionUnavailableError, type Introspector } from './introspection.js';
import type { McpPrincipal, SessionProvider } from './session.js';
import { buildMcpServer } from './tools.js';

export interface ResourceAppOptions {
  config: McpConfig;
  introspect: Introspector;
  sessions: SessionProvider;
  /** Browser origins allowed to call /mcp. Server-to-server calls send no Origin. */
  allowedOrigins?: string[];
}

function principalOf(info: AuthInfo): McpPrincipal | null {
  const memberUid = info.extra?.memberUid;
  const grantId = info.extra?.grantId;
  if (typeof memberUid !== 'string' || typeof grantId !== 'string') return null;
  return { memberUid, grantId, scopes: info.scopes };
}

async function writeWebResponse(res: Response, response: globalThis.Response): Promise<void> {
  res.status(response.status);
  response.headers.forEach((value, key) => res.setHeader(key, value));
  res.send(await response.text());
}

export function createResourceApp({ config, introspect, sessions, allowedOrigins = ['https://chatgpt.com'] }: ResourceAppOptions) {
  const resourceUrl = new URL(config.resource);
  const metadataUrl = `${resourceUrl.origin}/.well-known/oauth-protected-resource`;

  const ipLimiter = new RateLimiter(120, 60_000);
  const grantLimiter = new RateLimiter(60, 60_000);

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(hostGuard([resourceUrl.host]));

  // Cloud Run does not forward `/healthz` to the container. `/health` is the reachable diagnostic.
  app.get('/health', sendHealth);
  app.get('/healthz', sendHealth);

  const metadata = (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      resource: config.resource,
      authorization_servers: [config.issuer],
      scopes_supported: [...supportedScopes],
      bearer_methods_supported: ['header'],
      resource_name: '1907.fyi calendar and volunteers',
      resource_documentation: `${config.siteOrigin}/account/connected-apps/`,
    });
  };
  app.get('/.well-known/oauth-protected-resource', metadata);
  app.get(`/.well-known/oauth-protected-resource${resourceUrl.pathname}`, metadata);

  const verifier = {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const result = await introspect(token);
      if (!result.active || !result.memberUid || !result.grantId || !result.exp) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'The token is not active. Reconnect 1907.fyi.');
      }
      return {
        token,
        clientId: result.clientId ?? '',
        scopes: result.scopes ?? [],
        expiresAt: result.exp,
        resource: result.resource ? new URL(result.resource) : undefined,
        extra: { memberUid: result.memberUid, grantId: result.grantId },
      };
    },
  };

  const guard = async (req: Request, res: Response, next: NextFunction) => {
    if (config.killSwitch) {
      res.status(503).json({ error: 'temporarily_unavailable', error_description: 'The 1907.fyi connector is turned off.' });
      return;
    }
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.includes(origin)) {
      res.status(403).json({ error: 'origin_not_allowed' });
      return;
    }
    if (!ipLimiter.take(clientIp(req))) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    let authInfo: AuthInfo;
    const started = Date.now();
    try {
      authInfo = await verifyBearerToken(req.headers.authorization, {
        verifier,
        expectedResource: resourceUrl,
        resourceMetadataUrl: metadataUrl,
      });
    } catch (error) {
      // Only a judged token failure is an authentication challenge. A timeout, 5xx or network error
      // while asking mcp-auth is not evidence that the member needs to sign in again.
      if (error instanceof OAuthError) {
        console.log(JSON.stringify({ message: 'mcp auth', outcome: 'challenge', durationMs: Date.now() - started, code: error.code }));
        await writeWebResponse(res, bearerAuthChallengeResponse(error, { resourceMetadataUrl: metadataUrl }));
        return;
      }
      const reason = error instanceof IntrospectionUnavailableError ? error.reason : 'unavailable';
      console.error(
        JSON.stringify({
          message: 'mcp auth',
          outcome: 'unavailable',
          durationMs: Date.now() - started,
          reason,
          detail: error instanceof Error ? error.message : 'token verification failed',
        }),
      );
      res.setHeader('Retry-After', '2');
      res.status(503).json({
        error: 'temporarily_unavailable',
        error_description: 'The 1907.fyi connector could not verify the connection. Retry shortly.',
      });
      return;
    }
    const principal = principalOf(authInfo);
    if (!principal || !grantLimiter.take(principal.grantId)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    (req as Request & { auth?: AuthInfo }).auth = authInfo;
    next();
  };

  const handler = createMcpHandler(
    ({ authInfo }) =>
      buildMcpServer(authInfo, {
        resourceMetadataUrl: metadataUrl,
        async context(info): Promise<ToolContext> {
          const principal = principalOf(info);
          if (!principal) throw new Error('Missing principal');
          return {
            db: await sessions.firestore(principal),
            memberUid: principal.memberUid,
            grantId: principal.grantId,
            scopes: principal.scopes,
            siteOrigin: config.siteOrigin,
            writesEnabled: config.writesEnabled,
          };
        },
        async onPermissionDenied(info) {
          // Drop the cached session so a changed role or kill switch is re-read on the next sign-in.
          const principal = principalOf(info);
          if (principal) await sessions.evict(principal.grantId);
        },
      }),
    { responseMode: 'json' },
  );
  const node = toNodeHandler(handler, { maxRequestBodySize: 256 * 1024 });

  app.all(resourceUrl.pathname, guard, (req, res) => {
    void node(req, res);
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  return app;
}
