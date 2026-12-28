/**
 * Volunteer tools against the Firebase emulators and the real firestore.rules.
 * Run from the repository root:
 *   firebase emulators:exec --only auth,firestore --project demo-1907-fyi "npm run test:emulator --prefix services/mcp"
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClientResolver } from './auth/cimd.js';
import { AUTH_COLLECTIONS, FirestoreAuthStore } from './auth/firestore-store.js';
import { FirebaseMemberVerifier } from './auth/member.js';
import { OAuthService } from './auth/oauth.js';
import { createAuthApp } from './auth/server.js';
import type { McpConfig } from './config.js';
import { listen } from './http-testing.js';
import { createIntrospector } from './resource/introspection.js';
import { createResourceApp } from './resource/server.js';
import { FirebaseSessionProvider } from './resource/session.js';
import { CHATGPT_CLIENT, CHATGPT_REDIRECT, pkcePair, testConfig } from './testing.js';

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-1907-fyi';
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const MEMBER = 'e2e-organizer';
const EMAIL = 'e2e-organizer@example.com';
const PASSWORD = 'not-a-real-password-1907';

type ToolResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown> & {
    opportunity?: { opportunityId: string; version: string };
    checklist?: string[];
    reviewUrl?: string;
  };
  content: Array<{ type: string; text?: string }>;
};

let admin: App;
let db: Firestore;
let authDb: Firestore;
let idToken: string;
let authBase: string;
let resourceUrl: string;
let client: Client;
const closers: Array<() => Promise<void>> = [];

async function clearEmulators() {
  await fetch(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/mcp-auth/documents`, { method: 'DELETE' });
  await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
}

async function setRole(role: string) {
  await db.doc(`users/${MEMBER}`).set({
    uid: MEMBER,
    email: EMAIL,
    displayName: 'E2E Organizer',
    photoURL: null,
    role,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
}

async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

function errorOf(result: ToolResult): string | null {
  if (!result.isError) return null;
  try {
    return JSON.parse(result.content[0]?.text ?? '{}').error ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function opportunityOf(result: ToolResult): { opportunityId: string; version: string } {
  const opportunity = result.structuredContent?.opportunity;
  if (!opportunity) throw new Error('The volunteer tool did not return an opportunity.');
  return opportunity;
}

const draft = {
  title: 'Friday kitchen cleanup',
  description: 'Wash dishes and wipe counters after Friday dinner.',
  kind: 'cleanup',
  origin: 'member-reported',
  startDate: '2027-04-16',
  volunteersRequested: 3,
  serviceScope: 'lodge',
  sourceType: 'member-report',
  sourceNote: 'A member passed this on after the March lodge meeting.',
};

describe.skipIf(!AUTH_HOST || !FIRESTORE_HOST)('MCP volunteer end to end (emulators)', () => {
  beforeAll(async () => {
    await clearEmulators();
    admin = initializeApp({ projectId: PROJECT }, 'e2e-volunteer-admin');
    db = getFirestore(admin);
    authDb = getFirestore(admin, 'mcp-auth');
    await getAuth(admin).createUser({ uid: MEMBER, email: EMAIL, password: PASSWORD, emailVerified: true });
    await setRole('volunteer-organizer');
    await db.doc('mcpSettings/control').set({ enabled: true, writesEnabled: true });
    await authDb.doc(`${AUTH_COLLECTIONS.ops}/control`).set({ enabled: true });

    const signIn = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }),
    });
    idToken = ((await signIn.json()) as { idToken: string }).idToken;

    const authServer = await listen();
    const resourceServer = await listen();
    closers.push(authServer.close, resourceServer.close);
    authBase = `http://127.0.0.1:${authServer.port}`;
    resourceUrl = `http://127.0.0.1:${resourceServer.port}/mcp`;
    const shared: Partial<McpConfig> = {
      projectId: PROJECT,
      issuer: authBase,
      resource: resourceUrl,
      siteOrigin: 'http://localhost:4321',
      serviceAuthMode: 'local',
      localIntrospectionSecret: 'e2e-volunteer-secret',
      firebaseApiKey: 'demo-key',
      emulator: true,
    };
    const authConfig = testConfig({ ...shared, role: 'auth' });
    const resourceConfig = testConfig({ ...shared, role: 'resource' });
    const clients = new ClientResolver({
      allowedClientIds: authConfig.allowedClientIds,
      allowedRedirectUris: authConfig.allowedRedirectUris,
      localDocuments: {
        [CHATGPT_CLIENT]: {
          client_id: CHATGPT_CLIENT,
          client_name: 'ChatGPT',
          redirect_uris: [CHATGPT_REDIRECT],
          grant_types: ['authorization_code', 'refresh_token'],
        },
      },
    });
    const oauth = new OAuthService(authConfig, new FirestoreAuthStore(authDb), clients, new FirebaseMemberVerifier(admin, PROJECT));
    authServer.use(createAuthApp({ config: authConfig, oauth }));
    const signer = initializeApp({ projectId: PROJECT }, 'e2e-volunteer-signer');
    closers.push(() => deleteApp(signer));
    const sessions = new FirebaseSessionProvider(signer, { apiKey: 'demo-key', projectId: PROJECT });
    resourceServer.use(createResourceApp({ config: resourceConfig, introspect: createIntrospector(resourceConfig), sessions }));

    const { verifier, challenge } = pkcePair();
    const authorize = new URL(`${authBase}/authorize`);
    for (const [key, value] of Object.entries({
      response_type: 'code',
      client_id: CHATGPT_CLIENT,
      redirect_uri: CHATGPT_REDIRECT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'volunteer-state',
      scope: 'volunteer.read volunteer.draft calendar.draft offline_access',
      resource: resourceUrl,
    })) {
      authorize.searchParams.set(key, value);
    }
    const started = await fetch(authorize, { redirect: 'manual' });
    const consent = new URL(started.headers.get('location')!);
    const request = new URLSearchParams(consent.hash.slice(1)).get('request')!;
    const decided = (await (
      await fetch(`${authBase}/api/requests/decide`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}`, origin: 'http://localhost:4321' },
        body: JSON.stringify({ request, approve: true }),
      })
    ).json()) as { redirect: string };
    const tokens = (await (
      await fetch(`${authBase}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: new URL(decided.redirect).searchParams.get('code')!,
          redirect_uri: CHATGPT_REDIRECT,
          client_id: CHATGPT_CLIENT,
          code_verifier: verifier,
          resource: resourceUrl,
        }),
      })
    ).json()) as { access_token: string; scope: string };
    expect(tokens.scope).toBe('volunteer.read volunteer.draft offline_access');
    client = new Client({ name: 'e2e-volunteer', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(resourceUrl), { requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } }));
  });

  afterAll(async () => {
    await client?.close().catch(() => undefined);
    for (const close of closers.reverse()) await close().catch(() => undefined);
    if (admin) await deleteApp(admin);
  });

  let opportunityId: string;
  let version: string;

  it('lists volunteer drafts only when the connection asks for them', async () => {
    const hidden = await call('search_volunteer_opportunities', { from: '2027-04-01', to: '2027-04-30' });
    expect(errorOf(hidden)).toBeNull();
    expect(hidden.structuredContent?.opportunities).toEqual([]);
  });

  it('creates a private volunteer draft and refuses a missing capacity', async () => {
    const missing = await call('create_volunteer_draft', {
      title: draft.title,
      description: draft.description,
      kind: draft.kind,
      origin: draft.origin,
      startDate: draft.startDate,
      serviceScope: draft.serviceScope,
      idempotencyKey: 'vol-missing-0001',
    });
    expect(errorOf(missing)).toBe('invalid_input');

    const created = await call('create_volunteer_draft', { ...draft, idempotencyKey: 'vol-create-0001' });
    expect(errorOf(created)).toBeNull();
    expect(created.structuredContent).toMatchObject({ created: true, replayed: false });
    opportunityId = opportunityOf(created).opportunityId;
    version = opportunityOf(created).version;
    expect(created.structuredContent!.reviewUrl).toBe(`http://localhost:4321/admin/volunteers/?edit=${opportunityId}`);
    const saved = (await db.doc(`volunteerOpportunities/${opportunityId}`).get()).data()!;
    expect(saved).toMatchObject({ status: 'draft', volunteersRequested: 3, serviceScope: 'lodge', verificationStatus: 'unverified' });
    expect(saved.sourceUrl ?? null).toBeNull();
    const priv = (await db.doc(`volunteerOpportunityPrivate/${opportunityId}`).get()).data()!;
    expect(priv).toMatchObject({ createdByUid: MEMBER, sourceNote: draft.sourceNote, sourceReleaseConfirmed: false });
    expect((await db.doc(`volunteerAudits/${opportunityId}`).get()).data()).toMatchObject({ via: 'mcp', byUid: MEMBER, previousAuditId: null });
    expect((await db.collection('calendarEvents').get()).size).toBe(0);

    const listed = await call('search_volunteer_opportunities', { from: '2027-04-01', to: '2027-04-30', includeDrafts: true });
    expect(errorOf(listed)).toBeNull();
    expect(listed.structuredContent?.opportunities).toEqual(
      expect.arrayContaining([expect.objectContaining({ opportunityId, status: 'draft', version })]),
    );
    const publishedOnly = await call('search_volunteer_opportunities', { from: '2027-04-01', to: '2027-04-30' });
    expect(publishedOnly.structuredContent?.opportunities).toEqual([]);
  });

  it('replays a retry and flags a near-duplicate', async () => {
    const retry = await call('create_volunteer_draft', { ...draft, idempotencyKey: 'vol-create-0001' });
    expect(retry.structuredContent).toMatchObject({ created: true, replayed: true });
    const similar = await call('create_volunteer_draft', { ...draft, title: 'Friday Kitchen Cleanup!', idempotencyKey: 'vol-create-0002' });
    expect(similar.structuredContent).toMatchObject({ created: false });
    expect((await db.collection('volunteerOpportunities').get()).size).toBe(1);
  });

  it('keeps a restricted Facebook source private and requests review without publishing', async () => {
    const restricted = await call('create_volunteer_draft', {
      ...draft,
      title: 'Community park cleanup',
      startDate: '2027-04-24',
      serviceScope: 'community',
      restrictedSourceUrl: 'https://www.facebook.com/groups/example-lodge',
      restrictedSourceNote: 'Posted in the members-only lodge group.',
      idempotencyKey: 'vol-facebook-0001',
    });
    expect(errorOf(restricted)).toBeNull();
    const restrictedId = opportunityOf(restricted).opportunityId;
    const priv = (await db.doc(`volunteerOpportunityPrivate/${restrictedId}`).get()).data()!;
    expect(priv.restrictedSourceUrl).toBe('https://www.facebook.com/groups/example-lodge');
    expect(priv.sourceReleaseConfirmed).toBe(false);
    expect((await db.doc(`volunteerOpportunities/${restrictedId}`).get()).get('sourceUrl')).toBeNull();

    const review = await call('request_volunteer_review', {
      opportunityId: restrictedId,
      expectedVersion: opportunityOf(restricted).version,
      idempotencyKey: 'vol-review-0001',
    });
    expect(errorOf(review)).toBeNull();
    expect(review.structuredContent).toMatchObject({ published: false });
    expect((review.structuredContent?.checklist ?? []).join(' ')).toContain('restricted Facebook source');
    expect((await db.doc(`volunteerOpportunities/${restrictedId}`).get()).data()).toMatchObject({
      status: 'draft',
      verificationStatus: 'needs-review',
    });
  });

  it('edits a draft, refuses a stale version, and cannot change a published opportunity', async () => {
    const edited = await call('update_volunteer_draft', {
      opportunityId,
      expectedVersion: version,
      changes: { location: 'Lodge kitchen' },
      idempotencyKey: 'vol-update-0001',
    });
    expect(errorOf(edited)).toBeNull();
    version = opportunityOf(edited).version;
    const stale = await call('update_volunteer_draft', {
      opportunityId,
      expectedVersion: opportunityId,
      changes: { location: 'Hall' },
      idempotencyKey: 'vol-update-0002',
    });
    expect(errorOf(stale)).toBe('conflict');

    await db.doc(`volunteerOpportunities/${opportunityId}`).update({ status: 'open' });
    const published = await call('update_volunteer_draft', {
      opportunityId,
      expectedVersion: version,
      changes: { title: 'Changed title here' },
      idempotencyKey: 'vol-update-0003',
    });
    expect(errorOf(published)).toBe('not_a_draft');
  });

  it('cannot use calendar tools with a volunteer-only connection', async () => {
    const calendar = await call('search_calendar', { from: '2027-04-01', to: '2027-04-30' });
    expect(errorOf(calendar)).toBe('insufficient_scope');
  });
});
