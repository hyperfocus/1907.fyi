/**
 * End to end against the Firebase emulators with the real firestore.rules:
 * OAuth over HTTP → custom-token sign-in as the scoped principal → every calendar tool.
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
const MEMBER = 'e2e-publisher';
const EMAIL = 'e2e-publisher@example.com';
const PASSWORD = 'not-a-real-password-1907';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ToolResult = { isError?: boolean; structuredContent?: Record<string, any>; content: Array<{ type: string; text?: string }> };

let admin: App;
let db: Firestore;
let authDb: Firestore;
let idToken: string;
let authBase: string;
let resourceUrl: string;
let accessToken: string;
let client: Client;
const closers: Array<() => Promise<void>> = [];

async function clearEmulators() {
  await fetch(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/mcp-auth/documents`, { method: 'DELETE' });
  await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
}

async function setControl(control: { enabled: boolean; writesEnabled: boolean }) {
  await db.doc('mcpSettings/control').set(control);
}

async function setRole(role: string) {
  await db.doc(`users/${MEMBER}`).set({
    uid: MEMBER,
    email: EMAIL,
    displayName: 'E2E Publisher',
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

const draft = {
  title: 'Spring pancake breakfast',
  description: 'Pancakes in the social quarters for members and their guests.',
  category: 'social',
  origin: 'independent',
  startDate: '2027-04-10',
  startTime: '08:00',
  endTime: '11:00',
  location: 'Social quarters',
  repeats: 'none',
  sourceType: 'member-report',
};

describe.skipIf(!AUTH_HOST || !FIRESTORE_HOST)('MCP calendar end to end (emulators)', () => {
  beforeAll(async () => {
    await clearEmulators();
    admin = initializeApp({ projectId: PROJECT }, 'e2e-admin');
    db = getFirestore(admin);
    authDb = getFirestore(admin, 'mcp-auth');
    await getAuth(admin).createUser({ uid: MEMBER, email: EMAIL, password: PASSWORD, emailVerified: true });
    await setRole('event-publisher');
    await setControl({ enabled: true, writesEnabled: true });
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
      localIntrospectionSecret: 'e2e-introspection-secret',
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

    const signer = initializeApp({ projectId: PROJECT }, 'e2e-signer');
    closers.push(() => deleteApp(signer));
    const sessions = new FirebaseSessionProvider(signer, { apiKey: 'demo-key', projectId: PROJECT });
    resourceServer.use(createResourceApp({ config: resourceConfig, introspect: createIntrospector(resourceConfig), sessions }));
  });

  afterAll(async () => {
    await client?.close().catch(() => undefined);
    for (const close of closers.reverse()) await close().catch(() => undefined);
    if (admin) await deleteApp(admin);
  });

  it('connects through OAuth with PKCE and the member’s own sign-in', async () => {
    const { verifier, challenge } = pkcePair();
    const authorize = new URL(`${authBase}/authorize`);
    for (const [key, value] of Object.entries({
      response_type: 'code',
      client_id: CHATGPT_CLIENT,
      redirect_uri: CHATGPT_REDIRECT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'e2e-state',
      scope: 'calendar.read calendar.draft offline_access openid',
      resource: resourceUrl,
    })) {
      authorize.searchParams.set(key, value);
    }
    const started = await fetch(authorize, { redirect: 'manual' });
    expect(started.status).toBe(302);
    const consent = new URL(started.headers.get('location')!);
    const request = new URLSearchParams(consent.hash.slice(1)).get('request')!;

    const api = (path: string, body: unknown) =>
      fetch(`${authBase}/api${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}`, origin: 'http://localhost:4321' },
        body: JSON.stringify(body),
      });
    const described = await (await api('/requests/describe', { request })).json();
    expect(described).toMatchObject({ clientName: 'ChatGPT', eligible: true, role: 'event-publisher' });
    const decided = (await (await api('/requests/decide', { request, approve: true })).json()) as { redirect: string };
    const back = new URL(decided.redirect);
    expect(back.searchParams.get('iss')).toBe(authBase);
    expect(back.searchParams.get('state')).toBe('e2e-state');

    const tokenResponse = await fetch(`${authBase}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: back.searchParams.get('code')!,
        redirect_uri: CHATGPT_REDIRECT,
        client_id: CHATGPT_CLIENT,
        code_verifier: verifier,
        resource: resourceUrl,
      }),
    });
    const tokens = (await tokenResponse.json()) as { access_token: string; refresh_token: string; scope: string };
    expect(tokens.scope).toBe('calendar.read calendar.draft offline_access');
    accessToken = tokens.access_token;

    client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(resourceUrl), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }));
  });

  it('stores only hashes in the auth database', async () => {
    const tokens = await authDb.collection(AUTH_COLLECTIONS.tokens).get();
    expect(tokens.size).toBeGreaterThan(0);
    for (const doc of tokens.docs) {
      expect(doc.id).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(doc.data())).not.toMatch(/mcp(at|rt)_/);
    }
  });

  let eventId: string;
  let version: string;

  it('creates an attributed draft in one audited batch', async () => {
    const result = await call('create_event_draft', { ...draft, idempotencyKey: 'e2e-create-0001' });
    expect(errorOf(result)).toBeNull();
    expect(result.structuredContent).toMatchObject({ created: true, replayed: false });
    eventId = result.structuredContent!.event.id;
    version = result.structuredContent!.event.version;
    expect(result.structuredContent!.reviewUrl).toBe(`http://localhost:4321/admin/calendar/?edit=${eventId}`);

    const event = (await db.doc(`calendarEvents/${eventId}`).get()).data()!;
    expect(event).toMatchObject({ status: 'draft', timeKnown: true, startTime: '08:00', verificationStatus: 'unverified' });
    const audit = (await db.doc(`calendarEventAudits/${eventId}`).get()).data()!;
    expect(audit).toMatchObject({ action: 'create', byUid: MEMBER, via: 'mcp', previousAuditId: null, afterStatus: 'draft' });
    const record = (await db.doc(`calendarEventPrivate/${eventId}`).get()).data()!;
    expect(record).toMatchObject({ createdByUid: MEMBER, updatedByUid: MEMBER, lastAuditId: eventId });
    expect((await db.doc(`mcpRequests/${eventId}`).get()).data()).toMatchObject({ memberUid: MEMBER, eventId });
    // The scoped principal never gets a profile.
    expect((await db.doc(`users/mcp_${MEMBER}`).get()).exists).toBe(false);
  });

  it('replays a retry instead of creating a duplicate', async () => {
    const retry = await call('create_event_draft', { ...draft, idempotencyKey: 'e2e-create-0001' });
    expect(retry.structuredContent).toMatchObject({ created: true, replayed: true });
    expect(retry.structuredContent!.event.id).toBe(eventId);
    const all = await db.collection('calendarEvents').get();
    expect(all.size).toBe(1);

    const changed = await call('create_event_draft', { ...draft, title: 'Different breakfast', idempotencyKey: 'e2e-create-0001' });
    expect(errorOf(changed)).toBe('conflict');
  });

  it('reports possible duplicates and creates only after confirmation', async () => {
    const similar = { ...draft, title: 'Spring Pancake Breakfast!', idempotencyKey: 'e2e-create-0002' };
    const flagged = await call('create_event_draft', similar);
    expect(flagged.structuredContent).toMatchObject({ created: false });
    expect(flagged.structuredContent!.possibleDuplicates[0].id).toBe(eventId);
    expect((await db.collection('calendarEvents').get()).size).toBe(1);

    const confirmed = await call('create_event_draft', { ...similar, confirmDistinct: true });
    expect(confirmed.structuredContent).toMatchObject({ created: true });
    expect((await db.collection('calendarEvents').get()).size).toBe(2);
  });

  it('serves concurrent calendar searches after one sign-in', async () => {
    const [first, second] = await Promise.all([
      call('search_calendar', { from: '2027-04-01', to: '2027-04-30', includeDrafts: true }),
      call('search_calendar', { from: '2027-04-10', to: '2027-04-10', includeDrafts: true }),
    ]);
    expect(errorOf(first)).toBeNull();
    expect(errorOf(second)).toBeNull();
    expect(first.structuredContent!.events.some((event: { id: string }) => event.id === eventId)).toBe(true);
    expect(second.structuredContent!.events.some((event: { id: string }) => event.id === eventId)).toBe(true);
  });

  it('searches drafts with the version needed to edit them', async () => {
    const result = await call('search_calendar', { from: '2027-04-01', to: '2027-04-30', includeDrafts: true });
    expect(errorOf(result)).toBeNull();
    const found = result.structuredContent!.events.find((event: { id: string }) => event.id === eventId);
    expect(found).toMatchObject({ status: 'draft', version, editableByChatGPT: true, occurrences: ['2027-04-10'] });
    const publicOnly = await call('search_calendar', { from: '2027-04-01', to: '2027-04-30' });
    expect(publicOnly.structuredContent!.count).toBe(0);
  });

  it('edits a draft, replays a retried edit and refuses a stale version', async () => {
    const edit = { eventId, expectedVersion: version, changes: { location: 'Main hall' }, idempotencyKey: 'e2e-update-0001' };
    const updated = await call('update_event_draft', edit);
    expect(errorOf(updated)).toBeNull();
    expect(updated.structuredContent).toMatchObject({ updated: true, replayed: false });
    const nextVersion = updated.structuredContent!.event.version;
    expect((await db.doc(`calendarEvents/${eventId}`).get()).get('location')).toBe('Main hall');
    const audit = (await db.doc(`calendarEventAudits/${nextVersion}`).get()).data()!;
    expect(audit).toMatchObject({ action: 'update', via: 'mcp', byUid: MEMBER, previousAuditId: version });

    const retried = await call('update_event_draft', edit);
    expect(retried.structuredContent).toMatchObject({ updated: true, replayed: true });

    const stale = await call('update_event_draft', { ...edit, changes: { location: 'Parking lot' }, idempotencyKey: 'e2e-update-0002' });
    expect(errorOf(stale)).toBe('conflict');
    expect((await db.doc(`calendarEvents/${eventId}`).get()).get('location')).toBe('Main hall');
    version = nextVersion;
  });

  it('refuses a reused edit key that asks for a different change', async () => {
    const original = { eventId, expectedVersion: version, changes: { endTime: '11:15' }, idempotencyKey: 'e2e-reuse-0001' };
    const applied = await call('update_event_draft', original);
    expect(errorOf(applied)).toBeNull();
    const appliedVersion = applied.structuredContent!.event.version;
    const record = (await db.doc(`mcpRequests/${appliedVersion}`).get()).data()!;
    expect(record).toMatchObject({ eventId, memberUid: MEMBER, kind: 'update' });
    expect(record.requestHash).toMatch(/^[0-9a-f]{64}$/);

    // Same key and version, different change: refused even though the key's edit is the latest one.
    const different = await call('update_event_draft', { ...original, changes: { endTime: '13:00' } });
    expect(errorOf(different)).toBe('conflict');
    const otherAction = await call('request_publication', { eventId, expectedVersion: version, idempotencyKey: 'e2e-reuse-0001' });
    expect(errorOf(otherAction)).toBe('conflict');
    expect((await db.doc(`calendarEvents/${eventId}`).get()).get('endTime')).toBe('11:15');
    expect((await db.doc(`calendarEventPrivate/${eventId}`).get()).get('lastAuditId')).toBe(appliedVersion);

    // The identical retry still replays.
    const retry = await call('update_event_draft', original);
    expect(retry.structuredContent).toMatchObject({ updated: true, replayed: true });
    version = appliedVersion;
  });

  it('applies concurrent identical retries once', async () => {
    const edit = { eventId, expectedVersion: version, changes: { endTime: '11:20' }, idempotencyKey: 'e2e-retry-race-0001' };
    const results = await Promise.all([call('update_event_draft', edit), call('update_event_draft', edit), call('update_event_draft', edit)]);
    expect(results.map(errorOf)).toEqual([null, null, null]);
    expect(results.filter((result) => result.structuredContent!.replayed === false)).toHaveLength(1);
    const versions = new Set(results.map((result) => result.structuredContent!.event.version));
    expect(versions.size).toBe(1);
    const [next] = versions;
    expect((await db.collection('calendarEventAudits').where('previousAuditId', '==', version).get()).size).toBe(1);
    expect((await db.doc(`calendarEvents/${eventId}`).get()).get('endTime')).toBe('11:20');
    version = next as string;
  });

  it('lets one of two concurrent requests sharing a key win and refuses the other', async () => {
    const base = { eventId, expectedVersion: version, idempotencyKey: 'e2e-key-race-0001' };
    const [first, second] = await Promise.all([
      call('update_event_draft', { ...base, changes: { endTime: '11:40' } }),
      call('update_event_draft', { ...base, changes: { endTime: '11:50' } }),
    ]);
    const outcomes = [errorOf(first), errorOf(second)];
    expect(outcomes.filter((outcome) => outcome === null)).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === 'conflict')).toHaveLength(1);
    const winner = errorOf(first) === null ? first : second;
    const expectedEnd = winner === first ? '11:40' : '11:50';
    expect((await db.doc(`calendarEvents/${eventId}`).get()).get('endTime')).toBe(expectedEnd);
    expect((await db.collection('calendarEventAudits').where('previousAuditId', '==', version).get()).size).toBe(1);
    version = winner.structuredContent!.event.version;
  });

  it('lets only one of two concurrent edits win', async () => {
    const [first, second] = await Promise.all([
      call('update_event_draft', { eventId, expectedVersion: version, changes: { endTime: '11:30' }, idempotencyKey: 'e2e-race-0001' }),
      call('update_event_draft', { eventId, expectedVersion: version, changes: { endTime: '12:00' }, idempotencyKey: 'e2e-race-0002' }),
    ]);
    const outcomes = [errorOf(first), errorOf(second)];
    expect(outcomes.filter((outcome) => outcome === null)).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === 'conflict')).toHaveLength(1);
    const winner = errorOf(first) === null ? first : second;
    version = winner.structuredContent!.event.version;
  });

  it('requests a publication review without publishing', async () => {
    const result = await call('request_publication', { eventId, expectedVersion: version, idempotencyKey: 'e2e-review-0001', note: 'Confirm the time with the house committee.' });
    expect(errorOf(result)).toBeNull();
    expect(result.structuredContent).toMatchObject({ published: false, reviewUrl: `http://localhost:4321/admin/calendar/?edit=${eventId}` });
    expect(result.structuredContent!.checklist.length).toBeGreaterThan(0);
    const event = (await db.doc(`calendarEvents/${eventId}`).get()).data()!;
    expect(event).toMatchObject({ status: 'draft', verificationStatus: 'needs-review' });
    version = result.structuredContent!.event.version;
    expect((await db.doc(`calendarEventAudits/${version}`).get()).get('action')).toBe('request-publication');
  });

  it('keeps an unbroken audit chain for every change made through MCP', async () => {
    const audits = (await db.collection('calendarEventAudits').where('eventId', '==', eventId).get()).docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    expect(audits.every((audit: Record<string, unknown>) => audit.via === 'mcp' && audit.byUid === MEMBER)).toBe(true);
    const byPrevious = new Map(audits.map((audit: Record<string, unknown>) => [audit.previousAuditId, audit.id]));
    let cursor: unknown = null;
    const chain: unknown[] = [];
    while (byPrevious.has(cursor as string | null)) {
      cursor = byPrevious.get(cursor as string | null);
      chain.push(cursor);
    }
    expect(chain).toHaveLength(audits.length);
    expect(chain.at(-1)).toBe((await db.doc(`calendarEventPrivate/${eventId}`).get()).get('lastAuditId'));
  });

  it('cannot change an event once it is published', async () => {
    await db.doc(`calendarEvents/${eventId}`).update({ status: 'published' });
    const edit = await call('update_event_draft', { eventId, expectedVersion: version, changes: { title: 'Changed title here' }, idempotencyKey: 'e2e-published-0001' });
    expect(errorOf(edit)).toBe('not_a_draft');
    const review = await call('request_publication', { eventId, expectedVersion: version, idempotencyKey: 'e2e-published-0002' });
    expect(errorOf(review)).toBe('not_a_draft');
    expect((await db.doc(`calendarEvents/${eventId}`).get()).get('title')).toBe(draft.title);
  });

  it('searches membership meetings only on their actual occurrence dates', async () => {
    const published = (id: string, ordinalWeek: 1 | 3, startDate: string) =>
      db.doc(`calendarEvents/${id}`).set({
        title: 'General Membership Meeting',
        description: 'Regular membership meeting of the lodge.',
        category: 'official',
        origin: 'lodge-official',
        startDate,
        endDate: null,
        timeKnown: true,
        startTime: '19:30',
        endTime: '21:00',
        location: 'Lodge hall',
        timezone: 'America/New_York',
        repeats: 'monthly-weekday',
        repeatUntil: '2027-12-31',
        weekday: 2,
        ordinalWeek,
        exceptionDates: [],
        status: 'published',
        cancellationNotice: null,
        demonstration: false,
        sourceUrl: 'https://example.com/notice',
        sourceType: 'lodge-notice',
        verificationStatus: 'verified',
        verifiedDate: '2026-12-16',
        groupId: null,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
    await published('gmm-first-tuesday', 1, '2027-01-05');
    await published('gmm-third-tuesday', 3, '2027-01-19');

    const on = async (day: string) => {
      const result = await call('search_calendar', { from: day, to: day, query: 'General Membership Meeting' });
      expect(errorOf(result)).toBeNull();
      return result.structuredContent!;
    };
    const feb2 = await on('2027-02-02');
    expect(feb2.count).toBe(1);
    expect(feb2.events.map((event: { id: string; occurrences: string[]; reviewUrl: string | null }) => [event.id, event.occurrences, event.reviewUrl])).toEqual([
      ['gmm-first-tuesday', ['2027-02-02'], null],
    ]);
    expect((await on('2027-02-03')).count).toBe(0);
    const feb16 = await on('2027-02-16');
    expect(feb16.events.map((event: { id: string }) => event.id)).toEqual(['gmm-third-tuesday']);
    expect(feb16.events[0].occurrences).toEqual(['2027-02-16']);
    expect((await on('2027-02-26')).count).toBe(0);

    await db.doc('calendarEvents/music-night').set({
      title: 'Lodge music night',
      description: 'Draft music event for the social quarters.',
      category: 'social',
      origin: 'independent',
      startDate: '2027-02-26',
      endDate: null,
      timeKnown: false,
      startTime: null,
      endTime: null,
      location: 'Social quarters',
      timezone: 'America/New_York',
      repeats: 'none',
      repeatUntil: null,
      weekday: null,
      ordinalWeek: null,
      exceptionDates: [],
      status: 'draft',
      cancellationNotice: null,
      demonstration: false,
      sourceUrl: null,
      sourceType: 'member-report',
      verificationStatus: 'unverified',
      verifiedDate: null,
      groupId: null,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
    await db.doc('calendarEventPrivate/music-night').set({
      eventId: 'music-night',
      createdByUid: MEMBER,
      updatedByUid: MEMBER,
      lastAuditId: 'audit-music-night',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });

    const publishedOnly = await call('search_calendar', { from: '2027-02-26', to: '2027-02-26' });
    expect(errorOf(publishedOnly)).toBeNull();
    expect(publishedOnly.structuredContent).toMatchObject({ count: 0, events: [] });

    const withDrafts = await call('search_calendar', { from: '2027-02-26', to: '2027-02-26', includeDrafts: true });
    expect(errorOf(withDrafts)).toBeNull();
    expect(withDrafts.structuredContent!.count).toBe(1);
    expect(withDrafts.structuredContent!.events.map((event: { id: string; occurrences: string[] }) => [event.id, event.occurrences])).toEqual([
      ['music-night', ['2027-02-26']],
    ]);
  });

  it('does not replay a cached create after draft writes are turned off', async () => {
    try {
      await setControl({ enabled: true, writesEnabled: false });
      const replay = await call('create_event_draft', { ...draft, idempotencyKey: 'e2e-create-0001' });
      expect(errorOf(replay)).toBe('permission_denied');
    } finally {
      await setControl({ enabled: true, writesEnabled: true });
    }
  });

  it('refuses election content before anything is written', async () => {
    const before = (await db.collection('calendarEvents').get()).size;
    const result = await call('create_event_draft', { ...draft, title: 'Candidate forum', startDate: '2027-05-01', idempotencyKey: 'e2e-election-0001' });
    expect(errorOf(result)).toBe('election_policy');
    expect((await db.collection('calendarEvents').get()).size).toBe(before);
  });

  it('honours the Firestore kill switch and write switch', async () => {
    try {
      await setControl({ enabled: true, writesEnabled: false });
      const blockedWrite = await call('create_event_draft', { ...draft, startDate: '2027-06-01', idempotencyKey: 'e2e-switch-0001' });
      expect(errorOf(blockedWrite)).toBe('permission_denied');
      const read = await call('search_calendar', { from: '2027-04-01', to: '2027-04-30' });
      expect(errorOf(read)).toBeNull();

      // Even published events, which anyone can read on the website, are closed to the connector.
      await setControl({ enabled: false, writesEnabled: false });
      const blockedRead = await call('search_calendar', { from: '2027-04-01', to: '2027-04-30' });
      expect(errorOf(blockedRead)).toBe('permission_denied');
    } finally {
      await setControl({ enabled: true, writesEnabled: true });
    }
    const restored = await call('search_calendar', { from: '2027-04-01', to: '2027-04-30' });
    expect(errorOf(restored)).toBeNull();
  });

  it('re-checks the member’s role on every request', async () => {
    try {
      await setRole('member');
      const result = await call('search_calendar', { from: '2027-04-01', to: '2027-04-30' });
      expect(errorOf(result)).toBe('permission_denied');
    } finally {
      await setRole('event-publisher');
    }
    const restored = await call('search_calendar', { from: '2027-04-01', to: '2027-04-30', includeDrafts: true });
    expect(errorOf(restored)).toBeNull();
  });

  it('stops immediately when the member revokes the connection', async () => {
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${idToken}`, origin: 'http://localhost:4321' };
    const listed = (await (await fetch(`${authBase}/api/grants/list`, { method: 'POST', headers, body: '{}' })).json()) as { grants: Array<{ grantId: string; active: boolean }> };
    const active = listed.grants.find((grant) => grant.active)!;
    await fetch(`${authBase}/api/grants/revoke`, { method: 'POST', headers, body: JSON.stringify({ grantId: active.grantId }) });
    await expect(call('search_calendar', { from: '2027-04-01', to: '2027-04-30' })).rejects.toThrow();
  });
});
