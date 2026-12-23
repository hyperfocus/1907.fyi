import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Committee pages (milestone 1A, C7): calendar events and announcements may name a related
 * committee or group, chosen like a volunteer opportunity's sponsor. Fictional emulator data only.
 */

const PROJECT_ID = 'demo-1907-fyi';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const CURRENT = 'local-kitchen-crew';
const LAPSED = 'local-old-crew';

type Data = Record<string, unknown>;

function profile(uid: string, role: string): Data {
  const now = Timestamp.now();
  return { uid, email: `${uid}@example.com`, displayName: uid, photoURL: null, role, createdAt: now, updatedAt: now };
}

function calendarEvent(overrides: Data = {}): Data {
  return {
    title: 'Committee planning session',
    description: 'Fictional example: a committee planning session.',
    category: 'committee',
    origin: 'independent',
    startDate: '2027-03-10',
    endDate: null,
    timeKnown: true,
    startTime: '18:00',
    endTime: null,
    location: 'Lodge hall',
    timezone: 'America/New_York',
    repeats: 'none',
    repeatUntil: null,
    weekday: null,
    ordinalWeek: null,
    exceptionDates: [],
    status: 'published',
    cancellationNotice: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    groupId: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function announcement(overrides: Data = {}): Data {
  return {
    title: 'Committee update',
    summary: 'Fictional example: what the committee is working on this month.',
    body: 'Fictional example body.',
    category: 'community',
    origin: 'independent',
    status: 'published',
    pinned: false,
    publishAt: serverTimestamp(),
    expiresAt: Timestamp.fromDate(new Date('2100-01-01T00:00:00.000Z')),
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'verified',
    verifiedDate: '2027-01-01',
    groupId: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

describe('committee-related calendar events and announcements', () => {
  let env: RulesTestEnvironment;
  let auditSeq = 0;
  const nextAudit = () => `related-audit-${++auditSeq}`;
  const as = (uid: string): Firestore => env.authenticatedContext(uid).firestore() as unknown as Firestore;
  const anon = (): Firestore => env.unauthenticatedContext().firestore() as unknown as Firestore;

  beforeAll(async () => {
    env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await env.cleanup();
  });

  beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/publisher'), profile('publisher', 'event-publisher'));
      await setDoc(doc(db, 'users/admin'), profile('admin', 'administrator'));
      await setDoc(doc(db, 'users/organizer'), profile('organizer', 'volunteer-organizer'));
      await setDoc(doc(db, 'users/member'), profile('member', 'member'));
      await setDoc(doc(db, `organizationPublicGroups/${CURRENT}`), { groupId: CURRENT, visibleUntil: '2099-01-01' });
      await setDoc(doc(db, `organizationPublicGroups/${LAPSED}`), { groupId: LAPSED, visibleUntil: '2020-01-01' });
    });
  });

  function createEvent(db: Firestore, id: string, data: Data, uid = 'publisher') {
    const batch = writeBatch(db);
    batch.set(doc(db, `calendarEventAudits/${id}`), {
      eventId: id,
      action: 'create',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Created event.',
      beforeStatus: null,
      afterStatus: data.status,
    });
    batch.set(doc(db, `calendarEventPrivate/${id}`), {
      eventId: id,
      createdByUid: uid,
      updatedByUid: uid,
      lastAuditId: id,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `calendarEvents/${id}`), data);
    return batch.commit();
  }

  function updateEvent(db: Firestore, id: string, data: Data, uid = 'publisher') {
    const auditId = nextAudit();
    const batch = writeBatch(db);
    batch.set(doc(db, `calendarEventAudits/${auditId}`), {
      eventId: id,
      action: 'update',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Updated event.',
      beforeStatus: 'published',
      afterStatus: data.status,
    });
    batch.update(doc(db, `calendarEventPrivate/${id}`), { updatedByUid: uid, lastAuditId: auditId, updatedAt: serverTimestamp() });
    batch.set(doc(db, `calendarEvents/${id}`), data);
    return batch.commit();
  }

  function createAnnouncement(db: Firestore, id: string, data: Data, uid = 'admin') {
    const batch = writeBatch(db);
    batch.set(doc(db, `announcementAudits/${id}`), {
      announcementId: id,
      action: 'create',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Created announcement.',
      beforeStatus: null,
      afterStatus: data.status,
    });
    batch.set(doc(db, `announcementPrivate/${id}`), {
      announcementId: id,
      createdByUid: uid,
      updatedByUid: uid,
      lastAuditId: id,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `announcements/${id}`), data);
    return batch.commit();
  }

  async function stored(path: string): Promise<Data> {
    let data: Data = {};
    await env.withSecurityRulesDisabled(async (context) => {
      data = (await getDoc(doc(context.firestore(), path))).data() as Data;
    });
    return data;
  }

  function updateAnnouncement(db: Firestore, id: string, before: Data, data: Data, uid = 'admin') {
    const auditId = nextAudit();
    const batch = writeBatch(db);
    batch.set(doc(db, `announcementAudits/${auditId}`), {
      announcementId: id,
      action: 'update',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Updated announcement.',
      beforeStatus: 'published',
      afterStatus: 'published',
    });
    batch.update(doc(db, `announcementPrivate/${id}`), { updatedByUid: uid, lastAuditId: auditId, updatedAt: serverTimestamp() });
    batch.set(doc(db, `announcements/${id}`), { ...before, ...data, createdAt: before.createdAt, updatedAt: serverTimestamp() });
    return batch.commit();
  }

  it('lets event publishers relate an event to a standing committee or a current local group', async () => {
    await assertSucceeds(createEvent(as('publisher'), 'evt-standing', calendarEvent({ groupId: 'activities' })));
    await assertSucceeds(createEvent(as('publisher'), 'evt-local', calendarEvent({ groupId: CURRENT })));
    await assertSucceeds(createEvent(as('publisher'), 'evt-none', calendarEvent()));
  });

  it('refuses unknown groups, lapsed local profiles, malformed ids and non-publishers', async () => {
    await assertFails(createEvent(as('publisher'), 'evt-unknown', calendarEvent({ groupId: 'local-not-listed' })));
    await assertFails(createEvent(as('publisher'), 'evt-lapsed', calendarEvent({ groupId: LAPSED })));
    await assertFails(createEvent(as('publisher'), 'evt-bad', calendarEvent({ groupId: 'Not A Group' })));
    await assertFails(createEvent(as('publisher'), 'evt-type', calendarEvent({ groupId: 7 })));
    await assertFails(createEvent(as('member'), 'evt-member', calendarEvent({ groupId: 'activities' }), 'member'));
    await assertFails(createEvent(as('organizer'), 'evt-org', calendarEvent({ groupId: 'activities' }), 'organizer'));
  });

  it('keeps a lapsed related group on later edits but refuses switching to one', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), `organizationPublicGroups/${LAPSED}`), { groupId: LAPSED, visibleUntil: '2099-01-01' });
    });
    await assertSucceeds(createEvent(as('publisher'), 'evt-keep', calendarEvent({ groupId: LAPSED })));
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), `organizationPublicGroups/${LAPSED}`), { groupId: LAPSED, visibleUntil: '2020-01-01' });
    });
    const before = await stored('calendarEvents/evt-keep');
    await assertSucceeds(
      updateEvent(as('publisher'), 'evt-keep', { ...before, title: 'Committee planning session (room change)', updatedAt: serverTimestamp() }),
    );

    await assertSucceeds(createEvent(as('publisher'), 'evt-switch', calendarEvent({ groupId: 'activities' })));
    const other = await stored('calendarEvents/evt-switch');
    await assertFails(updateEvent(as('publisher'), 'evt-switch', { ...other, groupId: LAPSED, updatedAt: serverTimestamp() }));
    await assertSucceeds(updateEvent(as('publisher'), 'evt-switch', { ...other, groupId: null, updatedAt: serverTimestamp() }));
  });

  it('lets anyone list a group’s published and cancelled events, never drafts', async () => {
    await assertSucceeds(createEvent(as('publisher'), 'evt-pub', calendarEvent({ groupId: 'activities' })));
    await assertSucceeds(createEvent(as('publisher'), 'evt-draft', calendarEvent({ groupId: 'activities', status: 'draft' })));
    await assertSucceeds(createEvent(as('publisher'), 'evt-other', calendarEvent({ groupId: 'membership' })));

    const related = query(
      collection(anon(), 'calendarEvents'),
      where('groupId', '==', 'activities'),
      where('status', 'in', ['published', 'cancelled']),
    );
    const snap = await assertSucceeds(getDocs(related));
    expect(snap.docs.map((row) => row.id)).toEqual(['evt-pub']);
    await assertFails(getDocs(query(collection(anon(), 'calendarEvents'), where('groupId', '==', 'activities'))));
  });

  it('lets announcement managers relate announcements with the same checks', async () => {
    await assertSucceeds(createAnnouncement(as('admin'), 'ann-standing', announcement({ groupId: 'activities' })));
    await assertSucceeds(createAnnouncement(as('admin'), 'ann-local', announcement({ groupId: CURRENT })));
    await assertFails(createAnnouncement(as('admin'), 'ann-lapsed', announcement({ groupId: LAPSED })));
    await assertFails(createAnnouncement(as('admin'), 'ann-unknown', announcement({ groupId: 'local-not-listed' })));
    await assertFails(createAnnouncement(as('publisher'), 'ann-publisher', announcement({ groupId: 'activities' }), 'publisher'));

    const before = await stored('announcements/ann-standing');
    await assertFails(updateAnnouncement(as('admin'), 'ann-standing', before, { groupId: LAPSED }));
    await assertSucceeds(updateAnnouncement(as('admin'), 'ann-standing', before, { groupId: 'membership' }));
  });

  it('lets anyone list a group’s live announcements, never drafts', async () => {
    await assertSucceeds(
      createAnnouncement(
        as('admin'),
        'ann-live',
        announcement({ groupId: 'activities', publishAt: Timestamp.fromMillis(Date.now() - 60_000) }),
      ),
    );
    await assertSucceeds(
      createAnnouncement(
        as('admin'),
        'ann-draft',
        announcement({ groupId: 'activities', status: 'draft', verificationStatus: 'unverified', verifiedDate: null }),
      ),
    );
    const now = Date.now();
    const live = query(
      collection(anon(), 'announcements'),
      where('status', '==', 'published'),
      where('groupId', '==', 'activities'),
      where('publishAt', '<=', Timestamp.fromMillis(now - 5_000)),
      where('expiresAt', '>', Timestamp.fromMillis(now + 60_000)),
      orderBy('publishAt', 'desc'),
      orderBy('expiresAt', 'desc'),
    );
    const snap = await assertSucceeds(getDocs(live));
    expect(snap.docs.map((row) => row.id)).toEqual(['ann-live']);
  });
});
