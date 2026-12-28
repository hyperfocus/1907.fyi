import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { ClientResolver } from './auth/cimd.js';
import { FirestoreAuthStore } from './auth/firestore-store.js';
import { FirebaseMemberVerifier } from './auth/member.js';
import { OAuthService } from './auth/oauth.js';
import { createAuthApp } from './auth/server.js';
import type { McpConfig } from './config.js';

export function createApp(config: McpConfig) {
  const admin = initializeApp({ projectId: config.projectId }, 'mcp-auth');
  const store = new FirestoreAuthStore(getFirestore(admin, config.authDatabaseId));
  const clients = new ClientResolver({
    allowedClientIds: config.allowedClientIds,
    allowedRedirectUris: config.allowedRedirectUris,
    localDocuments: config.localClientDocuments,
  });
  const oauth = new OAuthService(config, store, clients, new FirebaseMemberVerifier(admin, config.projectId));
  return createAuthApp({ config, oauth });
}
