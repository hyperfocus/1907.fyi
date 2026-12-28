import { describe, expect, it } from 'vitest';
import { OAuthService } from './oauth.js';
import { authorizeQuery, CHATGPT_CLIENT, CHATGPT_REDIRECT, connect, oauthHarness, pkcePair, requestIdFrom } from '../testing.js';

async function authorizeWithoutOfflineAccess(harness: ReturnType<typeof oauthHarness>, scope = 'calendar.read calendar.draft') {
  const { verifier, challenge } = pkcePair();
  const outcome = await harness.oauth.authorize(authorizeQuery(challenge, { scope, resource: harness.config.resource }));
  if (outcome.kind !== 'redirect') throw new Error(outcome.message);
  return { verifier, requestId: requestIdFrom(outcome.location) };
}

describe('persistent ChatGPT authorization', () => {
  it('offers Stay connected when ChatGPT omits offline_access, then issues a refresh token after approval', async () => {
    const harness = oauthHarness();
    const { verifier, requestId } = await authorizeWithoutOfflineAccess(
      harness,
      'calendar.read volunteer.draft calendar.draft volunteer.read',
    );
    const described = await harness.oauth.describeRequest(requestId, 'publisher-token');
    expect(described.scopes).toEqual(['calendar.read', 'calendar.draft', 'volunteer.read', 'volunteer.draft', 'offline_access']);

    const redirect = await harness.oauth.decide(requestId, 'publisher-token', { approve: true });
    const code = new URL(redirect).searchParams.get('code');
    const tokens = await harness.oauth.token({
      grant_type: 'authorization_code',
      code: code ?? '',
      redirect_uri: CHATGPT_REDIRECT,
      client_id: CHATGPT_CLIENT,
      code_verifier: verifier,
      resource: harness.config.resource,
    });
    expect(tokens.scope).toBe('calendar.read calendar.draft offline_access');
    expect(tokens.refresh_token).toMatch(/^mcprt_/);
    expect(tokens.expires_in).toBe(900);
  });

  it('honours an explicit decision to decline persistent access and keeps role limits', async () => {
    const harness = oauthHarness();
    harness.members.add('organizer-token', {
      uid: 'user-organizer',
      role: 'volunteer-organizer',
      authTime: Math.floor(harness.clock.value / 1000),
    });
    const { verifier, requestId } = await authorizeWithoutOfflineAccess(
      harness,
      'calendar.read calendar.draft volunteer.read volunteer.draft',
    );
    const described = await harness.oauth.describeRequest(requestId, 'organizer-token');
    expect(described.scopes).toEqual(['calendar.read', 'calendar.draft', 'volunteer.read', 'volunteer.draft', 'offline_access']);

    const redirect = await harness.oauth.decide(requestId, 'organizer-token', {
      approve: true,
      scopes: ['volunteer.read', 'volunteer.draft'],
    });
    const tokens = await harness.oauth.token({
      grant_type: 'authorization_code',
      code: new URL(redirect).searchParams.get('code') ?? '',
      redirect_uri: CHATGPT_REDIRECT,
      client_id: CHATGPT_CLIENT,
      code_verifier: verifier,
      resource: harness.config.resource,
    });
    expect(tokens.scope).toBe('volunteer.read volunteer.draft');
    expect(tokens.refresh_token).toBeUndefined();
    const [grant] = await harness.store.listGrants({ memberUid: 'user-organizer' });
    expect(grant?.scopes).toEqual(['volunteer.read', 'volunteer.draft']);
  });

  it('does not offer a refresh token to a client that does not support one', async () => {
    const harness = oauthHarness({}, { grant_types: ['authorization_code'] });
    const { verifier, requestId } = await authorizeWithoutOfflineAccess(harness);
    const described = await harness.oauth.describeRequest(requestId, 'publisher-token');
    expect(described.scopes).toEqual(['calendar.read', 'calendar.draft']);
    const redirect = await harness.oauth.decide(requestId, 'publisher-token', { approve: true });
    const tokens = await harness.oauth.token({
      grant_type: 'authorization_code',
      code: new URL(redirect).searchParams.get('code') ?? '',
      redirect_uri: CHATGPT_REDIRECT,
      client_id: CHATGPT_CLIENT,
      code_verifier: verifier,
      resource: harness.config.resource,
    });
    expect(tokens.scope).toBe('calendar.read calendar.draft');
    expect(tokens.refresh_token).toBeUndefined();
  });

  it('renews an expired access token with the refresh token after idle time and a new process', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness);
    harness.clock.advance(16 * 60 * 1000);
    expect((await harness.oauth.introspect(tokens.access_token)).active).toBe(false);

    const restarted = new OAuthService(harness.config, harness.store, harness.clients, harness.members, harness.clock.now);
    const renewed = await restarted.token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: CHATGPT_CLIENT,
    });
    expect(renewed.access_token).not.toBe(tokens.access_token);
    expect(renewed.refresh_token).not.toBe(tokens.refresh_token);
    expect(renewed.scope).toBe('calendar.read calendar.draft offline_access');
    expect((await restarted.introspect(renewed.access_token)).active).toBe(true);

    await expect(
      restarted.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CHATGPT_CLIENT }),
    ).rejects.toMatchObject({ code: 'invalid_grant' });
    expect((await restarted.introspect(renewed.access_token)).active).toBe(false);
  });

  it('cannot renew an access-only grant after the 15-minute access token expires', async () => {
    const harness = oauthHarness();
    const { verifier, requestId } = await authorizeWithoutOfflineAccess(harness);
    const redirect = await harness.oauth.decide(requestId, 'publisher-token', {
      approve: true,
      scopes: ['calendar.read', 'calendar.draft'],
    });
    const tokens = await harness.oauth.token({
      grant_type: 'authorization_code',
      code: new URL(redirect).searchParams.get('code') ?? '',
      redirect_uri: CHATGPT_REDIRECT,
      client_id: CHATGPT_CLIENT,
      code_verifier: verifier,
      resource: harness.config.resource,
    });
    expect(tokens.refresh_token).toBeUndefined();
    harness.clock.advance(16 * 60 * 1000);
    expect((await harness.oauth.introspect(tokens.access_token)).active).toBe(false);
    await expect(
      harness.oauth.token({ grant_type: 'refresh_token', refresh_token: tokens.access_token, client_id: CHATGPT_CLIENT }),
    ).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('renews access across three consecutive refresh cycles', async () => {
    const harness = oauthHarness();
    let current = (await connect(harness)).tokens;
    for (let cycle = 0; cycle < 3; cycle += 1) {
      harness.clock.advance(16 * 60 * 1000);
      expect((await harness.oauth.introspect(current.access_token)).active).toBe(false);
      const renewed = await harness.oauth.token({
        grant_type: 'refresh_token',
        refresh_token: current.refresh_token,
        client_id: CHATGPT_CLIENT,
      });
      expect(renewed.refresh_token).not.toBe(current.refresh_token);
      expect((await harness.oauth.introspect(renewed.access_token)).active).toBe(true);
      current = renewed;
    }
  });

  it('revokes the grant when two callers refresh the same token at once', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness);
    const results = await Promise.allSettled([
      harness.oauth.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CHATGPT_CLIENT }),
      harness.oauth.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CHATGPT_CLIENT }),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const winner = fulfilled[0];
    if (winner.status !== 'fulfilled') throw new Error('expected one refresh to succeed');
    expect((await harness.oauth.introspect(winner.value.access_token)).active).toBe(false);
  });

  it('keeps a stored grant across idle time shorter than the refresh lifetime', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness);
    harness.clock.advance(2 * 24 * 3600 * 1000);
    const renewed = await harness.oauth.token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: CHATGPT_CLIENT,
    });
    expect((await harness.oauth.introspect(renewed.access_token))).toMatchObject({
      active: true,
      memberUid: 'user-publisher',
      scopes: ['calendar.read', 'calendar.draft', 'offline_access'],
    });
  });
});
