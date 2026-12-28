import type { App } from 'firebase-admin/app';
import type { Firestore } from 'firebase/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientResolver } from './auth/cimd.js';
import { FirebaseMemberVerifier, MemberVerificationError, MemberVerificationUnavailableError } from './auth/member.js';
import { OAuthService, type TokenSuccess } from './auth/oauth.js';
import { createAuthApp } from './auth/server.js';
import { authorizeServiceCaller } from './auth/service-auth.js';
import { listen, send } from './http-testing.js';
import { createIntrospector, IntrospectionUnavailableError, type IntrospectionOptions } from './resource/introspection.js';
import { createResourceApp } from './resource/server.js';
import type { SessionProvider } from './resource/session.js';
import { authorizeQuery, CHATGPT_CLIENT, CHATGPT_REDIRECT, oauthHarness, pkcePair, requestIdFrom, testConfig } from './testing.js';

vi.mock('firebase-admin/auth', async (original) => {
  const actual = await original<typeof import('firebase-admin/auth')>();
  return {
    ...actual,
    getAuth: (app: App) => {
      const custom = (app as unknown as { testAuth?: unknown }).testAuth;
      return custom ?? actual.getAuth(app);
    },
  };
});

let closers: Array<() => Promise<void>> = [];
let logs: string[] = [];

beforeEach(() => {
  logs = [];
  const capture = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
});

afterEach(async () => {
  await Promise.all(closers.map((close) => close()));
  closers = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sessions: SessionProvider = {
  async firestore() {
    return {} as Firestore;
  },
  async evict() {},
};

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function setup(options: { refresh?: boolean } = {}) {
  const authHttp = await listen();
  const resourceHttp = await listen();
  closers.push(authHttp.close, resourceHttp.close);
  const resource = `http://127.0.0.1:${resourceHttp.port}/mcp`;
  const h = oauthHarness({ role: 'resource', resource });
  let fetches = 0;
  const resolver = () =>
    new ClientResolver({
      allowedClientIds: [CHATGPT_CLIENT],
      allowedRedirectUris: [CHATGPT_REDIRECT],
      fetcher: async () => {
        fetches += 1;
        await Promise.resolve();
        return {
          client_id: CHATGPT_CLIENT,
          client_name: 'ChatGPT',
          redirect_uris: [CHATGPT_REDIRECT],
          token_endpoint_auth_method: 'none',
          ...(options.refresh === false ? { grant_types: ['authorization_code'] } : { grant_types: ['authorization_code', 'refresh_token'] }),
        };
      },
      now: h.clock.now,
    });
  let oauth = new OAuthService(h.config, h.store, resolver(), h.members, h.clock.now);
  let delay: Promise<void> | null = null;
  let introspectionCalls = 0;
  let override: (() => Response | Promise<Response>) | null = null;

  const transport: typeof fetch = async (input, init) => {
    introspectionCalls += 1;
    if (delay) {
      await Promise.race([
        delay,
        new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true })),
      ]);
    }
    if (override) return override();
    const response = await send(authHttp.port, {
      method: 'POST',
      path: new URL(String(input)).pathname,
      host: 'auth.example.test',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: String(init?.body ?? ''),
    });
    return new Response(response.text, { status: response.status, headers: { 'content-type': 'application/json' } });
  };

  const mount = (introspection: IntrospectionOptions = {}) => {
    authHttp.use(createAuthApp({ config: h.config, oauth }));
    resourceHttp.use(
      createResourceApp({
        config: h.config,
        introspect: createIntrospector(h.config, transport, { retryDelayMs: 1, ...introspection }),
        sessions,
      }),
    );
  };
  mount();

  const begin = async (scope = 'calendar.read calendar.draft volunteer.read volunteer.draft') => {
    const pair = pkcePair();
    const outcome = await oauth.authorize(authorizeQuery(pair.challenge, { scope, resource }));
    if (outcome.kind !== 'redirect') throw new Error(outcome.message);
    return { ...pair, requestId: requestIdFrom(outcome.location) };
  };

  const approve = async (scope?: string, member = 'admin-token', approved?: string[]): Promise<TokenSuccess> => {
    const request = await begin(scope);
    const redirect = new URL(await oauth.decide(request.requestId, member, { approve: true, scopes: approved }));
    const code = redirect.searchParams.get('code');
    if (!code) throw new Error(`No authorization code: ${redirect.searchParams.get('error')}`);
    return oauth.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: CHATGPT_REDIRECT,
      client_id: CHATGPT_CLIENT,
      code_verifier: request.verifier,
      resource,
    });
  };

  const call = (token?: string) =>
    send(resourceHttp.port, {
      method: 'POST',
      path: '/mcp',
      host: `127.0.0.1:${resourceHttp.port}`,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      }),
    });

  return {
    h,
    authHttp,
    begin,
    approve,
    call,
    get oauth() {
      return oauth;
    },
    get fetches() {
      return fetches;
    },
    get introspectionCalls() {
      return introspectionCalls;
    },
    setDelay(value: Promise<void> | null) {
      delay = value;
    },
    setOverride(value: typeof override) {
      override = value;
    },
    mount,
    restart() {
      oauth = new OAuthService(h.config, h.store, resolver(), h.members, h.clock.now);
      mount();
    },
  };
}

function expectChallenge(response: Awaited<ReturnType<typeof send>>) {
  expect(response.status).toBe(401);
  expect(String(response.headers['www-authenticate'])).toContain('Bearer');
}

function expectUnavailable(response: Awaited<ReturnType<typeof send>>) {
  expect(response.status).toBe(503);
  expect(response.headers['www-authenticate']).toBeUndefined();
  expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.json().error).toBe('temporarily_unavailable');
}

describe('persistent authorization', () => {
  it('shows and issues refresh access when ChatGPT omits offline_access', async () => {
    const s = await setup();
    const request = await s.begin('calendar.read');
    const described = await s.oauth.describeRequest(request.requestId, 'publisher-token');
    expect(described.scopes).toEqual(['calendar.read', 'offline_access']);

    const tokens = await s.approve('calendar.read', 'publisher-token');
    expect(tokens.scope).toBe('calendar.read offline_access');
    expect(tokens.refresh_token).toMatch(/^mcprt_/);
    expect(tokens.expires_in).toBe(900);
  });

  it('preserves role limits and an explicit decision to omit persistent access', async () => {
    const s = await setup();
    const publisher = await s.approve(undefined, 'publisher-token');
    expect(publisher.scope).toBe('calendar.read calendar.draft offline_access');
    const narrowed = await s.approve(undefined, 'publisher-token', ['calendar.read']);
    expect(narrowed.scope).toBe('calendar.read');
    expect(narrowed.refresh_token).toBeUndefined();
  });

  it('does not offer unsolicited refresh tokens to a client that does not support them', async () => {
    const s = await setup({ refresh: false });
    const tokens = await s.approve('calendar.read');
    expect(tokens.scope).toBe('calendar.read');
    expect(tokens.refresh_token).toBeUndefined();
  });

  it('keeps the same authorization across restarts, idle time and refresh, and rejects revoked tokens', async () => {
    const s = await setup();
    const tokens = await s.approve();
    expect((await s.call(tokens.access_token)).status).toBe(200);
    s.restart();
    expect((await s.call(tokens.access_token)).status).toBe(200);
    expect((await s.call(tokens.access_token)).status).toBe(200);

    s.h.clock.advance(16 * 60 * 1000);
    expectChallenge(await s.call(tokens.access_token));
    s.restart();
    const refreshed = await s.oauth.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CHATGPT_CLIENT });
    expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);
    expect((await s.call(refreshed.access_token)).status).toBe(200);

    expectChallenge(await s.call('mcpat_invalid'));
    expectChallenge(await s.call(refreshed.refresh_token));
    expectChallenge(await s.call());

    await s.oauth.revoke({ token: refreshed.refresh_token, client_id: CHATGPT_CLIENT });
    s.restart();
    expectChallenge(await s.call(refreshed.access_token));
    await expect(
      s.oauth.token({ grant_type: 'refresh_token', refresh_token: refreshed.refresh_token, client_id: CHATGPT_CLIENT }),
    ).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('deduplicates concurrent client metadata requests and retries after a failure', async () => {
    const s = await setup();
    await Promise.all([s.begin(), s.begin(), s.begin()]);
    expect(s.fetches).toBe(1);

    let attempts = 0;
    const resolver = new ClientResolver({
      allowedClientIds: [CHATGPT_CLIENT],
      allowedRedirectUris: [CHATGPT_REDIRECT],
      fetcher: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('offline');
        return { client_id: CHATGPT_CLIENT, redirect_uris: [CHATGPT_REDIRECT] };
      },
    });
    const failed = await Promise.allSettled([resolver.resolve(CHATGPT_CLIENT), resolver.resolve(CHATGPT_CLIENT)]);
    expect(failed.every((result) => result.status === 'rejected')).toBe(true);
    expect(attempts).toBe(1);
    await expect(resolver.resolve(CHATGPT_CLIENT)).resolves.toMatchObject({ clientId: CHATGPT_CLIENT });
    expect(attempts).toBe(2);
  });
});

describe('verification during startup and outages', () => {
  it('lets simultaneous requests wait for a cold authorization service and reuse the token', async () => {
    const s = await setup();
    const tokens = await s.approve();
    const gate = deferred();
    s.setDelay(gate.promise);
    const pending = [s.call(tokens.access_token), s.call(tokens.access_token), s.call(tokens.access_token)];
    await vi.waitFor(() => expect(s.introspectionCalls).toBe(3));
    s.setDelay(null);
    gate.resolve();
    for (const response of await Promise.all(pending)) expect(response.status).toBe(200);
    expect((await s.call(tokens.access_token)).status).toBe(200);
    expect(s.introspectionCalls).toBe(4);
  });

  it('returns a retryable 503 without a challenge, then accepts the original token', async () => {
    const s = await setup();
    const tokens = await s.approve();
    s.setOverride(() => new Response('unavailable', { status: 503 }));
    expectUnavailable(await s.call(tokens.access_token));
    expect(s.introspectionCalls).toBe(2);
    s.setOverride(null);
    expect((await s.call(tokens.access_token)).status).toBe(200);
  });

  it('recovers when one introspection attempt fails transiently', async () => {
    const s = await setup();
    const tokens = await s.approve();
    s.setOverride(() => {
      s.setOverride(null);
      throw new TypeError('fetch failed');
    });
    expect((await s.call(tokens.access_token)).status).toBe(200);
    expect(s.introspectionCalls).toBe(2);
  });

  it('fails closed on timeouts, malformed responses and service authentication failures', async () => {
    const s = await setup();
    const tokens = await s.approve();
    s.mount({ attemptTimeoutMs: 20, totalTimeoutMs: 100 });
    s.setDelay(new Promise(() => undefined));
    expectUnavailable(await s.call(tokens.access_token));
    expect(s.introspectionCalls).toBe(2);
    s.setDelay(null);

    s.setOverride(() => Response.json({ active: 'yes' }));
    expectUnavailable(await s.call(tokens.access_token));

    const before = s.introspectionCalls;
    s.setOverride(() => new Response('{}', { status: 401 }));
    expectUnavailable(await s.call(tokens.access_token));
    expect(s.introspectionCalls).toBe(before + 1);
  });

  it('does not retry an inactive token', async () => {
    const s = await setup();
    expectChallenge(await s.call('mcpat_unknown'));
    expect(s.introspectionCalls).toBe(1);
  });

  it('distinguishes a disabled connector and database failure from an invalid token', async () => {
    const s = await setup();
    const tokens = await s.approve();
    s.h.store.control = { enabled: false };
    s.h.clock.advance(20_000);
    expectUnavailable(await s.call(tokens.access_token));
    expect(s.introspectionCalls).toBe(1);

    s.h.store.control = { enabled: true };
    s.h.clock.advance(20_000);
    expect((await s.call(tokens.access_token)).status).toBe(200);

    const secret = `database failed ${tokens.access_token}`;
    const spy = vi.spyOn(s.h.store, 'getToken').mockRejectedValue(new Error(secret));
    expectUnavailable(await s.call(tokens.access_token));
    spy.mockRestore();
    expect((await s.call(tokens.access_token)).status).toBe(200);
    expect(logs.join('\n')).not.toContain(tokens.access_token);
    expect(logs.join('\n')).not.toContain(secret);
  });

  it('shares Google client initialization and retries initialization after failure', async () => {
    const config = testConfig({ role: 'resource', serviceAuthMode: 'oidc' });
    const gate = deferred();
    let loads = 0;
    const loadClient = vi.fn(async () => {
      loads += 1;
      if (loads === 1) throw new Error('initialization failed');
      await gate.promise;
      return { getRequestHeaders: async () => new Headers({ authorization: 'Bearer service-secret' }) };
    });
    const fetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer service-secret');
      return Response.json({ active: false });
    }) as unknown as typeof fetch;

    const first = createIntrospector(config, fetcher, { loadClient, retryDelayMs: 1 });
    const requests = [first('a'), first('b'), first('c')];
    await vi.waitFor(() => expect(loads).toBe(2));
    gate.resolve();
    await Promise.all(requests);
    expect(loads).toBe(2);
    await first('d');
    expect(loads).toBe(2);
    expect(logs.join('\n')).not.toContain('service-secret');
  });

  it('bounds the time spent obtaining service credentials', async () => {
    const config = testConfig({ role: 'resource', serviceAuthMode: 'oidc' });
    const fetcher = vi.fn() as unknown as typeof fetch;
    const introspect = createIntrospector(config, fetcher, {
      loadClient: () => new Promise(() => undefined),
      attemptTimeoutMs: 10,
      totalTimeoutMs: 50,
      retryDelayMs: 1,
    });
    await expect(introspect('mcpat_test')).rejects.toBeInstanceOf(IntrospectionUnavailableError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('authorization service availability and diagnostics', () => {
  it('returns 503 when service certificates are unavailable and 401 for an invalid service caller', async () => {
    const s = await setup();
    const config = { ...s.h.config, serviceAuthMode: 'oidc' as const, resourceServiceAccount: 'resource@example.test' };
    const { ServiceVerificationUnavailableError } = await import('./auth/service-auth.js');
    s.authHttp.use(
      createAuthApp({
        config,
        oauth: s.oauth,
        verifyServiceToken: async (token) => {
          if (token === 'outage') throw new ServiceVerificationUnavailableError();
          return false;
        },
      }),
    );
    const request = (token: string) =>
      send(s.authHttp.port, {
        method: 'POST',
        path: '/introspect',
        host: 'auth.example.test',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ token: 'mcpat_test' }),
      });
    const outage = await request('outage');
    expect(outage.status).toBe(503);
    expect(outage.headers['retry-after']).toBe('5');
    expect((await request('invalid')).status).toBe(401);
    await expect(
      authorizeServiceCaller({ authorization: 'Bearer invalid', localSecret: undefined, config, verify: async () => { throw new Error('bad token'); } }),
    ).resolves.toBe(false);
  });

  it('reports member verification outages separately from invalid sign-ins', async () => {
    let authError: unknown = null;
    const app = {
      testAuth: {
        verifyIdToken: async () => {
          if (authError) throw authError;
          return { uid: 'member', auth_time: 1, firebase: { sign_in_provider: 'google.com' } };
        },
      },
    } as unknown as App;
    const verifier = new FirebaseMemberVerifier(app, 'demo-1907-fyi', 'https://firestore.example.test');

    authError = Object.assign(new Error('expired'), { code: 'auth/id-token-expired' });
    await expect(verifier.verify('firebase-token')).rejects.toBeInstanceOf(MemberVerificationError);
    authError = Object.assign(new Error('internal'), { code: 'auth/internal-error' });
    await expect(verifier.verify('firebase-token')).rejects.toBeInstanceOf(MemberVerificationUnavailableError);

    authError = null;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await expect(verifier.verify('firebase-token')).rejects.toBeInstanceOf(MemberVerificationUnavailableError);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('timeout', 'TimeoutError'); }));
    await expect(verifier.verify('firebase-token')).rejects.toBeInstanceOf(MemberVerificationUnavailableError);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    await expect(verifier.verify('firebase-token')).resolves.toMatchObject({ role: null });

    const s = await setup();
    const request = await s.begin();
    vi.spyOn(s.h.members, 'verify').mockRejectedValue(new MemberVerificationUnavailableError());
    await expect(s.oauth.describeRequest(request.requestId, 'publisher-token')).rejects.toMatchObject({
      code: 'temporarily_unavailable',
      status: 503,
    });
  });

  it('logs request outcomes without tokens, query strings, bodies or member identifiers', async () => {
    const s = await setup();
    const tokens = await s.approve();
    await s.call(tokens.access_token);
    await send(s.authHttp.port, {
      method: 'POST',
      path: '/token?code=query-secret',
      host: 'auth.example.test',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: CHATGPT_CLIENT }).toString(),
    });
    await send(s.authHttp.port, {
      method: 'POST',
      path: '/introspect',
      host: 'auth.example.test',
      headers: { 'content-type': 'application/json' },
      body: '{"token": malformed-secret',
    });
    await send(s.authHttp.port, { path: '/unknown-secret', host: 'auth.example.test' });
    await vi.waitFor(() => {
      const entries = logs.flatMap((line) => {
        try {
          return [JSON.parse(line) as Record<string, unknown>];
        } catch {
          return [];
        }
      });
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ event: 'mcp_request', route: '/mcp', status: 200, auth: 'accepted', firstRequest: true }),
          expect.objectContaining({ event: 'mcp_request', route: '/token', status: 200, grantType: 'refresh_token', refreshTokenIssued: true }),
        ]),
      );
    });
    const output = logs.join('\n');
    for (const secret of [tokens.access_token, tokens.refresh_token!, 'query-secret', 'malformed-secret', 'unknown-secret', 'user-admin']) {
      expect(output).not.toContain(secret);
    }
  });
});
