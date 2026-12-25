import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import type {
  AuthCodeRecord,
  AuthRequestRecord,
  AuthStore,
  ControlRecord,
  GrantRecord,
  RedeemResult,
  TokenRecord,
} from './store.js';

/**
 * Collections in the named `mcp-auth` database. The auth service's IAM role is conditioned to this
 * database, so it cannot read or write the website's (default) database. `expireAt` feeds a
 * Firestore TTL policy that deletes spent records.
 */
export const AUTH_COLLECTIONS = {
  requests: 'mcpAuthRequests',
  codes: 'mcpAuthCodes',
  grants: 'mcpGrants',
  tokens: 'mcpTokens',
  ops: 'mcpOps',
} as const;

const RETAIN_AFTER_EXPIRY_MS = 7 * 24 * 3600 * 1000;

function expireAt(expiresAt: number): Timestamp {
  return Timestamp.fromMillis(expiresAt + RETAIN_AFTER_EXPIRY_MS);
}

function strip<T>(data: FirebaseFirestore.DocumentData | undefined): T | null {
  if (!data) return null;
  const { expireAt: _ignored, ...rest } = data;
  return rest as T;
}

export class FirestoreAuthStore implements AuthStore {
  constructor(private readonly db: Firestore) {}

  async saveRequest(record: AuthRequestRecord) {
    await this.db.collection(AUTH_COLLECTIONS.requests).doc(record.idHash).create({ ...record, expireAt: expireAt(record.expiresAt) });
  }

  async getRequest(idHash: string) {
    return strip<AuthRequestRecord>((await this.db.collection(AUTH_COLLECTIONS.requests).doc(idHash).get()).data());
  }

  async takeRequest(idHash: string) {
    const ref = this.db.collection(AUTH_COLLECTIONS.requests).doc(idHash);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      tx.delete(ref);
      return strip<AuthRequestRecord>(snap.data());
    });
  }

  async saveCode(record: AuthCodeRecord) {
    await this.db.collection(AUTH_COLLECTIONS.codes).doc(record.codeHash).create({ ...record, expireAt: expireAt(record.expiresAt) });
  }

  async redeemCode(codeHash: string, now: number): Promise<RedeemResult<AuthCodeRecord>> {
    const ref = this.db.collection(AUTH_COLLECTIONS.codes).doc(codeHash);
    return this.db.runTransaction(async (tx) => {
      const record = strip<AuthCodeRecord>((await tx.get(ref)).data());
      if (!record) return { status: 'missing' } as const;
      if (record.usedAt !== null) return { status: 'reused', record } as const;
      tx.update(ref, { usedAt: now });
      return { status: 'ok', record: { ...record, usedAt: now } } as const;
    });
  }

  async saveGrant(record: GrantRecord) {
    await this.db.collection(AUTH_COLLECTIONS.grants).doc(record.grantId).set({ ...record, expireAt: expireAt(record.expiresAt) });
  }

  async getGrant(grantId: string) {
    return strip<GrantRecord>((await this.db.collection(AUTH_COLLECTIONS.grants).doc(grantId).get()).data());
  }

  async listGrants(filter: { memberUid?: string }) {
    const base = this.db.collection(AUTH_COLLECTIONS.grants);
    const snap = await (filter.memberUid ? base.where('memberUid', '==', filter.memberUid) : base).limit(500).get();
    return snap.docs.map((doc) => strip<GrantRecord>(doc.data())!);
  }

  async revokeGrant(grantId: string, reason: string, now: number) {
    const ref = this.db.collection(AUTH_COLLECTIONS.grants).doc(grantId);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.get('revokedAt') !== null) return;
      tx.update(ref, { revokedAt: now, revokedReason: reason });
    });
  }

  async touchGrant(grantId: string, now: number) {
    await this.db.collection(AUTH_COLLECTIONS.grants).doc(grantId).update({ lastUsedAt: now });
  }

  async saveToken(record: TokenRecord) {
    await this.db.collection(AUTH_COLLECTIONS.tokens).doc(record.tokenHash).create({ ...record, expireAt: expireAt(record.expiresAt) });
  }

  async getToken(tokenHash: string) {
    return strip<TokenRecord>((await this.db.collection(AUTH_COLLECTIONS.tokens).doc(tokenHash).get()).data());
  }

  async useRefreshToken(tokenHash: string, now: number): Promise<RedeemResult<TokenRecord>> {
    const ref = this.db.collection(AUTH_COLLECTIONS.tokens).doc(tokenHash);
    return this.db.runTransaction(async (tx) => {
      const record = strip<TokenRecord>((await tx.get(ref)).data());
      if (!record || record.kind !== 'refresh') return { status: 'missing' } as const;
      if (record.usedAt !== null) return { status: 'reused', record } as const;
      tx.update(ref, { usedAt: now });
      return { status: 'ok', record: { ...record, usedAt: now } } as const;
    });
  }

  async getControl() {
    const data = (await this.db.collection(AUTH_COLLECTIONS.ops).doc('control').get()).data();
    return data ? ({ enabled: data.enabled === true } satisfies ControlRecord) : null;
  }
}
