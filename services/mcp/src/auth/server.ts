import express, { type NextFunction, type Request, type Response } from 'express';
import type { McpConfig } from '../config.js';
import { sendHealth } from '../shared/health.js';
import { bearerToken, clientIp, hostGuard, securityHeaders } from '../shared/http.js';
import { RateLimiter } from '../shared/rate-limit.js';
import { OAuthError, type OAuthService } from './oauth.js';
import { authorizeServiceCaller, type ServiceTokenVerifier } from './service-auth.js';

function stringRecord(input: unknown): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  if (!input || typeof input !== 'object') return out;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

function sendOAuthError(res: Response, error: unknown): void {
  if (error instanceof OAuthError) {
    if (error.status === 401 && error.code === 'invalid_client') res.setHeader('WWW-Authenticate', 'Bearer');
    res.status(error.status).json({ error: error.code, error_description: error.message });
    return;
  }
  console.error('mcp-auth error', error instanceof Error ? error.message : error);
  res.status(500).json({ error: 'server_error', error_description: 'Something went wrong.' });
}

function plainError(res: Response, status: number, message: string): void {
  res.status(status).type('text/plain; charset=utf-8').send(`1907.fyi connection error: ${message}`);
}

export interface AuthAppOptions {
  config: McpConfig;
  oauth: OAuthService;
  verifyServiceToken?: ServiceTokenVerifier;
}

export function createAuthApp({ config, oauth, verifyServiceToken }: AuthAppOptions) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use(securityHeaders);
  app.use(hostGuard([new URL(config.issuer).host]));

  const ipLimiter = new RateLimiter(60, 60_000);
  const tokenLimiter = new RateLimiter(30, 60_000);
  const limit = (limiter: RateLimiter) => (req: Request, res: Response, next: NextFunction) => {
    if (!limiter.take(clientIp(req))) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'rate_limited', error_description: 'Too many requests. Try again in a minute.' });
      return;
    }
    next();
  };

  app.get('/health', sendHealth);
  app.get('/healthz', sendHealth);

  app.get('/.well-known/oauth-authorization-server', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(oauth.metadata());
  });

  app.get('/authorize', limit(ipLimiter), async (req, res) => {
    try {
      const outcome = await oauth.authorize(stringRecord(req.query));
      if (outcome.kind === 'redirect') res.redirect(302, outcome.location);
      else plainError(res, outcome.status, outcome.message);
    } catch (error) {
      console.error('authorize failed', error instanceof Error ? error.message : error);
      plainError(res, 500, 'the request could not be started.');
    }
  });

  const form = express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 20 });

  app.post('/token', limit(tokenLimiter), form, async (req, res) => {
    const started = Date.now();
    try {
      res.json(await oauth.token(stringRecord(req.body)));
      console.log(JSON.stringify({ message: 'mcp-auth token', outcome: 'issued', durationMs: Date.now() - started, grantType: req.body?.grant_type ?? null }));
    } catch (error) {
      console.log(
        JSON.stringify({
          message: 'mcp-auth token',
          outcome: 'refused',
          durationMs: Date.now() - started,
          grantType: typeof req.body?.grant_type === 'string' ? req.body.grant_type : null,
          code: error instanceof OAuthError ? error.code : 'server_error',
        }),
      );
      sendOAuthError(res, error);
    }
  });

  app.post('/revoke', limit(tokenLimiter), form, async (req, res) => {
    try {
      await oauth.revoke(stringRecord(req.body));
      res.status(200).end();
    } catch (error) {
      sendOAuthError(res, error);
    }
  });

  app.post('/introspect', express.json({ limit: '4kb' }), async (req, res) => {
    const allowed = await authorizeServiceCaller({
      authorization: req.headers.authorization,
      localSecret: req.header('x-mcp-introspection-secret') ?? undefined,
      config,
      verify: verifyServiceToken,
    });
    if (!allowed) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const started = Date.now();
    try {
      const result = await oauth.introspect(token);
      console.log(JSON.stringify({ message: 'mcp-auth introspect', outcome: result.active ? 'active' : 'inactive', durationMs: Date.now() - started }));
      res.json(result);
    } catch (error) {
      console.error(
        JSON.stringify({
          message: 'mcp-auth introspect',
          outcome: 'unavailable',
          durationMs: Date.now() - started,
          detail: error instanceof Error ? error.message : 'introspect failed',
        }),
      );
      res.status(503).json({ active: false });
    }
  });

  // The website's consent and connected-apps pages. Members authenticate with their Firebase ID token.
  const api = express.Router();
  api.use((req, res, next) => {
    res.setHeader('Vary', 'Origin');
    if (req.headers.origin === config.siteOrigin) {
      res.setHeader('Access-Control-Allow-Origin', config.siteOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    } else if (req.headers.origin) {
      res.status(403).json({ error: 'origin_not_allowed' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  api.use(limit(ipLimiter));
  api.use(express.json({ limit: '8kb' }));
  const member = (req: Request) => {
    const token = bearerToken(req);
    if (!token) throw new OAuthError('access_denied', 'Sign in to 1907.fyi first.', 401);
    return token;
  };
  const requestId = (req: Request) => {
    const value = req.body?.request;
    if (typeof value !== 'string' || !/^mcpreq_[A-Za-z0-9_-]{43}$/.test(value)) {
      throw new OAuthError('invalid_request', 'This connection link is not valid. Start again from ChatGPT.');
    }
    return value;
  };

  api.post('/requests/describe', async (req, res) => {
    try {
      res.json(await oauth.describeRequest(requestId(req), member(req)));
    } catch (error) {
      sendOAuthError(res, error);
    }
  });

  api.post('/requests/decide', async (req, res) => {
    try {
      const scopes = Array.isArray(req.body?.scopes) ? req.body.scopes.filter((s: unknown) => typeof s === 'string') : undefined;
      const redirect = await oauth.decide(requestId(req), member(req), { approve: req.body?.approve === true, scopes });
      res.json({ redirect });
    } catch (error) {
      sendOAuthError(res, error);
    }
  });

  api.post('/grants/list', async (req, res) => {
    try {
      res.json(await oauth.listGrants(member(req), req.body?.all === true));
    } catch (error) {
      sendOAuthError(res, error);
    }
  });

  api.post('/grants/revoke', async (req, res) => {
    try {
      const grantId = typeof req.body?.grantId === 'string' ? req.body.grantId : '';
      await oauth.revokeGrant(member(req), grantId);
      res.json({ ok: true });
    } catch (error) {
      sendOAuthError(res, error);
    }
  });

  app.use('/api', api);
  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  return app;
}
