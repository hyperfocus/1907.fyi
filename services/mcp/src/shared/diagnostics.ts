import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

type Value = string | number | boolean | null;
type Fields = Record<string, Value>;

const started = performance.now();

/** Only fixed event names and allowlisted fields are written. Never pass credentials, bodies or error messages. */
export function diagnostic(event: string, fields: Fields = {}, severity: 'INFO' | 'WARNING' | 'ERROR' = 'INFO'): void {
  console.log(
    JSON.stringify({
      severity,
      message: event,
      event,
      service: process.env.MCP_ROLE === 'auth' || process.env.MCP_ROLE === 'resource' ? process.env.MCP_ROLE : null,
      revision: process.env.K_REVISION?.trim() || null,
      uptimeMs: Math.round(performance.now() - started),
      ...fields,
    }),
  );
}

/** Classify an error without recording its message, which may contain credentials or personal data. */
export function errorKind(error: unknown): string {
  if (error && typeof error === 'object') {
    const name = (error as { name?: unknown }).name;
    if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 16) return `grpc_${code}`;
    if (typeof code === 'string' && ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(code)) {
      return 'network';
    }
  }
  return 'unexpected';
}

const ROUTES = new Set([
  '/mcp',
  '/health',
  '/healthz',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/authorize',
  '/token',
  '/revoke',
  '/introspect',
  '/api/requests/describe',
  '/api/requests/decide',
  '/api/grants/list',
  '/api/grants/revoke',
]);

/** Logs each completed request using fixed route names, without query strings, headers or bodies. */
export function requestDiagnostics(service: 'auth' | 'resource') {
  let first = true;
  return (req: Request, res: Response, next: NextFunction): void => {
    const begin = performance.now();
    const firstRequest = first;
    first = false;
    const requestId = randomUUID();
    const trace = /^([0-9a-f]{32})(?:\/|$)/i.exec(String(req.headers['x-cloud-trace-context'] ?? ''))?.[1];
    const project = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID;
    const fields: Fields = { requestId };
    if (trace && project && /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project)) {
      fields['logging.googleapis.com/trace'] = `projects/${project}/traces/${trace}`;
    }
    res.locals.diagnostic = fields;
    const route = ROUTES.has(req.path) ? req.path : 'other';
    const method = ['GET', 'POST', 'OPTIONS', 'HEAD', 'DELETE'].includes(req.method) ? req.method : 'other';
    let logged = false;
    const finish = (aborted: boolean) => {
      if (logged) return;
      logged = true;
      if ((route === '/health' || route === '/healthz') && !firstRequest && res.statusCode < 400 && !aborted) return;
      const grantType = route === '/token' ? req.body?.grant_type : undefined;
      diagnostic(
        'mcp_request',
        {
          ...fields,
          service,
          method,
          route,
          status: res.statusCode,
          durationMs: Math.round(performance.now() - begin),
          firstRequest,
          aborted,
          ...(route === '/token'
            ? { grantType: grantType === 'authorization_code' || grantType === 'refresh_token' ? grantType : 'other' }
            : {}),
        },
        res.statusCode >= 500 ? 'ERROR' : res.statusCode >= 400 ? 'WARNING' : 'INFO',
      );
    };
    res.once('finish', () => finish(false));
    res.once('close', () => finish(!res.writableFinished));
    next();
  };
}

export function annotate(res: Response, fields: Fields): void {
  const current = res.locals.diagnostic as Fields | undefined;
  if (current) Object.assign(current, fields);
}
