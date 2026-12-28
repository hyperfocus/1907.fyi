import { initializeApp } from 'firebase-admin/app';
import type { McpConfig } from './config.js';
import { createIntrospector } from './resource/introspection.js';
import { createResourceApp } from './resource/server.js';
import { FirebaseSessionProvider } from './resource/session.js';

export function createApp(config: McpConfig) {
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
