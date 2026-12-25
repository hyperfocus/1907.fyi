import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../shared/crypto.js';
import {
  authorizeQuery,
  CHATGPT_CLIENT,
  CHATGPT_REDIRECT,
  connect,
  oauthHarness,
  pkcePair,
  requestIdFrom,
} from '../testing.js';
import { normalizeScopes, OAuthError } from './oauth.js';

async function rejects(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((error: unknown) => error instanceof OAuthError && error.code === code);
}

describe('authorization server metadata', () => {
  it('advertises what ChatGPT requires', () => {
    const { oauth } = oauthHarness();
    const metadata = oauth.metadata();
    expect(metadata.issuer).toBe('https://auth.example.test');
    expect(metadata.code_challenge_methods_supported).toEqual(['S256']);
    expect(metadata.token_endpoint_auth_methods_supported).toEqual(['none']);
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.authorization_response_iss_parameter_supported).toBe(true);
    expect(metadata.scopes_supported).toEqual([
      'calendar.read',
      'calendar.draft',
      'volunteer.read',
      'volunteer.draft',
      'offline_access',
    ]);
    expect(metadata).not.toHaveProperty('registration_endpoint');
  });

  it('ignores OIDC scopes and defaults to the calendar scopes', () => {
    expect(normalizeScopes('openid email profile')).toEqual(['calendar.read', 'calendar.draft', 'offline_access']);
    expect(normalizeScopes('calendar.read openid')).toEqual(['calendar.read']);
    expect(normalizeScopes(undefined)).toEqual(['calendar.read', 'calendar.draft', 'offline_access']);
    expect(normalizeScopes('volunteer.read volunteer.draft openid')).toEqual(['volunteer.read', 'volunteer.draft']);
  });
});

describe('authorize', () => {
  it('sends the member to the consent page with the request id in the fragment', async () => {
    const harness = oauthHarness();
    const outcome = await harness.oauth.authorize(authorizeQuery(pkcePair().challenge));
    expect(outcome.kind).toBe('redirect');
    if (outcome.kind !== 'redirect') return;
    const url = new URL(outcome.location);
    expect(url.origin + url.pathname).toBe('https://1907.example.test/account/connected-apps/authorize/');
    expect(url.search).toBe('');
    const requestId = requestIdFrom(outcome.location);
    expect(requestId).toMatch(/^mcpreq_/);
    const stored = await harness.store.getRequest(sha256Hex(requestId));
    expect(stored?.scopes).toEqual(['calendar.read', 'calendar.draft', 'offline_access']);
    expect(harness.store.requests.has(requestId)).toBe(false);
  });

  it('shows an error instead of redirecting for an unknown client or redirect address', async () => {
    const { oauth } = oauthHarness();
    const challenge = pkcePair().challenge;
    expect((await oauth.authorize(authorizeQuery(challenge, { client_id: 'https://evil.example/client.json' }))).kind).toBe('error');
    expect((await oauth.authorize(authorizeQuery(challenge, { redirect_uri: 'https://evil.example/callback' }))).kind).toBe('error');
  });

  it('requires PKCE S256 and returns iss with every error redirect', async () => {
    const { oauth } = oauthHarness();
    const cases: Array<Record<string, string>> = [{ code_challenge_method: 'plain' }, { code_challenge: 'short' }];
    for (const extra of cases) {
      const outcome = await oauth.authorize(authorizeQuery(pkcePair().challenge, extra));
      expect(outcome.kind).toBe('redirect');
      if (outcome.kind !== 'redirect') continue;
      const url = new URL(outcome.location);
      expect(url.origin + url.pathname).toBe(CHATGPT_REDIRECT);
      expect(url.searchParams.get('error')).toBe('invalid_request');
      expect(url.searchParams.get('iss')).toBe('https://auth.example.test');
      expect(url.searchParams.get('state')).toBe('state-123');
    }
  });

  it('refuses tokens for another resource', async () => {
    const { oauth } = oauthHarness();
    const outcome = await oauth.authorize(authorizeQuery(pkcePair().challenge, { resource: 'https://other.example/mcp' }));
    expect(outcome.kind === 'redirect' && new URL(outcome.location).searchParams.get('error')).toBe('invalid_target');
  });

  it('is unavailable when the environment or database kill switch is set', async () => {
    const killed = oauthHarness({ killSwitch: true });
    const first = await killed.oauth.authorize(authorizeQuery(pkcePair().challenge));
    expect(first.kind === 'redirect' && new URL(first.location).searchParams.get('error')).toBe('temporarily_unavailable');

    const missing = oauthHarness();
    missing.store.control = null;
    const second = await missing.oauth.authorize(authorizeQuery(pkcePair().challenge));
    expect(second.kind === 'redirect' && new URL(second.location).searchParams.get('error')).toBe('temporarily_unavailable');
  });
});

describe('consent', () => {
  it('lets an event publisher approve and returns a code with state and iss', async () => {
    const harness = oauthHarness();
    const { redirect, tokens } = await connect(harness);
    const url = new URL(redirect);
    expect(url.searchParams.get('state')).toBe('state-123');
    expect(url.searchParams.get('iss')).toBe('https://auth.example.test');
    expect(tokens.token_type).toBe('Bearer');
    expect(tokens.expires_in).toBe(900);
    expect(tokens.refresh_token).toMatch(/^mcprt_/);
    expect(tokens.scope).toBe('calendar.read calendar.draft offline_access');
    const [grant] = await harness.store.listGrants({ memberUid: 'user-publisher' });
    expect(grant?.memberUid).toBe('user-publisher');
    // Only hashes are stored.
    expect(harness.store.tokens.has(tokens.access_token)).toBe(false);
    expect(harness.store.tokens.has(sha256Hex(tokens.access_token))).toBe(true);
  });

  it('describes the request and reports whether the member is eligible', async () => {
    const harness = oauthHarness();
    const outcome = await harness.oauth.authorize(authorizeQuery(pkcePair().challenge));
    const requestId = outcome.kind === 'redirect' ? requestIdFrom(outcome.location) : '';
    expect(await harness.oauth.describeRequest(requestId, 'publisher-token')).toMatchObject({ clientName: 'ChatGPT', eligible: true });
    expect(await harness.oauth.describeRequest(requestId, 'member-token')).toMatchObject({ eligible: false, role: 'member' });
    await rejects(harness.oauth.describeRequest(requestId, 'unknown-token'), 'access_denied');
  });

  it('refuses members without an administrator or event publisher role', async () => {
    const harness = oauthHarness();
    const outcome = await harness.oauth.authorize(authorizeQuery(pkcePair().challenge));
    const requestId = outcome.kind === 'redirect' ? requestIdFrom(outcome.location) : '';
    const redirect = await harness.oauth.decide(requestId, 'member-token', { approve: true });
    expect(new URL(redirect).searchParams.get('error')).toBe('access_denied');
    expect(await harness.store.listGrants({})).toEqual([]);
  });

  it('keeps calendar and volunteer permissions separate', async () => {
    const harness = oauthHarness();
    harness.members.add('organizer-token', {
      uid: 'user-organizer',
      role: 'volunteer-organizer',
      authTime: Math.floor(harness.clock.value / 1000),
    });

    const calendarOnly = await harness.oauth.authorize(authorizeQuery(pkcePair().challenge));
    const calendarId = calendarOnly.kind === 'redirect' ? requestIdFrom(calendarOnly.location) : '';
    expect(await harness.oauth.describeRequest(calendarId, 'organizer-token')).toMatchObject({ eligible: true, role: 'volunteer-organizer' });
    const refused = await harness.oauth.decide(calendarId, 'organizer-token', { approve: true });
    expect(new URL(refused).searchParams.get('error')).toBe('invalid_scope');

    const { verifier, challenge } = pkcePair();
    const volunteer = await harness.oauth.authorize(
      authorizeQuery(challenge, { scope: 'volunteer.read volunteer.draft calendar.draft offline_access' }),
    );
    const volunteerId = volunteer.kind === 'redirect' ? requestIdFrom(volunteer.location) : '';
    const redirect = await harness.oauth.decide(volunteerId, 'organizer-token', { approve: true });
    const code = new URL(redirect).searchParams.get('code')!;
    const tokens = await harness.oauth.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: CHATGPT_REDIRECT,
      client_id: CHATGPT_CLIENT,
      code_verifier: verifier,
      resource: 'https://mcp.example.test/mcp',
    });
    expect(tokens.scope).toBe('volunteer.read volunteer.draft offline_access');

    const publisherVolunteer = await harness.oauth.authorize(
      authorizeQuery(pkcePair().challenge, { scope: 'calendar.read volunteer.draft offline_access' }),
    );
    const publisherId = publisherVolunteer.kind === 'redirect' ? requestIdFrom(publisherVolunteer.location) : '';
    const publisherRedirect = await harness.oauth.decide(publisherId, 'publisher-token', { approve: true });
    expect(new URL(publisherRedirect).searchParams.get('code')).toBeTruthy();
    const [grant] = (await harness.store.listGrants({ memberUid: 'user-publisher' })).filter((item) => item.revokedAt === null);
    expect(grant?.scopes).toEqual(['calendar.read', 'offline_access']);
  });

  it('requires a recent sign-in to approve', async () => {
    const harness = oauthHarness();
    harness.members.add('stale-token', { uid: 'user-publisher', authTime: Math.floor(harness.clock.value / 1000) - 3 * 24 * 3600 });
    const outcome = await harness.oauth.authorize(authorizeQuery(pkcePair().challenge));
    const requestId = outcome.kind === 'redirect' ? requestIdFrom(outcome.location) : '';
    await rejects(harness.oauth.decide(requestId, 'stale-token', { approve: true }), 'login_required');
  });

  it('decides a request only once and honours a denial', async () => {
    const harness = oauthHarness();
    const outcome = await harness.oauth.authorize(authorizeQuery(pkcePair().challenge));
    const requestId = outcome.kind === 'redirect' ? requestIdFrom(outcome.location) : '';
    const denied = await harness.oauth.decide(requestId, 'publisher-token', { approve: false });
    expect(new URL(denied).searchParams.get('error')).toBe('access_denied');
    await rejects(harness.oauth.decide(requestId, 'publisher-token', { approve: true }), 'invalid_request');
  });

  it('expires unanswered requests', async () => {
    const harness = oauthHarness();
    const outcome = await harness.oauth.authorize(authorizeQuery(pkcePair().challenge));
    const requestId = outcome.kind === 'redirect' ? requestIdFrom(outcome.location) : '';
    harness.clock.advance(11 * 60 * 1000);
    await rejects(harness.oauth.decide(requestId, 'publisher-token', { approve: true }), 'invalid_request');
  });

  it('lets the member narrow the connection to read only', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness, 'publisher-token', ['calendar.read']);
    expect(tokens.scope).toBe('calendar.read');
    expect(tokens.refresh_token).toBeUndefined();
  });

  it('replaces an earlier connection from the same client', async () => {
    const harness = oauthHarness();
    const first = await connect(harness);
    await connect(harness);
    expect((await harness.oauth.introspect(first.tokens.access_token)).active).toBe(false);
    const grants = await harness.store.listGrants({ memberUid: 'user-publisher' });
    expect(grants.filter((grant) => grant.revokedAt === null)).toHaveLength(1);
  });
});

describe('token endpoint', () => {
  it('rejects a wrong PKCE verifier, redirect address or client', async () => {
    for (const change of [{ code_verifier: pkcePair().verifier }, { redirect_uri: 'https://chatgpt.com/other' }]) {
      const harness = oauthHarness();
      const { challenge, verifier } = pkcePair();
      const outcome = await harness.oauth.authorize(authorizeQuery(challenge));
      const requestId = outcome.kind === 'redirect' ? requestIdFrom(outcome.location) : '';
      const code = new URL(await harness.oauth.decide(requestId, 'publisher-token', { approve: true })).searchParams.get('code')!;
      await rejects(
        harness.oauth.token({ grant_type: 'authorization_code', code, redirect_uri: CHATGPT_REDIRECT, client_id: CHATGPT_CLIENT, code_verifier: verifier, ...change }),
        'invalid_grant',
      );
    }
    const harness = oauthHarness();
    await rejects(harness.oauth.token({ grant_type: 'authorization_code', client_id: 'https://evil.example/client.json' }), 'invalid_client');
  });

  it('revokes the connection when an authorization code is replayed', async () => {
    const harness = oauthHarness();
    const { tokens, code, verifier } = await connect(harness);
    await rejects(
      harness.oauth.token({ grant_type: 'authorization_code', code, redirect_uri: CHATGPT_REDIRECT, client_id: CHATGPT_CLIENT, code_verifier: verifier }),
      'invalid_grant',
    );
    expect((await harness.oauth.introspect(tokens.access_token)).active).toBe(false);
  });

  it('rejects an expired authorization code', async () => {
    const harness = oauthHarness();
    const { challenge, verifier } = pkcePair();
    const outcome = await harness.oauth.authorize(authorizeQuery(challenge));
    const requestId = outcome.kind === 'redirect' ? requestIdFrom(outcome.location) : '';
    const code = new URL(await harness.oauth.decide(requestId, 'publisher-token', { approve: true })).searchParams.get('code')!;
    harness.clock.advance(6 * 60 * 1000);
    await rejects(
      harness.oauth.token({ grant_type: 'authorization_code', code, redirect_uri: CHATGPT_REDIRECT, client_id: CHATGPT_CLIENT, code_verifier: verifier }),
      'invalid_grant',
    );
  });

  it('rotates refresh tokens and revokes the connection when an old one is replayed', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness);
    const rotated = await harness.oauth.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CHATGPT_CLIENT });
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    expect((await harness.oauth.introspect(rotated.access_token)).active).toBe(true);

    await rejects(harness.oauth.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CHATGPT_CLIENT }), 'invalid_grant');
    expect((await harness.oauth.introspect(rotated.access_token)).active).toBe(false);
    await rejects(harness.oauth.token({ grant_type: 'refresh_token', refresh_token: rotated.refresh_token, client_id: CHATGPT_CLIENT }), 'invalid_grant');
  });

  it('cannot widen scopes on refresh', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness, 'publisher-token', ['calendar.read', 'offline_access']);
    const narrowed = await harness.oauth.token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: CHATGPT_CLIENT,
      scope: 'calendar.read calendar.draft offline_access',
    });
    expect(narrowed.scope).toBe('calendar.read offline_access');
  });

  it('refuses to issue tokens while switched off', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness);
    harness.store.control = { enabled: false };
    harness.clock.advance(20_000);
    await rejects(harness.oauth.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CHATGPT_CLIENT }), 'temporarily_unavailable');
  });
});

describe('introspection and revocation', () => {
  it('reports the member, grant, scopes and audience for an active token', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness);
    const result = await harness.oauth.introspect(tokens.access_token);
    expect(result).toMatchObject({
      active: true,
      memberUid: 'user-publisher',
      clientId: CHATGPT_CLIENT,
      scopes: ['calendar.read', 'calendar.draft', 'offline_access'],
      resource: 'https://mcp.example.test/mcp',
    });
  });

  it('treats expired, unknown and refresh tokens as inactive', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness);
    expect((await harness.oauth.introspect('mcpat_unknown')).active).toBe(false);
    expect((await harness.oauth.introspect(tokens.refresh_token!)).active).toBe(false);
    harness.clock.advance(16 * 60 * 1000);
    expect((await harness.oauth.introspect(tokens.access_token)).active).toBe(false);
  });

  it('expires the whole connection after its maximum age', async () => {
    const harness = oauthHarness({ grantMaxAgeSeconds: 3600 });
    const { tokens } = await connect(harness);
    harness.clock.advance(3601 * 1000);
    await rejects(harness.oauth.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CHATGPT_CLIENT }), 'invalid_grant');
  });

  it('stops every token at once when the kill switch is set after issuance', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness);
    harness.store.control = { enabled: false };
    harness.clock.advance(20_000);
    expect((await harness.oauth.introspect(tokens.access_token)).active).toBe(false);
  });

  it('revokes the connection through the RFC 7009 endpoint', async () => {
    const harness = oauthHarness();
    const { tokens } = await connect(harness);
    await harness.oauth.revoke({ token: tokens.refresh_token, client_id: CHATGPT_CLIENT });
    expect((await harness.oauth.introspect(tokens.access_token)).active).toBe(false);
    await expect(harness.oauth.revoke({ token: 'mcprt_unknown' })).resolves.toBeUndefined();
  });

  it('lets members manage their own connections and administrators manage all', async () => {
    const harness = oauthHarness();
    const publisher = await connect(harness, 'publisher-token');
    const admin = await connect(harness, 'admin-token');

    const own = await harness.oauth.listGrants('publisher-token');
    expect(own.grants.map((grant) => grant.memberUid)).toEqual(['user-publisher']);
    await rejects(harness.oauth.listGrants('publisher-token', true), 'access_denied');
    const all = await harness.oauth.listGrants('admin-token', true);
    expect(all.grants).toHaveLength(2);

    const adminGrant = all.grants.find((grant) => grant.memberUid === 'user-admin')!;
    await rejects(harness.oauth.revokeGrant('publisher-token', adminGrant.grantId), 'not_found');
    expect((await harness.oauth.introspect(admin.tokens.access_token)).active).toBe(true);

    const publisherGrant = own.grants[0]!;
    await harness.oauth.revokeGrant('admin-token', publisherGrant.grantId);
    expect((await harness.oauth.introspect(publisher.tokens.access_token)).active).toBe(false);
    const after = await harness.oauth.listGrants('publisher-token');
    expect(after.grants[0]).toMatchObject({ active: false, revokedReason: 'Revoked by an administrator' });
  });
});
