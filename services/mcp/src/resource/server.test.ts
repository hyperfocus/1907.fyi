import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Firestore } from 'firebase/firestore';
import { afterEach, describe, expect, it } from 'vitest';
import type { McpConfig } from '../config.js';
import { listen, send } from '../http-testing.js';
import { connect, oauthHarness } from '../testing.js';
import { createIntrospector, type IntrospectionResult, type Introspector } from './introspection.js';
import { createResourceApp } from './server.js';
import type { SessionProvider } from './session.js';

let closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.map((close) => close()));
  closers = [];
});

const noSessions: SessionProvider = {
  async firestore() {
    return {} as Firestore;
  },
  async evict() {},
};

async function start(options: { config?: Partial<McpConfig>; introspect?: (resource: string) => Introspector } = {}) {
  const running = await listen();
  closers.push(running.close);
  const resource = `http://127.0.0.1:${running.port}/mcp`;
  const harness = oauthHarness({ role: 'resource', resource, ...options.config });
  const introspect = options.introspect?.(resource) ?? ((token: string) => harness.oauth.introspect(token));
  running.use(createResourceApp({ config: harness.config, introspect, sessions: noSessions }));
  return { harness, port: running.port, resource, host: `127.0.0.1:${running.port}` };
}

async function mcpClient(resource: string, token: string) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(resource), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  closers.push(() => client.close());
  return client;
}

describe('MCP resource service HTTP', () => {
  it('exposes a non-sensitive build identifier on /health', async () => {
    const previous = process.env.MCP_BUILD_SHA;
    process.env.MCP_BUILD_SHA = 'a5e2571dcfe2b32f21307ddd4dc906898d049f1b';
    try {
      const { port, host } = await start();
      const response = await send(port, { path: '/health', host });
      expect(response.status).toBe(200);
      expect(response.json()).toEqual({
        ok: true,
        commit: 'a5e2571dcfe2b32f21307ddd4dc906898d049f1b',
        revision: null,
      });
    } finally {
      if (previous === undefined) delete process.env.MCP_BUILD_SHA;
      else process.env.MCP_BUILD_SHA = previous;
    }
  });

  it('publishes protected resource metadata that names the authorization server', async () => {
    const { port, host, resource } = await start();
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const response = await send(port, { path, host });
      expect(response.json()).toMatchObject({
        resource,
        authorization_servers: ['https://auth.example.test'],
        scopes_supported: ['calendar.read', 'calendar.draft', 'volunteer.read', 'volunteer.draft', 'offline_access'],
      });
    }
  });

  it('challenges requests without a valid token', async () => {
    const { port, host } = await start();
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    for (const authorization of [undefined, 'Bearer mcpat_unknown']) {
      const response = await send(port, { method: 'POST', path: '/mcp', host, headers: authorization ? { ...headers, authorization } : headers, body });
      expect(response.status).toBe(401);
      expect(String(response.headers['www-authenticate'])).toContain(`resource_metadata="http://${host}/.well-known/oauth-protected-resource"`);
    }
  });

  it('refuses an expired or inactive token', async () => {
    const { port, host } = await start({
      introspect: () => async () => ({ active: false }),
    });
    const response = await send(port, {
      method: 'POST',
      path: '/mcp',
      host,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer mcpat_expired' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
    expect(String(response.headers['www-authenticate'])).toContain('invalid_token');
  });

  it('returns 503 without a challenge when introspection stays malformed', async () => {
    const running = await listen();
    closers.push(running.close);
    const resource = `http://127.0.0.1:${running.port}/mcp`;
    const harness = oauthHarness({ role: 'resource', resource });
    const fetchImpl = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    running.use(
      createResourceApp({
        config: harness.config,
        introspect: createIntrospector(harness.config, fetchImpl as unknown as typeof fetch, {
          attempts: 2,
          retryDelayMs: 0,
          sleep: async () => undefined,
        }),
        sessions: noSessions,
      }),
    );
    const response = await send(running.port, {
      method: 'POST',
      path: '/mcp',
      host: `127.0.0.1:${running.port}`,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer mcpat_live',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(503);
    expect(response.json()).toMatchObject({ error: 'temporarily_unavailable' });
    expect(response.headers['www-authenticate']).toBeUndefined();
    expect(response.headers['retry-after']).toBe('2');
  });

  it('retries a malformed introspection response and then accepts the original token', async () => {
    const running = await listen();
    closers.push(running.close);
    const resource = `http://127.0.0.1:${running.port}/mcp`;
    const harness = oauthHarness({ role: 'resource', resource });
    const { tokens } = await connect(harness);
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      if (calls === 1) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify(await harness.oauth.introspect(tokens.access_token)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    running.use(
      createResourceApp({
        config: harness.config,
        introspect: createIntrospector(harness.config, fetchImpl as unknown as typeof fetch, {
          attempts: 2,
          retryDelayMs: 0,
          sleep: async () => undefined,
        }),
        sessions: noSessions,
      }),
    );
    const response = await send(running.port, {
      method: 'POST',
      path: '/mcp',
      host: `127.0.0.1:${running.port}`,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(200);
    expect(calls).toBe(2);
  });

  it('does not challenge reauthentication when introspection is temporarily unavailable', async () => {
    const { port, host } = await start({
      introspect: () => async () => {
        throw new Error('Introspection failed with 503');
      },
    });
    const response = await send(port, {
      method: 'POST',
      path: '/mcp',
      host,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer mcpat_live' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(503);
    expect(response.json()).toMatchObject({ error: 'temporarily_unavailable' });
    expect(response.headers['www-authenticate']).toBeUndefined();
    expect(response.headers['retry-after']).toBe('2');
  });

  it('accepts concurrent requests that share one valid token', async () => {
    const { harness, port, host } = await start();
    const { tokens } = await connect(harness);
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${tokens.access_token}`,
    };
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const responses = await Promise.all([1, 2, 3].map(() => send(port, { method: 'POST', path: '/mcp', host, headers, body })));
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
  });

  it('refuses a token issued for a different resource', async () => {
    const other: IntrospectionResult = {
      active: true,
      memberUid: 'user-publisher',
      grantId: 'grant-x',
      clientId: 'https://chatgpt.com/oauth/client.json',
      scopes: ['calendar.read'],
      resource: 'https://elsewhere.example/mcp',
      exp: Math.floor(Date.now() / 1000) + 600,
    };
    const { port, host } = await start({ introspect: () => async () => other });
    const response = await send(port, {
      method: 'POST',
      path: '/mcp',
      host,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer mcpat_x' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
  });

  it('refuses browser origins other than ChatGPT and unknown hosts', async () => {
    const { port, host } = await start();
    const foreign = await send(port, { method: 'POST', path: '/mcp', host, headers: { origin: 'https://evil.example' }, body: '{}' });
    expect(foreign.status).toBe(403);
    const rebinding = await send(port, { path: '/.well-known/oauth-protected-resource', host: 'evil.example' });
    expect(rebinding.status).toBe(421);
  });

  it('is unavailable while the environment kill switch is set', async () => {
    const { port, host } = await start({ config: { killSwitch: true } });
    const response = await send(port, { method: 'POST', path: '/mcp', host, body: '{}' });
    expect(response.status).toBe(503);
  });

  it('lists the calendar and volunteer tools with per-tool OAuth requirements', async () => {
    const { harness, resource } = await start();
    const { tokens } = await connect(harness);
    const client = await mcpClient(resource, tokens.access_token);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'create_event_draft',
      'create_volunteer_draft',
      'request_publication',
      'request_volunteer_review',
      'search_calendar',
      'search_volunteer_opportunities',
      'update_event_draft',
      'update_volunteer_draft',
    ]);
    const volunteerSearch = tools.find((tool) => tool.name === 'search_volunteer_opportunities')!;
    expect(volunteerSearch._meta?.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['volunteer.read'] }]);
    const volunteerCreate = tools.find((tool) => tool.name === 'create_volunteer_draft')!;
    expect(volunteerCreate._meta?.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['volunteer.draft'] }]);
    const search = tools.find((tool) => tool.name === 'search_calendar')!;
    expect(search.annotations?.readOnlyHint).toBe(true);
    expect(search._meta?.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['calendar.read'] }]);
    const create = tools.find((tool) => tool.name === 'create_event_draft')!;
    expect(create._meta?.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['calendar.draft'] }]);
    expect(Object.keys((create.inputSchema as { properties: object }).properties)).not.toContain('status');
  });

  it('asks ChatGPT to reconnect when a tool needs a scope the connection lacks', async () => {
    const { harness, resource } = await start();
    const { tokens } = await connect(harness, 'publisher-token', ['calendar.read']);
    const client = await mcpClient(resource, tokens.access_token);
    const result = await client.callTool({
      name: 'update_event_draft',
      arguments: { eventId: 'x', expectedVersion: 'v', changes: { title: 'New title' }, idempotencyKey: 'retry-key-1' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result._meta)).toContain('insufficient_scope');
  });

  it('refuses draft writes while writes are disabled', async () => {
    const { harness, resource } = await start({ config: { writesEnabled: false } });
    const { tokens } = await connect(harness);
    const client = await mcpClient(resource, tokens.access_token);
    const result = await client.callTool({
      name: 'update_event_draft',
      arguments: { eventId: 'x', expectedVersion: 'v', changes: { title: 'New title' }, idempotencyKey: 'retry-key-1' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('writes_disabled');
  });

  it('stops working as soon as the connection is revoked', async () => {
    const { harness, resource, port, host } = await start();
    const { tokens } = await connect(harness);
    const client = await mcpClient(resource, tokens.access_token);
    await client.listTools();
    await harness.oauth.revoke({ token: tokens.access_token });
    const response = await send(port, {
      method: 'POST',
      path: '/mcp',
      host,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tokens.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
  });
});
