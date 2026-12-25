/**
 * Local MCP Inspector harness. Emulators only: refuses to start without them.
 *   firebase emulators:exec --only auth,firestore --project demo-1907-fyi "node services/mcp/dist/local.js"
 * or, with emulators already running, set FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST and run it.
 * Starts both services, seeds a demo event publisher, completes the OAuth flow and prints a bearer token.
 */
import { createHash, randomBytes } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { ClientResolver } from '../src/auth/cimd.js';
import { AUTH_COLLECTIONS, FirestoreAuthStore } from '../src/auth/firestore-store.js';
import { FirebaseMemberVerifier } from '../src/auth/member.js';
import { OAuthService } from '../src/auth/oauth.js';
import { createAuthApp } from '../src/auth/server.js';
import { loadConfig } from '../src/config.js';
import { createIntrospector } from '../src/resource/introspection.js';
import { createResourceApp } from '../src/resource/server.js';
import { FirebaseSessionProvider } from '../src/resource/session.js';

const AUTH_PORT = Number(process.env.MCP_LOCAL_AUTH_PORT || 8787);
const RESOURCE_PORT = Number(process.env.MCP_LOCAL_RESOURCE_PORT || 8788);
const PROJECT = process.env.GCLOUD_PROJECT || 'demo-1907-fyi';
const CLIENT = 'https://chatgpt.com/oauth/client.json';
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const MEMBER = 'local-publisher';

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST || !PROJECT.startsWith('demo-')) {
  console.error('Refusing to start: run with the Firebase emulators and a demo- project id.');
  process.exit(1);
}

const env = {
  ...process.env,
  GOOGLE_CLOUD_PROJECT: PROJECT,
  MCP_ISSUER: `http://localhost:${AUTH_PORT}`,
  MCP_RESOURCE: `http://localhost:${RESOURCE_PORT}/mcp`,
  MCP_SITE_ORIGIN: 'http://localhost:4321',
  MCP_SERVICE_AUTH_MODE: 'local',
  MCP_LOCAL_INTROSPECTION_SECRET: randomBytes(16).toString('hex'),
  MCP_FIREBASE_API_KEY: 'demo-key',
  MCP_WRITES_ENABLED: 'true',
  MCP_LOCAL_CLIENT_DOCUMENTS: JSON.stringify({ [CLIENT]: { client_id: CLIENT, client_name: 'ChatGPT (local)', redirect_uris: [REDIRECT] } }),
};
const authConfig = loadConfig({ ...env, MCP_ROLE: 'auth' });
const resourceConfig = loadConfig({ ...env, MCP_ROLE: 'resource' });

const admin = initializeApp({ projectId: PROJECT }, 'local-admin');
const db = getFirestore(admin);
const authDb = getFirestore(admin, authConfig.authDatabaseId);

const email = `${MEMBER}@example.com`;
const password = randomBytes(12).toString('hex');
await getAuth(admin).deleteUser(MEMBER).catch(() => undefined);
await getAuth(admin).createUser({ uid: MEMBER, email, password, emailVerified: true });
await db.doc(`users/${MEMBER}`).set({ uid: MEMBER, email, displayName: 'Local publisher', photoURL: null, role: 'event-publisher', createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
await db.doc('mcpSettings/control').set({ enabled: true, writesEnabled: true });
await authDb.doc(`${AUTH_COLLECTIONS.ops}/control`).set({ enabled: true });

const clients = new ClientResolver({
  allowedClientIds: authConfig.allowedClientIds,
  allowedRedirectUris: authConfig.allowedRedirectUris,
  localDocuments: authConfig.localClientDocuments,
});
const oauth = new OAuthService(authConfig, new FirestoreAuthStore(authDb), clients, new FirebaseMemberVerifier(admin, PROJECT));
createAuthApp({ config: authConfig, oauth }).listen(AUTH_PORT);
const sessions = new FirebaseSessionProvider(initializeApp({ projectId: PROJECT }, 'local-signer'), { apiKey: 'demo-key', projectId: PROJECT });
createResourceApp({ config: resourceConfig, introspect: createIntrospector(resourceConfig), sessions }).listen(RESOURCE_PORT);

const signIn = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password, returnSecureToken: true }),
});
const idToken = ((await signIn.json()) as { idToken: string }).idToken;

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const authorize = await oauth.authorize({
  response_type: 'code',
  client_id: CLIENT,
  redirect_uri: REDIRECT,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  state: 'local',
  scope: 'calendar.read calendar.draft offline_access',
  resource: resourceConfig.resource,
});
if (authorize.kind !== 'redirect') throw new Error(authorize.message);
const requestId = new URLSearchParams(new URL(authorize.location).hash.slice(1)).get('request')!;
const code = new URL(await oauth.decide(requestId, idToken, { approve: true })).searchParams.get('code')!;
const tokens = await oauth.token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: CLIENT, code_verifier: verifier, resource: resourceConfig.resource });

console.log(JSON.stringify({ mcpUrl: resourceConfig.resource, accessToken: tokens.access_token, expiresIn: tokens.expires_in }));
if (process.env.MCP_LOCAL_EXIT_AFTER_MS) setTimeout(() => process.exit(0), Number(process.env.MCP_LOCAL_EXIT_AFTER_MS));
