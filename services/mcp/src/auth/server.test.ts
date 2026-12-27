import { afterEach, describe, expect, it } from 'vitest';
import { listen, send } from '../http-testing.js';
import { authorizeQuery, CHATGPT_CLIENT, connect, oauthHarness, pkcePair, requestIdFrom } from '../testing.js';
import { createAuthApp } from './server.js';

const HOST = 'auth.example.test';
const SITE = 'https://1907.example.test';
let closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.map((close) => close()));
  closers = [];
});

async function start(overrides = {}) {
  const harness = oauthHarness(overrides);
  const running = await listen(createAuthApp({ config: harness.config, oauth: harness.oauth }));
  closers.push(running.close);
  return { harness, port: running.port };
}

const form = (values: Record<string, string>) => new URLSearchParams(values).toString();

describe('auth service HTTP', () => {
  it('exposes a non-sensitive build identifier on /health', async () => {
    const { port } = await start();
    const response = await send(port, { path: '/health', host: HOST });
    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ ok: true });
    expect(response.json()).toHaveProperty('commit');
    expect(response.json()).toHaveProperty('revision');
  });

  it('serves authorization server metadata and refuses unknown hosts', async () => {
    const { port } = await start();
    const metadata = await send(port, { path: '/.well-known/oauth-authorization-server', host: HOST });
    expect(metadata.status).toBe(200);
    expect(metadata.json().issuer).toBe('https://auth.example.test');
    expect(metadata.headers['x-content-type-options']).toBe('nosniff');

    const rebinding = await send(port, { path: '/.well-known/oauth-authorization-server', host: 'evil.example' });
    expect(rebinding.status).toBe(421);
  });

  it('redirects /authorize to the consent page', async () => {
    const { port } = await start();
    const query = new URLSearchParams(authorizeQuery(pkcePair().challenge)).toString();
    const response = await send(port, { path: `/authorize?${query}`, host: HOST });
    expect(response.status).toBe(302);
    expect(String(response.headers.location)).toMatch(/^https:\/\/1907\.example\.test\/account\/connected-apps\/authorize\/#request=mcpreq_/);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('answers OAuth errors from /token as JSON', async () => {
    const { port } = await start();
    const response = await send(port, {
      method: 'POST',
      path: '/token',
      host: HOST,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ grant_type: 'authorization_code', code: 'mcpcode_unknown', client_id: CHATGPT_CLIENT }),
    });
    expect(response.status).toBe(400);
    expect(response.json().error).toBe('invalid_grant');
  });

  it('rate limits the token endpoint per client address', async () => {
    const { port } = await start();
    let last = 0;
    for (let index = 0; index < 31; index += 1) {
      last = (
        await send(port, {
          method: 'POST',
          path: '/token',
          host: HOST,
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': '203.0.113.9' },
          body: form({ grant_type: 'refresh_token', client_id: CHATGPT_CLIENT }),
        })
      ).status;
    }
    expect(last).toBe(429);
  });

  it('only lets the resource service introspect', async () => {
    const { harness, port } = await start();
    const { tokens } = await connect(harness);
    const body = JSON.stringify({ token: tokens.access_token });
    const denied = await send(port, { method: 'POST', path: '/introspect', host: HOST, headers: { 'content-type': 'application/json' }, body });
    expect(denied.status).toBe(401);
    const wrong = await send(port, {
      method: 'POST',
      path: '/introspect',
      host: HOST,
      headers: { 'content-type': 'application/json', 'x-mcp-introspection-secret': 'wrong' },
      body,
    });
    expect(wrong.status).toBe(401);
    const allowed = await send(port, {
      method: 'POST',
      path: '/introspect',
      host: HOST,
      headers: { 'content-type': 'application/json', 'x-mcp-introspection-secret': 'local-secret-for-tests' },
      body,
    });
    expect(allowed.json()).toMatchObject({ active: true, memberUid: 'user-publisher' });
  });

  it('serves the consent API to the website origin only', async () => {
    const { harness, port } = await start();
    const outcome = await harness.oauth.authorize(authorizeQuery(pkcePair().challenge));
    const requestId = outcome.kind === 'redirect' ? requestIdFrom(outcome.location) : '';

    const preflight = await send(port, { method: 'OPTIONS', path: '/api/requests/describe', host: HOST, headers: { origin: SITE } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(SITE);

    const foreign = await send(port, {
      method: 'POST',
      path: '/api/requests/describe',
      host: HOST,
      headers: { origin: 'https://evil.example', 'content-type': 'application/json', authorization: 'Bearer publisher-token' },
      body: JSON.stringify({ request: requestId }),
    });
    expect(foreign.status).toBe(403);

    const unsigned = await send(port, {
      method: 'POST',
      path: '/api/requests/describe',
      host: HOST,
      headers: { origin: SITE, 'content-type': 'application/json' },
      body: JSON.stringify({ request: requestId }),
    });
    expect(unsigned.status).toBe(401);

    const described = await send(port, {
      method: 'POST',
      path: '/api/requests/describe',
      host: HOST,
      headers: { origin: SITE, 'content-type': 'application/json', authorization: 'Bearer publisher-token' },
      body: JSON.stringify({ request: requestId }),
    });
    expect(described.json()).toMatchObject({ clientName: 'ChatGPT', eligible: true });

    const decided = await send(port, {
      method: 'POST',
      path: '/api/requests/decide',
      host: HOST,
      headers: { origin: SITE, 'content-type': 'application/json', authorization: 'Bearer publisher-token' },
      body: JSON.stringify({ request: requestId, approve: true }),
    });
    expect(new URL(decided.json<{ redirect: string }>().redirect).searchParams.get('code')).toMatch(/^mcpcode_/);
  });

  it('lists and revokes connections for the signed-in member', async () => {
    const { harness, port } = await start();
    const { tokens } = await connect(harness);
    const headers = { origin: SITE, 'content-type': 'application/json', authorization: 'Bearer publisher-token' };
    const listed = await send(port, { method: 'POST', path: '/api/grants/list', host: HOST, headers, body: '{}' });
    const grantId = listed.json<{ grants: Array<{ grantId: string }> }>().grants[0]!.grantId;
    const revoked = await send(port, { method: 'POST', path: '/api/grants/revoke', host: HOST, headers, body: JSON.stringify({ grantId }) });
    expect(revoked.status).toBe(200);
    expect((await harness.oauth.introspect(tokens.access_token)).active).toBe(false);
  });

  it('keeps connection management available while the connector is switched off', async () => {
    const { harness, port } = await start();
    await connect(harness);
    harness.store.control = { enabled: false };
    harness.clock.advance(20_000);
    const headers = { origin: SITE, 'content-type': 'application/json', authorization: 'Bearer publisher-token' };
    const listed = await send(port, { method: 'POST', path: '/api/grants/list', host: HOST, headers, body: '{}' });
    expect(listed.status).toBe(200);
  });
});
