import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { ClientResolver } from './auth/cimd.js';
import { FirestoreAuthStore } from './auth/firestore-store.js';
import { FirebaseMemberVerifier } from './auth/member.js';
import { OAuthService } from './auth/oauth.js';
import { createAuthApp } from './auth/server.js';
import { loadConfig, type McpConfig } from './config.js';
import { createIntrospector } from './resource/introspection.js';
import { createResourceApp } from './resource/server.js';
import { FirebaseSessionProvider } from './resource/session.js';

function authApp(config: McpConfig) {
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

function resourceApp(config: McpConfig) {
  // The signer account holds no roles; this service may only sign as it (iam.serviceAccountTokenCreator).
  const admin = initializeApp(
    config.signerServiceAccount
      ? { projectId: config.projectId, serviceAccountId: config.signerServiceAccount }
      : { projectId: config.projectId },
    'mcp-signer',
  );
  const sessions = new FirebaseSessionProvider(admin, { apiKey: config.firebaseApiKey, projectId: config.projectId });
  return createResourceApp({ config, introspect: createIntrospector(config), sessions });
}

const config = loadConfig();
const app = config.role === 'auth' ? authApp(config) : resourceApp(config);
app.listen(config.port, () => {
  console.log(
    JSON.stringify({
      message: `1907.fyi MCP ${config.role} service listening`,
      port: config.port,
      killSwitch: config.killSwitch,
      writesEnabled: config.writesEnabled,
    }),
  );
});
