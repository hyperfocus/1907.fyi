import { SCOPES, supportedScopes, type McpConfig } from '../config.js';
import { newId, newSecret, sha256Hex, verifyPkceS256 } from '../shared/crypto.js';
import { ClientResolutionError, type ClientResolver } from './cimd.js';
import {
  canUseConnector,
  MemberVerificationError,
  MemberVerificationUnavailableError,
  scopesAllowedForRole,
  type MemberVerifier,
  type VerifiedMember,
} from './member.js';
import type { AuthStore, GrantRecord, TokenRecord } from './store.js';

const REQUEST_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
/** Consent needs a sign-in from the last day, so a long-idle browser session cannot approve silently. */
const CONSENT_MAX_AUTH_AGE_SECONDS = 24 * 3600;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const CONTROL_CACHE_MS = 15 * 1000;

const calendarScopes: readonly string[] = [SCOPES.read, SCOPES.draft];
const volunteerScopes: readonly string[] = [SCOPES.volunteerRead, SCOPES.volunteerDraft];
const defaultScopes = [SCOPES.read, SCOPES.draft, SCOPES.offline];

export type AuthorizeOutcome =
  | { kind: 'redirect'; location: string }
  /** The client or redirect URI could not be trusted, so the error is shown instead of redirected. */
  | { kind: 'error'; status: number; message: string };

export interface TokenSuccess {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token?: string;
  scope: string;
}

export class OAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface Introspection {
  active: boolean;
  grantId?: string;
  memberUid?: string;
  clientId?: string;
  scopes?: string[];
  resource?: string;
  exp?: number;
}

export interface GrantSummary {
  grantId: string;
  memberUid: string;
  clientName: string;
  clientId: string;
  scopes: string[];
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  revokedAt: number | null;
  revokedReason: string | null;
  active: boolean;
}

function sameResource(a: string, b: string): boolean {
  const normalize = (value: string) => value.replace(/#.*$/, '').replace(/\/$/, '');
  return normalize(a) === normalize(b);
}

/** Keeps the scopes 1907.fyi understands. OIDC scopes that ChatGPT adds by default are ignored. */
export function normalizeScopes(raw: string | null | undefined): string[] {
  const requested = (raw ?? '').split(/\s+/).filter(Boolean);
  const known = supportedScopes.filter((scope) => requested.includes(scope));
  return known.some((scope) => calendarScopes.includes(scope) || volunteerScopes.includes(scope)) ? known : [...defaultScopes];
}

export class OAuthService {
  private controlCache: { value: boolean; at: number } | null = null;

  constructor(
    private readonly config: McpConfig,
    private readonly store: AuthStore,
    private readonly clients: ClientResolver,
    private readonly members: MemberVerifier,
    private readonly now: () => number = Date.now,
  ) {}

  metadata() {
    const issuer = this.config.issuer;
    return {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      revocation_endpoint: `${issuer}/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [...supportedScopes],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${this.config.siteOrigin}/account/connected-apps/`,
    };
  }

  /** True when neither the environment nor the auth database has switched the connector off. */
  async available(): Promise<boolean> {
    if (this.config.killSwitch) return false;
    const now = this.now();
    if (this.controlCache && now - this.controlCache.at < CONTROL_CACHE_MS) return this.controlCache.value;
    const control = await this.store.getControl();
    const value = control?.enabled === true;
    this.controlCache = { value, at: now };
    return value;
  }

  private redirectWith(redirectUri: string, params: Record<string, string | null | undefined>): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
      if (value !== null && value !== undefined) url.searchParams.set(key, value);
    }
    url.searchParams.set('iss', this.config.issuer);
    return url.toString();
  }

  async authorize(query: Record<string, string | undefined>): Promise<AuthorizeOutcome> {
    const clientId = query.client_id ?? '';
    const redirectUri = query.redirect_uri ?? '';
    let clientName: string;
    let supportsRefresh = false;
    try {
      const client = await this.clients.resolve(clientId);
      if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
        return { kind: 'error', status: 400, message: 'The redirect address is not registered for this client.' };
      }
      clientName = client.clientName;
      supportsRefresh = client.supportsRefresh === true;
    } catch (error) {
      const message = error instanceof ClientResolutionError ? error.message : 'The client could not be verified.';
      return { kind: 'error', status: 400, message };
    }

    const state = query.state ?? null;
    const fail = (error: string, description: string): AuthorizeOutcome => ({
      kind: 'redirect',
      location: this.redirectWith(redirectUri, { error, error_description: description, state }),
    });

    if (state !== null && state.length > 1024) return fail('invalid_request', 'state is too long');
    if (!(await this.available())) return fail('temporarily_unavailable', 'The 1907.fyi connector is turned off.');
    if (query.response_type !== 'code') return fail('unsupported_response_type', 'Only the code flow is supported.');
    if (query.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(query.code_challenge ?? '')) {
      return fail('invalid_request', 'PKCE with S256 is required.');
    }
    const resource = query.resource ?? this.config.resource;
    if (!sameResource(resource, this.config.resource)) return fail('invalid_target', 'Unknown resource.');

    const requestId = newSecret('mcpreq');
    const now = this.now();
    const scopes = normalizeScopes(query.scope);
    // OAuth 2.0 leaves refresh-token issuance to the authorization server (RFC 6749, section 1.5).
    // Offer it before consent so the member sees and approves the persistent connection.
    if (supportsRefresh && !scopes.includes(SCOPES.offline)) scopes.push(SCOPES.offline);
    await this.store.saveRequest({
      idHash: sha256Hex(requestId),
      clientId,
      clientName,
      redirectUri,
      state,
      codeChallenge: query.code_challenge!,
      scopes,
      resource: this.config.resource,
      createdAt: now,
      expiresAt: now + REQUEST_TTL_MS,
    });
    // The request id travels in the fragment so it never reaches server or CDN logs.
    return { kind: 'redirect', location: `${this.config.siteOrigin}/account/connected-apps/authorize/#request=${encodeURIComponent(requestId)}` };
  }

  private async member(idToken: string): Promise<VerifiedMember> {
    try {
      return await this.members.verify(idToken);
    } catch (error) {
      if (error instanceof MemberVerificationError) throw new OAuthError('access_denied', error.message, 401);
      if (error instanceof MemberVerificationUnavailableError) throw new OAuthError('temporarily_unavailable', error.message, 503);
      throw error;
    }
  }

  async describeRequest(requestId: string, idToken: string) {
    const member = await this.member(idToken);
    const record = await this.store.getRequest(sha256Hex(requestId));
    if (!record || record.expiresAt <= this.now()) {
      throw new OAuthError('invalid_request', 'This connection request has expired. Start again from ChatGPT.', 404);
    }
    return {
      clientName: record.clientName,
      clientId: record.clientId,
      scopes: record.scopes,
      eligible: canUseConnector(member.role),
      role: member.role,
      signInFresh: this.now() / 1000 - member.authTime <= CONSENT_MAX_AUTH_AGE_SECONDS,
    };
  }

  /** Approves or denies once. Returns the address to send the browser back to the client. */
  async decide(requestId: string, idToken: string, decision: { approve: boolean; scopes?: string[] }): Promise<string> {
    const member = await this.member(idToken);
    if (decision.approve && this.now() / 1000 - member.authTime > CONSENT_MAX_AUTH_AGE_SECONDS) {
      throw new OAuthError('login_required', 'Sign in again to approve this connection.', 401);
    }
    const record = await this.store.takeRequest(sha256Hex(requestId));
    const now = this.now();
    if (!record || record.expiresAt <= now) {
      throw new OAuthError('invalid_request', 'This connection request has expired. Start again from ChatGPT.', 404);
    }
    const back = (params: Record<string, string>) => this.redirectWith(record.redirectUri, { ...params, state: record.state });

    if (!decision.approve) return back({ error: 'access_denied', error_description: 'The member declined the connection.' });
    if (!canUseConnector(member.role)) {
      return back({
        error: 'access_denied',
        error_description: 'Only administrators, event publishers and volunteer organizers can connect ChatGPT.',
      });
    }
    if (!(await this.available())) return back({ error: 'temporarily_unavailable', error_description: 'The connector is turned off.' });

    const requested = decision.scopes ? record.scopes.filter((scope) => decision.scopes!.includes(scope)) : record.scopes;
    const scopes = scopesAllowedForRole(member.role, requested);
    if (!scopes.some((scope) => calendarScopes.includes(scope) || volunteerScopes.includes(scope))) {
      return back({ error: 'invalid_scope', error_description: 'Choose at least one permission your website role can use.' });
    }

    for (const existing of await this.store.listGrants({ memberUid: member.uid })) {
      if (existing.clientId === record.clientId && existing.revokedAt === null) {
        await this.store.revokeGrant(existing.grantId, 'Replaced by a new connection', now);
      }
    }
    const grant: GrantRecord = {
      grantId: newId('grant'),
      memberUid: member.uid,
      clientId: record.clientId,
      clientName: record.clientName,
      scopes,
      resource: record.resource,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: now + this.config.grantMaxAgeSeconds * 1000,
      revokedAt: null,
      revokedReason: null,
    };
    await this.store.saveGrant(grant);
    const code = newSecret('mcpcode');
    await this.store.saveCode({
      codeHash: sha256Hex(code),
      grantId: grant.grantId,
      memberUid: member.uid,
      clientId: record.clientId,
      redirectUri: record.redirectUri,
      codeChallenge: record.codeChallenge,
      scopes,
      resource: record.resource,
      expiresAt: now + CODE_TTL_MS,
      usedAt: null,
    });
    return back({ code });
  }

  private grantActive(grant: GrantRecord | null, now: number): grant is GrantRecord {
    return grant !== null && grant.revokedAt === null && grant.expiresAt > now;
  }

  private async issue(grant: GrantRecord, scopes: string[], now: number): Promise<TokenSuccess> {
    const access = newSecret('mcpat');
    const base = { grantId: grant.grantId, clientId: grant.clientId, scopes, resource: grant.resource, usedAt: null };
    await this.store.saveToken({ ...base, tokenHash: sha256Hex(access), kind: 'access', expiresAt: now + this.config.accessTokenTtlSeconds * 1000 });
    const response: TokenSuccess = {
      access_token: access,
      token_type: 'Bearer',
      expires_in: this.config.accessTokenTtlSeconds,
      scope: scopes.join(' '),
    };
    if (scopes.includes(SCOPES.offline)) {
      const refresh = newSecret('mcprt');
      const expiresAt = Math.min(now + this.config.refreshTokenIdleSeconds * 1000, grant.expiresAt);
      await this.store.saveToken({ ...base, tokenHash: sha256Hex(refresh), kind: 'refresh', expiresAt });
      response.refresh_token = refresh;
    }
    return response;
  }

  async token(form: Record<string, string | undefined>): Promise<TokenSuccess> {
    if (!(await this.available())) throw new OAuthError('temporarily_unavailable', 'The 1907.fyi connector is turned off.', 503);
    const clientId = form.client_id ?? '';
    if (!this.config.allowedClientIds.includes(clientId)) throw new OAuthError('invalid_client', 'Unknown client.', 401);
    if (form.resource && !sameResource(form.resource, this.config.resource)) throw new OAuthError('invalid_target', 'Unknown resource.');
    const now = this.now();

    if (form.grant_type === 'authorization_code') {
      const redeemed = await this.store.redeemCode(sha256Hex(form.code ?? ''), now);
      if (redeemed.status === 'missing') throw new OAuthError('invalid_grant', 'Unknown authorization code.');
      if (redeemed.status === 'reused') {
        await this.store.revokeGrant(redeemed.record.grantId, 'Authorization code was used twice', now);
        throw new OAuthError('invalid_grant', 'Authorization code was already used.');
      }
      const code = redeemed.record;
      if (code.expiresAt <= now) throw new OAuthError('invalid_grant', 'Authorization code expired.');
      if (code.clientId !== clientId || code.redirectUri !== form.redirect_uri) {
        throw new OAuthError('invalid_grant', 'The code was issued to a different client or redirect address.');
      }
      if (!verifyPkceS256(form.code_verifier ?? '', code.codeChallenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed.');
      const grant = await this.store.getGrant(code.grantId);
      if (!this.grantActive(grant, now)) throw new OAuthError('invalid_grant', 'The connection was revoked.');
      return this.issue(grant, code.scopes, now);
    }

    if (form.grant_type === 'refresh_token') {
      const used = await this.store.useRefreshToken(sha256Hex(form.refresh_token ?? ''), now);
      if (used.status === 'missing') throw new OAuthError('invalid_grant', 'Unknown refresh token.');
      if (used.status === 'reused') {
        await this.store.revokeGrant(used.record.grantId, 'Refresh token was used twice', now);
        throw new OAuthError('invalid_grant', 'Refresh token was already used. The connection was revoked for safety.');
      }
      const token = used.record;
      if (token.expiresAt <= now) throw new OAuthError('invalid_grant', 'Refresh token expired.');
      if (token.clientId !== clientId) throw new OAuthError('invalid_grant', 'The token was issued to a different client.');
      const grant = await this.store.getGrant(token.grantId);
      if (!this.grantActive(grant, now)) throw new OAuthError('invalid_grant', 'The connection was revoked.');
      let scopes = token.scopes;
      if (form.scope) {
        const narrowed = normalizeScopes(form.scope).filter((scope) => token.scopes.includes(scope));
        if (!narrowed.length) throw new OAuthError('invalid_scope', 'Requested scopes exceed the connection.');
        scopes = narrowed;
      }
      return this.issue(grant, scopes, now);
    }

    throw new OAuthError('unsupported_grant_type', 'Unsupported grant type.');
  }

  /** RFC 7009. Revoking any token revokes the whole connection. Unknown tokens succeed silently. */
  async revoke(form: Record<string, string | undefined>): Promise<void> {
    const token = await this.store.getToken(sha256Hex(form.token ?? ''));
    if (!token || (form.client_id && token.clientId !== form.client_id)) return;
    await this.store.revokeGrant(token.grantId, 'Revoked by the client', this.now());
  }

  async introspect(accessToken: string): Promise<Introspection> {
    if (!(await this.available())) return { active: false };
    const now = this.now();
    const token: TokenRecord | null = await this.store.getToken(sha256Hex(accessToken));
    if (!token || token.kind !== 'access' || token.expiresAt <= now) return { active: false };
    const grant = await this.store.getGrant(token.grantId);
    if (!this.grantActive(grant, now)) return { active: false };
    if (now - grant.lastUsedAt > TOUCH_INTERVAL_MS) await this.store.touchGrant(grant.grantId, now);
    return {
      active: true,
      grantId: grant.grantId,
      memberUid: grant.memberUid,
      clientId: token.clientId,
      scopes: token.scopes.filter((scope) => grant.scopes.includes(scope)),
      resource: token.resource,
      exp: Math.floor(token.expiresAt / 1000),
    };
  }

  private summary(grant: GrantRecord): GrantSummary {
    return {
      grantId: grant.grantId,
      memberUid: grant.memberUid,
      clientName: grant.clientName,
      clientId: grant.clientId,
      scopes: grant.scopes,
      createdAt: grant.createdAt,
      lastUsedAt: grant.lastUsedAt,
      expiresAt: grant.expiresAt,
      revokedAt: grant.revokedAt,
      revokedReason: grant.revokedReason,
      active: this.grantActive(grant, this.now()),
    };
  }

  /** A member sees their own connections. An administrator can also list everyone's. */
  async listGrants(idToken: string, all = false): Promise<{ grants: GrantSummary[]; administrator: boolean }> {
    const member = await this.member(idToken);
    const administrator = member.role === 'administrator';
    if (all && !administrator) throw new OAuthError('access_denied', 'Only administrators can list every connection.', 403);
    const grants = await this.store.listGrants(all ? {} : { memberUid: member.uid });
    grants.sort((a, b) => b.createdAt - a.createdAt);
    return { grants: grants.map((grant) => this.summary(grant)), administrator };
  }

  async revokeGrant(idToken: string, grantId: string): Promise<void> {
    const member = await this.member(idToken);
    const grant = await this.store.getGrant(grantId);
    if (!grant || (grant.memberUid !== member.uid && member.role !== 'administrator')) {
      throw new OAuthError('not_found', 'That connection was not found.', 404);
    }
    const reason = grant.memberUid === member.uid ? 'Revoked by the member' : 'Revoked by an administrator';
    await this.store.revokeGrant(grantId, reason, this.now());
  }
}
