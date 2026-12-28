import { deleteApp, initializeApp as initializeClientApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, inMemoryPersistence, initializeAuth, signInWithCustomToken } from 'firebase/auth';
import { connectFirestoreEmulator, initializeFirestore, type Firestore } from 'firebase/firestore';
import type { App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { sha256Hex } from '../shared/crypto.js';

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
  private readonly pending = new Map<string, Promise<Firestore>>();

  constructor(
    private readonly adminApp: App,
    private readonly clientConfig: { apiKey: string; projectId: string },
    private readonly now: () => number = Date.now,
  ) {}

  async firestore(principal: McpPrincipal): Promise<Firestore> {
    await this.sweep();
    const scopes = [...principal.scopes].sort();
    const key = sha256Hex(`${principal.grantId}\n${principal.memberUid}\n${scopes.join(' ')}`).slice(0, 24);
    const existing = this.entries.get(key);
    if (existing) {
      existing.lastUsed = this.now();
      return existing.ready;
    }
    const inflight = this.pending.get(key);
    if (inflight) return inflight;

    const started = this.open(principal, key, scopes);
    this.pending.set(key, started);
    try {
      return await started;
    } finally {
      this.pending.delete(key);
    }
  }

  private async open(principal: McpPrincipal, key: string, scopes: string[]): Promise<Firestore> {
    const app = initializeClientApp(
      { apiKey: this.clientConfig.apiKey, projectId: this.clientConfig.projectId, authDomain: `${this.clientConfig.projectId}.firebaseapp.com` },
      `mcp-${key}`,
    );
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
    try {
      return await ready;
    } catch (error) {
      this.entries.delete(key);
      await deleteApp(app).catch(() => undefined);
      throw error;
    }
  }

  async evict(grantId: string): Promise<void> {
    for (const entry of [...this.entries.values()]) {
      if (entry.grantId === grantId) await this.drop(entry);
    }
  }

  private async drop(entry: Entry): Promise<void> {
    this.entries.delete(entry.key);
    await deleteApp(entry.app).catch(() => undefined);
  }

  private async sweep(): Promise<void> {
    const now = this.now();
    const entries = [...this.entries.values()].sort((a, b) => a.lastUsed - b.lastUsed);
    for (const [index, entry] of entries.entries()) {
      if (now - entry.lastUsed > IDLE_MS || entries.length - index > MAX_ENTRIES) await this.drop(entry);
    }
  }
}
