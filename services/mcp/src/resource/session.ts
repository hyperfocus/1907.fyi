import { deleteApp, initializeApp as initializeClientApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, inMemoryPersistence, initializeAuth, signInWithCustomToken } from 'firebase/auth';
import { connectFirestoreEmulator, initializeFirestore, type Firestore } from 'firebase/firestore';
import type { App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { sha256Hex } from '../shared/crypto.js';
import { diagnostic, errorKind } from '../shared/diagnostics.js';

export interface McpPrincipal {
  memberUid: string;
  grantId: string;
  scopes: string[];
}

export interface SessionProvider {
  /** A Firestore client signed in as this grant's scoped principal. Firestore rules govern it. */
  firestore(principal: McpPrincipal): Promise<Firestore>;
  evict(grantId: string): Promise<void>;
}

interface Entry {
  key: string;
  grantId: string;
  app: FirebaseApp;
  ready: Promise<Firestore>;
  lastUsed: number;
}

const IDLE_MS = 20 * 60 * 1000;
const MAX_ENTRIES = 50;

/** The synthetic Firebase uid for a member acting through MCP. It has no profile, so no other rule grants it anything. */
export function mcpUid(memberUid: string): string {
  return `mcp_${memberUid}`;
}

/**
 * Mints a custom token for `mcp_<memberUid>` carrying the grant and scopes, signs in with the client
 * SDK and keeps the session in memory. The resulting ID and refresh tokens never leave this process.
 * Signing uses the dedicated signer service account through IAM signBlob; the runtime service account
 * holds no Firestore role.
 */
export class FirebaseSessionProvider implements SessionProvider {
  private readonly entries = new Map<string, Entry>();
  private readonly dropping = new WeakMap<Entry, Promise<void>>();
  private readonly deleting = new Map<string, Promise<void>>();

  constructor(
    private readonly adminApp: App,
    private readonly clientConfig: { apiKey: string; projectId: string },
    private readonly now: () => number = Date.now,
  ) {}

  async firestore(principal: McpPrincipal): Promise<Firestore> {
    await this.sweep();
    const scopes = [...principal.scopes].sort();
    const key = sha256Hex(`${principal.grantId}\n${principal.memberUid}\n${scopes.join(' ')}`).slice(0, 24);
    // The Firebase app name is derived from the key, so finish deleting the previous app first.
    while (this.deleting.has(key)) await this.deleting.get(key);
    const existing = this.entries.get(key);
    if (existing) {
      existing.lastUsed = this.now();
      return existing.ready;
    }
    const app = initializeClientApp(
      { apiKey: this.clientConfig.apiKey, projectId: this.clientConfig.projectId, authDomain: `${this.clientConfig.projectId}.firebaseapp.com` },
      `mcp-${key}`,
    );
    const begin = performance.now();
    const ready = (async () => {
      const auth = initializeAuth(app, { persistence: inMemoryPersistence });
      const db = initializeFirestore(app, {});
      const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
      const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
      if (authHost) connectAuthEmulator(auth, `http://${authHost}`, { disableWarnings: true });
      if (firestoreHost) {
        const [host, port] = firestoreHost.split(':');
        connectFirestoreEmulator(db, host!, Number(port));
      }
      const token = await getAuth(this.adminApp).createCustomToken(mcpUid(principal.memberUid), {
        mcp: { uid: principal.memberUid, grant: principal.grantId, scopes },
      });
      await signInWithCustomToken(auth, token);
      return db;
    })();
    const entry: Entry = { key, grantId: principal.grantId, app, ready, lastUsed: this.now() };
    this.entries.set(key, entry);
    const shared = ready.then(
      (db) => {
        diagnostic('member_session_initialized', { durationMs: Math.round(performance.now() - begin) });
        return db;
      },
      async (error: unknown) => {
        diagnostic('member_session_initialization_failed', { durationMs: Math.round(performance.now() - begin), error: errorKind(error) }, 'WARNING');
        await this.drop(entry);
        throw error;
      },
    );
    entry.ready = shared;
    return shared;
  }

  async evict(grantId: string): Promise<void> {
    for (const entry of [...this.entries.values()]) {
      if (entry.grantId === grantId) await this.drop(entry);
    }
  }

  private drop(entry: Entry): Promise<void> {
    const previous = this.dropping.get(entry);
    if (previous) return previous;
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    const deletion = Promise.resolve()
      .then(() => deleteApp(entry.app))
      .catch(() => undefined)
      .then(() => {
        if (this.deleting.get(entry.key) === deletion) this.deleting.delete(entry.key);
      });
    this.dropping.set(entry, deletion);
    this.deleting.set(entry.key, deletion);
    return deletion;
  }

  private async sweep(): Promise<void> {
    const now = this.now();
    const entries = [...this.entries.values()].sort((a, b) => a.lastUsed - b.lastUsed);
    for (const [index, entry] of entries.entries()) {
      if (now - entry.lastUsed > IDLE_MS || entries.length - index > MAX_ENTRIES) await this.drop(entry);
    }
  }
}
