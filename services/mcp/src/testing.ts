import { createHash, randomBytes } from 'node:crypto';
import { ClientResolver } from './auth/cimd.js';
import { MemberVerificationError, type MemberVerifier, type VerifiedMember } from './auth/member.js';
import { OAuthService } from './auth/oauth.js';
import { MemoryAuthStore } from './auth/store.js';
import type { McpConfig } from './config.js';

export const CHATGPT_CLIENT = 'https://chatgpt.com/oauth/client.json';
export const CHATGPT_REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';

export function testConfig(overrides: Partial<McpConfig> = {}): McpConfig {
  return {
    role: 'auth',
    port: 0,
    projectId: 'demo-1907-fyi',
    killSwitch: false,
    writesEnabled: true,
    issuer: 'https://auth.example.test',
    resource: 'https://mcp.example.test/mcp',
    siteOrigin: 'https://1907.example.test',
    allowedClientIds: [CHATGPT_CLIENT],
    allowedRedirectUris: [CHATGPT_REDIRECT],
    serviceAuthMode: 'local',
    resourceServiceAccount: null,
    localIntrospectionSecret: 'local-secret-for-tests',
    signerServiceAccount: null,
    firebaseApiKey: 'test-key',
    authDatabaseId: 'mcp-auth',
    accessTokenTtlSeconds: 900,
    refreshTokenIdleSeconds: 30 * 24 * 3600,
    grantMaxAgeSeconds: 90 * 24 * 3600,
    localClientDocuments: null,
    emulator: true,
    ...overrides,
  };
}

/** Members keyed by fake ID token. */
export class FakeMembers implements MemberVerifier {
  members = new Map<string, VerifiedMember>();
  add(token: string, member: Partial<VerifiedMember> & { uid: string }) {
    this.members.set(token, { role: 'event-publisher', authTime: Math.floor(Date.now() / 1000), ...member });
    return token;
  }
  async verify(idToken: string) {
    const member = this.members.get(idToken);
    if (!member) throw new MemberVerificationError('Your 1907.fyi sign-in could not be verified. Sign in again.');
    return { ...member };
  }
}

export function pkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export class Clock {
  constructor(public value = Date.UTC(2027, 0, 4, 15, 0, 0)) {}
  now = () => this.value;
  advance(ms: number) {
    this.value += ms;
  }
}

export function oauthHarness(overrides: Partial<McpConfig> = {}, clientDocument: Record<string, unknown> = {}) {
  const config = testConfig(overrides);
  const store = new MemoryAuthStore();
  const members = new FakeMembers();
  const clock = new Clock();
  const clients = new ClientResolver({
    allowedClientIds: config.allowedClientIds,
    allowedRedirectUris: config.allowedRedirectUris,
    fetcher: async (url) => ({
      client_id: url,
      client_name: 'ChatGPT',
      redirect_uris: [CHATGPT_REDIRECT],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      ...clientDocument,
    }),
    now: clock.now,
  });
  const oauth = new OAuthService(config, store, clients, members, clock.now);
  members.add('publisher-token', { uid: 'user-publisher', role: 'event-publisher', authTime: Math.floor(clock.value / 1000) });
  members.add('admin-token', { uid: 'user-admin', role: 'administrator', authTime: Math.floor(clock.value / 1000) });
  members.add('member-token', { uid: 'user-member', role: 'member', authTime: Math.floor(clock.value / 1000) });
  return { config, store, members, clock, clients, oauth };
}

export function authorizeQuery(challenge: string, extra: Record<string, string> = {}) {
  return {
    response_type: 'code',
    client_id: CHATGPT_CLIENT,
    redirect_uri: CHATGPT_REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'state-123',
    scope: 'calendar.read calendar.draft offline_access openid email profile',
    resource: 'https://mcp.example.test/mcp',
    ...extra,
  };
}

export function requestIdFrom(location: string): string {
  const fragment = new URL(location).hash.replace(/^#/, '');
  return new URLSearchParams(fragment).get('request') ?? '';
}

/** Runs authorize → approve → token and returns the tokens. */
export async function connect(harness: ReturnType<typeof oauthHarness>, idToken = 'publisher-token', scopes?: string[]) {
  const { verifier, challenge } = pkcePair();
  const outcome = await harness.oauth.authorize(authorizeQuery(challenge, { resource: harness.config.resource }));
  if (outcome.kind !== 'redirect') throw new Error(outcome.message);
  const redirect = await harness.oauth.decide(requestIdFrom(outcome.location), idToken, { approve: true, scopes });
  const code = new URL(redirect).searchParams.get('code');
  if (!code) throw new Error(`No code: ${redirect}`);
  const tokens = await harness.oauth.token({
    grant_type: 'authorization_code',
    code,
    redirect_uri: CHATGPT_REDIRECT,
    client_id: CHATGPT_CLIENT,
    code_verifier: verifier,
    resource: harness.config.resource,
  });
  return { tokens, code, verifier, redirect };
}
