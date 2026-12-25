/**
 * OAuth state for the MCP authorization service. Secrets (request ids, codes, tokens) are stored
 * only as SHA-256 hashes. Times are epoch milliseconds.
 */
export interface AuthRequestRecord {
  idHash: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scopes: string[];
  resource: string;
  createdAt: number;
  expiresAt: number;
}

export interface AuthCodeRecord {
  codeHash: string;
  grantId: string;
  memberUid: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource: string;
  expiresAt: number;
  usedAt: number | null;
}

export interface GrantRecord {
  grantId: string;
  memberUid: string;
  clientId: string;
  clientName: string;
  scopes: string[];
  resource: string;
  createdAt: number;
  lastUsedAt: number;
  /** Absolute lifetime; the member consents again after this. */
  expiresAt: number;
  revokedAt: number | null;
  revokedReason: string | null;
}

export type TokenKind = 'access' | 'refresh';

export interface TokenRecord {
  tokenHash: string;
  kind: TokenKind;
  grantId: string;
  clientId: string;
  scopes: string[];
  resource: string;
  expiresAt: number;
  /** Refresh tokens are single use; a second use means the token leaked. */
  usedAt: number | null;
}

export interface ControlRecord {
  enabled: boolean;
}

export type RedeemResult<T> = { status: 'ok'; record: T } | { status: 'missing' } | { status: 'reused'; record: T };

export interface AuthStore {
  saveRequest(record: AuthRequestRecord): Promise<void>;
  getRequest(idHash: string): Promise<AuthRequestRecord | null>;
  /** Removes and returns the request so it can be decided once. */
  takeRequest(idHash: string): Promise<AuthRequestRecord | null>;
  saveCode(record: AuthCodeRecord): Promise<void>;
  /** Marks the code used. A code that was already used reports `reused`. */
  redeemCode(codeHash: string, now: number): Promise<RedeemResult<AuthCodeRecord>>;
  saveGrant(record: GrantRecord): Promise<void>;
  getGrant(grantId: string): Promise<GrantRecord | null>;
  listGrants(filter: { memberUid?: string }): Promise<GrantRecord[]>;
  revokeGrant(grantId: string, reason: string, now: number): Promise<void>;
  touchGrant(grantId: string, now: number): Promise<void>;
  saveToken(record: TokenRecord): Promise<void>;
  getToken(tokenHash: string): Promise<TokenRecord | null>;
  /** Marks a refresh token used. A token that was already used reports `reused`. */
  useRefreshToken(tokenHash: string, now: number): Promise<RedeemResult<TokenRecord>>;
  getControl(): Promise<ControlRecord | null>;
}

export class MemoryAuthStore implements AuthStore {
  requests = new Map<string, AuthRequestRecord>();
  codes = new Map<string, AuthCodeRecord>();
  grants = new Map<string, GrantRecord>();
  tokens = new Map<string, TokenRecord>();
  control: ControlRecord | null = { enabled: true };

  async saveRequest(record: AuthRequestRecord) {
    this.requests.set(record.idHash, { ...record });
  }
  async getRequest(idHash: string) {
    const record = this.requests.get(idHash);
    return record ? { ...record } : null;
  }
  async takeRequest(idHash: string) {
    const record = this.requests.get(idHash) ?? null;
    this.requests.delete(idHash);
    return record;
  }
  async saveCode(record: AuthCodeRecord) {
    this.codes.set(record.codeHash, { ...record });
  }
  async redeemCode(codeHash: string, now: number): Promise<RedeemResult<AuthCodeRecord>> {
    const record = this.codes.get(codeHash);
    if (!record) return { status: 'missing' };
    if (record.usedAt !== null) return { status: 'reused', record: { ...record } };
    record.usedAt = now;
    return { status: 'ok', record: { ...record } };
  }
  async saveGrant(record: GrantRecord) {
    this.grants.set(record.grantId, { ...record, scopes: [...record.scopes] });
  }
  async getGrant(grantId: string) {
    const record = this.grants.get(grantId);
    return record ? { ...record } : null;
  }
  async listGrants(filter: { memberUid?: string }) {
    return [...this.grants.values()]
      .filter((grant) => !filter.memberUid || grant.memberUid === filter.memberUid)
      .map((grant) => ({ ...grant }));
  }
  async revokeGrant(grantId: string, reason: string, now: number) {
    const record = this.grants.get(grantId);
    if (record && record.revokedAt === null) {
      record.revokedAt = now;
      record.revokedReason = reason;
    }
  }
  async touchGrant(grantId: string, now: number) {
    const record = this.grants.get(grantId);
    if (record) record.lastUsedAt = now;
  }
  async saveToken(record: TokenRecord) {
    this.tokens.set(record.tokenHash, { ...record });
  }
  async getToken(tokenHash: string) {
    const record = this.tokens.get(tokenHash);
    return record ? { ...record } : null;
  }
  async useRefreshToken(tokenHash: string, now: number): Promise<RedeemResult<TokenRecord>> {
    const record = this.tokens.get(tokenHash);
    if (!record || record.kind !== 'refresh') return { status: 'missing' };
    if (record.usedAt !== null) return { status: 'reused', record: { ...record } };
    record.usedAt = now;
    return { status: 'ok', record: { ...record } };
  }
  async getControl() {
    return this.control ? { ...this.control } : null;
  }
}
