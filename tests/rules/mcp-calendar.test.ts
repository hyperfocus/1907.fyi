import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, serverTimestamp, setDoc, Timestamp, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { commitCalendarMutation } from '../../src/lib/events/calendar-store';
import { parseCalendarEventInput, toFirestorePayload } from '../../src/lib/events/validate';

const PROJECT_ID = 'demo-1907-fyi';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const MEMBER = 'user-publisher';
const HASH = 'a'.repeat(64);

function profile(uid: string, role: string) {
  const now = Timestamp.now();
  return { uid, email: `${uid}@example.com`, displayName: uid, photoURL: null, role, createdAt: now, updatedAt: now };
}

function eventInput(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Pancake breakfast',
    description: 'Breakfast in the social quarters for members and guests.',
    category: 'social',
    origin: 'independent',
    startDate: '2027-03-06',
    endDate: null,
    timeKnown: true,
    startTime: '08:00',
    endTime: '11:00',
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
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    groupId: null,
    ...overrides,
  };
}

function payload(overrides: Record<string, unknown> = {}, createdAt: unknown = serverTimestamp()) {
  return { ...toFirestorePayload(parseCalendarEventInput(eventInput(overrides)), { createdAt, updatedAt: serverTimestamp() }) };
}

/** A raw payload that skips the site validator, for checking the rules on their own. */
function rawPayload(overrides: Record<string, unknown> = {}) {
  return { ...eventInput(overrides), createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
}

describe('MCP calendar principal rules', () => {
  let testEnv: RulesTestEnvironment;

  const mcp = (scopes = ['calendar.read', 'calendar.draft'], member = MEMBER, extra: Record<string, unknown> = {}) =>
    testEnv
      .authenticatedContext(`mcp_${member}`, {
        firebase: { sign_in_provider: 'custom' },
        mcp: { uid: member, grant: 'grant-1', scopes },
        ...extra,
      } as never)
      .firestore() as unknown as Firestore;

  async function seed(control: Record<string, unknown> | null = { enabled: true, writesEnabled: true }, role = 'event-publisher') {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, `users/${MEMBER}`), profile(MEMBER, role));
      await setDoc(doc(db, 'users/user-admin'), profile('user-admin', 'administrator'));
      if (control) await setDoc(doc(db, 'mcpSettings/control'), control);
    });
  }

  function createDraft(db: Firestore, eventId: string, data: Record<string, unknown> = payload(), options: { request?: boolean; via?: boolean } = {}) {
    return commitCalendarMutation(db, {
      eventId,
      payload: data,
      actorUid: MEMBER,
      action: 'create',
      summary: 'Created a draft through ChatGPT.',
      afterStatus: data.status as 'draft',
      channel: options.via === false ? undefined : { via: 'mcp', previousAuditId: null },
      extend: options.request === false ? undefined : (batch) => batch.set(doc(db, `mcpRequests/${eventId}`), {
        eventId, memberUid: MEMBER, grantId: 'grant-1', requestHash: HASH, createdAt: serverTimestamp(),
      }),
    });
  }

  /** Edits keep the stored createdAt, as the service does. */
  async function updateDraft(db: Firestore, eventId: string, previousAuditId: string | null, data: Record<string, unknown>, auditId = `mcp-${Math.random().toString(36).slice(2)}`) {
    let existingPrivate: never;
    let createdAt: unknown;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      existingPrivate = (await getDoc(doc(context.firestore(), `calendarEventPrivate/${eventId}`))).data() as never;
      createdAt = (await getDoc(doc(context.firestore(), `calendarEvents/${eventId}`))).data()?.createdAt;
    });
    return commitCalendarMutation(db, {
      eventId,
      payload: { ...data, createdAt },
      actorUid: MEMBER,
      action: 'update',
      summary: 'Updated a draft through ChatGPT.',
      beforeStatus: 'draft',
      afterStatus: data.status as 'draft',
      existingPrivate: existingPrivate!,
      auditId,
      channel: { via: 'mcp', previousAuditId },
    });
  }

  async function privateRecord(eventId: string) {
    let data: Record<string, unknown> | undefined;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      data = (await getDoc(doc(context.firestore(), `calendarEventPrivate/${eventId}`))).data();
    });
    return data!;
  }

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  it('creates a draft attributed to the member, with an MCP audit and idempotency record in one batch', async () => {
    await seed();
    await assertSucceeds(createDraft(mcp(), 'mcp-evt-1'));
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      const audit = (await getDoc(doc(db, 'calendarEventAudits/mcp-evt-1'))).data()!;
      expect(audit).toMatchObject({ byUid: MEMBER, via: 'mcp', previousAuditId: null, action: 'create', afterStatus: 'draft' });
      expect((await getDoc(doc(db, 'calendarEventPrivate/mcp-evt-1'))).data()).toMatchObject({ createdByUid: MEMBER, updatedByUid: MEMBER });
      expect((await getDoc(doc(db, 'mcpRequests/mcp-evt-1'))).data()).toMatchObject({ memberUid: MEMBER, grantId: 'grant-1' });
    });
  });

  it('refuses MCP creates without the idempotency record, without the channel, or as anything but a draft', async () => {
    await seed();
    await assertFails(createDraft(mcp(), 'no-request', payload(), { request: false }));
    await assertFails(createDraft(mcp(), 'no-via', payload(), { via: false }));
    await assertFails(createDraft(mcp(), 'published', rawPayload({ status: 'published' })));
    await assertFails(createDraft(mcp(), 'cancelled', rawPayload({ status: 'cancelled', cancellationNotice: 'Cancelled for weather.' })));
  });

  it('refuses a replayed create: the event, audit and idempotency record already exist', async () => {
    await seed();
    await assertSucceeds(createDraft(mcp(), 'mcp-evt-replay'));
    await assertFails(createDraft(mcp(), 'mcp-evt-replay'));
  });

  it('requires the kill switch to be off, writes to be enabled and the draft scope', async () => {
    await seed(null);
    await assertFails(createDraft(mcp(), 'no-control'));
    await assertFails(getDoc(doc(mcp(), 'mcpSettings/control')));

    await seed({ enabled: false, writesEnabled: true });
    await assertFails(createDraft(mcp(), 'disabled'));
    await assertFails(getDocs(collection(mcp(), 'calendarEvents')));

    await seed({ enabled: true, writesEnabled: false });
    await assertFails(createDraft(mcp(), 'read-only'));
    await assertSucceeds(getDoc(doc(mcp(), 'mcpSettings/control')));
    await assertSucceeds(getDocs(collection(mcp(['calendar.read']), 'calendarEvents')));

    await seed();
    await assertFails(createDraft(mcp(['calendar.read']), 'read-scope'));
    // Drafting needs to read events for duplicate checks; a missing scope reads nothing.
    await assertSucceeds(getDocs(collection(mcp(['calendar.draft']), 'calendarEvents')));
    await assertFails(getDocs(collection(mcp([]), 'calendarEvents')));
  });

  it('closes even public events to the MCP principal when the connector is off, but not to readers', async () => {
    await seed();
    const publisher = testEnv.authenticatedContext(MEMBER, { email: `${MEMBER}@example.com` }).firestore() as unknown as Firestore;
    await assertSucceeds(commitCalendarMutation(publisher, {
      eventId: 'pub-open', payload: payload({ status: 'published' }), actorUid: MEMBER, action: 'create',
      summary: 'Published on the website.', afterStatus: 'published',
    }));
    await assertSucceeds(getDoc(doc(mcp(['calendar.read']), 'calendarEvents/pub-open')));

    await seed({ enabled: false, writesEnabled: false });
    await assertFails(getDoc(doc(mcp(['calendar.read']), 'calendarEvents/pub-open')));
    await assertFails(getDocs(collection(mcp(['calendar.read']), 'calendarEvents')));
    const anonymous = testEnv.unauthenticatedContext().firestore() as unknown as Firestore;
    await assertSucceeds(getDoc(doc(anonymous, 'calendarEvents/pub-open')));
    await assertSucceeds(getDoc(doc(publisher, 'calendarEvents/pub-open')));
  });

  it('rechecks the member role on every request', async () => {
    await seed({ enabled: true, writesEnabled: true }, 'member');
    await assertFails(createDraft(mcp(), 'not-manager'));
    await assertFails(getDoc(doc(mcp(), 'mcpSettings/control')));
    await seed({ enabled: true, writesEnabled: true }, 'event-publisher');
    await assertSucceeds(createDraft(mcp(), 'manager'));
    await seed({ enabled: true, writesEnabled: true }, 'volunteer-organizer');
    await assertFails(updateDraft(mcp(), 'manager', 'manager', payload({ title: 'Role removed' })));
  });

  it('edits a draft only from the latest version, and never into a public status', async () => {
    await seed();
    const db = mcp();
    await assertSucceeds(createDraft(db, 'mcp-edit'));
    await assertSucceeds(updateDraft(db, 'mcp-edit', 'mcp-edit', payload({ title: 'Pancake breakfast (updated)' }), 'audit-2'));
    // Stale: the caller last saw the create audit, but audit-2 landed since.
    await assertFails(updateDraft(db, 'mcp-edit', 'mcp-edit', payload({ title: 'Overwrites a newer change' })));
    await assertFails(updateDraft(db, 'mcp-edit', 'audit-2', rawPayload({ status: 'published' })));
    // Reusing an audit id is refused even with the right pointer.
    await assertFails(updateDraft(db, 'mcp-edit', 'audit-2', payload({ title: 'Same audit id' }), 'audit-2'));
    expect((await privateRecord('mcp-edit')).lastAuditId).toBe('audit-2');
  });

  it('cannot modify, cancel or touch the history of a published event', async () => {
    await seed();
    const publisher = testEnv.authenticatedContext(MEMBER, { email: `${MEMBER}@example.com` }).firestore() as unknown as Firestore;
    await assertSucceeds(commitCalendarMutation(publisher, {
      eventId: 'pub-1', payload: payload({ status: 'published' }), actorUid: MEMBER, action: 'create',
      summary: 'Published on the website.', afterStatus: 'published',
    }));
    const db = mcp();
    await assertFails(updateDraft(db, 'pub-1', 'pub-1', payload({ title: 'Edited by ChatGPT' })));
    await assertFails(updateDraft(db, 'pub-1', 'pub-1', rawPayload({ status: 'published', title: 'Edited by ChatGPT' })));
    await assertFails(updateDraft(db, 'pub-1', 'pub-1', rawPayload({ status: 'cancelled', cancellationNotice: 'Cancelled by ChatGPT.' })));
    expect((await privateRecord('pub-1')).lastAuditId).toBe('pub-1');
  });

  it('refuses election material at the rules boundary', async () => {
    await seed();
    await assertFails(createDraft(mcp(), 'election-1', payload({ title: 'Candidate breakfast' })));
    await assertFails(createDraft(mcp(), 'election-2', payload({ description: 'Meet the slate before the ballot is cast.' })));
    await assertFails(createDraft(mcp(), 'election-3', payload({ location: 'Nominations table' })));
  });

  it('keeps website audits free of MCP fields and MCP identities out of everything else', async () => {
    await seed();
    const publisher = testEnv.authenticatedContext(MEMBER, { email: `${MEMBER}@example.com` }).firestore() as unknown as Firestore;
    await assertFails(commitCalendarMutation(publisher, {
      eventId: 'web-claims-mcp', payload: payload(), actorUid: MEMBER, action: 'create', summary: 'Website', afterStatus: 'draft',
      channel: { via: 'mcp', previousAuditId: null },
    }));
    await assertSucceeds(createDraft(mcp(), 'mcp-private'));

    const db = mcp();
    await assertFails(getDoc(doc(db, `users/${MEMBER}`)));
    await assertFails(getDoc(doc(db, 'users/user-admin')));
    await assertFails(getDoc(doc(db, 'calendarEventAudits/mcp-private')));
    await assertFails(getDoc(doc(db, 'notificationOps/control')));
    await assertFails(getDocs(collection(db, 'users')));
    await assertFails(getDoc(doc(mcp(undefined, 'someone-else'), 'mcpRequests/mcp-private')));
    await assertFails(setDoc(doc(db, 'mcpSettings/control'), { enabled: true, writesEnabled: true }));
    await assertFails(setDoc(doc(db, `users/mcp_${MEMBER}`), profile(`mcp_${MEMBER}`, 'member')));
  });

  it('treats a mismatched or non-custom identity as an ordinary signed-in account', async () => {
    await seed();
    const spoofedUid = testEnv.authenticatedContext('mcp_attacker', {
      firebase: { sign_in_provider: 'custom' }, mcp: { uid: MEMBER, grant: 'grant-1', scopes: ['calendar.read', 'calendar.draft'] },
    } as never).firestore() as unknown as Firestore;
    await assertFails(createDraft(spoofedUid, 'spoof-1'));
    const google = testEnv.authenticatedContext(`mcp_${MEMBER}`, {
      firebase: { sign_in_provider: 'google.com' }, mcp: { uid: MEMBER, grant: 'grant-1', scopes: ['calendar.read', 'calendar.draft'] },
    } as never).firestore() as unknown as Firestore;
    await assertFails(createDraft(google, 'spoof-2'));
    await assertFails(getDoc(doc(google, 'mcpSettings/control')));
  });
});
