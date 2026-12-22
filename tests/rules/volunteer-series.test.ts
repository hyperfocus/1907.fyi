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
  deleteField,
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
import { registrationClosesAtDate } from '../../src/lib/volunteers/schedule';
import { VOLUNTEER_TIMEZONE } from '../../src/lib/volunteers/types';

/**
 * Recurring volunteer shifts (milestone 2B): each date is its own opportunity sharing a series id.
 * Fictional emulator data only.
 */

const PROJECT_ID = 'demo-1907-fyi';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const SERIES = 'sfridaykitch1';
const FRIDAYS = ['2027-03-05', '2027-03-12', '2027-03-19'];

type Data = Record<string, unknown>;

function profile(uid: string, role: string): Data {
  const now = Timestamp.now();
  return { uid, email: `${uid}@example.com`, displayName: uid, photoURL: null, role, createdAt: now, updatedAt: now };
}

function closes(startDate: string, endTime: string | null = '20:00') {
  return Timestamp.fromDate(
    registrationClosesAtDate({ startDate, endDate: null, timeKnown: endTime != null, endTime, timezone: VOLUNTEER_TIMEZONE }),
  );
}

function shift(startDate: string, overrides: Data = {}): Data {
  return {
    title: 'Friday kitchen help',
    description: 'Fictional example: cook, prepare and clean up on Friday evenings.',
    kind: 'preparation',
    origin: 'independent',
    startDate,
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '20:00',
    location: 'Lodge kitchen',
    timezone: VOLUNTEER_TIMEZONE,
    skills: null,
    volunteersRequested: 5,
    confirmedCount: 0,
    status: 'open',
    cancellationNotice: null,
    contactVisibility: 'none',
    contactLabel: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    relatedCalendarEventId: null,
    groupId: null,
    serviceScope: 'lodge',
    details: { instructions: 'Check in at the kitchen door.' },
    roles: {
      cook: { name: 'Cook', description: null, capacity: 2, order: 0 },
      prep: { name: 'Prep helper', description: null, capacity: 2, order: 1 },
      cleanup: { name: 'Cleanup', description: null, capacity: 1, order: 2 },
    },
    roleConfirmed: {},
    seriesId: SERIES,
    registrationClosesAt: closes(startDate),
    hasRegistrationHistory: false,
    ...overrides,
  };
}

const idFor = (date: string, series = SERIES) => `${series}-${date}`;

/** The approved details recorded with the dates on each create audit. */
function template(overrides: Data = {}): Data {
  const { startDate: _start, endDate: _end, status: _status, confirmedCount: _count, roleConfirmed: _confirmed, ...rest } = shift(FRIDAYS[0]!);
  void [_start, _end, _status, _count, _confirmed];
  const { seriesId: _series, registrationClosesAt: _closes, hasRegistrationHistory: _history, cancellationNotice: _notice, ...fields } = rest;
  void [_series, _closes, _history, _notice];
  return {
    ...fields,
    roles: [
      { id: 'cook', name: 'Cook', description: null, capacity: 2 },
      { id: 'prep', name: 'Prep helper', description: null, capacity: 2 },
      { id: 'cleanup', name: 'Cleanup', description: null, capacity: 1 },
    ],
    ...overrides,
  };
}

describe('recurring volunteer shifts', () => {
  let env: RulesTestEnvironment;
  let auditSeq = 0;
  const nextAudit = () => `series-audit-${++auditSeq}`;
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
      await setDoc(doc(db, 'users/organizer'), profile('organizer', 'volunteer-organizer'));
      await setDoc(doc(db, 'users/organizer-2'), profile('organizer-2', 'volunteer-organizer'));
      await setDoc(doc(db, 'users/member-a'), profile('member-a', 'member'));
      await setDoc(doc(db, 'users/member-b'), profile('member-b', 'member'));
      await setDoc(doc(db, 'organizationPublicGroups/local-kitchen-crew'), {
        groupId: 'local-kitchen-crew',
        visibleUntil: '2099-01-01',
      });
    });
  });

  /** A series date's create audit records the plan; `extra` overrides audit or private fields. */
  function create(db: Firestore, id: string, data: Data, extra: { audit?: Data; private?: Data } = {}, byUid = 'organizer') {
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerAudits/${id}`), {
      opportunityId: id,
      action: 'create',
      at: serverTimestamp(),
      byUid,
      summary: 'Created opportunity.',
      beforeStatus: null,
      afterStatus: data.status,
      registrationUid: null,
      registrationStatus: null,
      ...(data.seriesId ? { seriesDates: FRIDAYS, seriesTemplate: template() } : {}),
      ...extra.audit,
    });
    batch.set(doc(db, `volunteerOpportunityPrivate/${id}`), {
      opportunityId: id,
      createdByUid: byUid,
      updatedByUid: byUid,
      lastAuditId: id,
      organizerContactLabel: null,
      ...extra.private,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `volunteerOpportunities/${id}`), { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    return batch.commit();
  }

  function update(db: Firestore, id: string, before: Data, after: Data, privatePatch: Data = {}) {
    const auditId = nextAudit();
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId: id,
      action: 'update',
      at: serverTimestamp(),
      byUid: 'organizer',
      summary: 'Updated opportunity.',
      beforeStatus: before.status,
      afterStatus: after.status,
      registrationUid: null,
      registrationStatus: null,
    });
    batch.update(doc(db, `volunteerOpportunityPrivate/${id}`), {
      updatedByUid: 'organizer',
      lastAuditId: auditId,
      updatedAt: serverTimestamp(),
      ...privatePatch,
    });
    batch.set(doc(db, `volunteerOpportunities/${id}`), { ...after, createdAt: before.createdAt, updatedAt: serverTimestamp() });
    return batch.commit();
  }

  function register(db: Firestore, uid: string, id: string, before: Data, roleId: string, extra: Data = {}) {
    const auditId = nextAudit();
    const nextCount = Number(before.confirmedCount) + 1;
    const nextStatus = nextCount >= Number(before.volunteersRequested) ? 'filled' : 'open';
    const confirmed = Number((before.roleConfirmed as Record<string, number>)[roleId] ?? 0);
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerOpportunities/${id}/registrations/${uid}`), {
      opportunityId: id,
      uid,
      status: 'confirmed',
      displayName: uid,
      roleId,
      lastAuditId: auditId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, `volunteerOpportunities/${id}`), {
      confirmedCount: nextCount,
      status: nextStatus,
      hasRegistrationHistory: true,
      updatedAt: serverTimestamp(),
      [`roleConfirmed.${roleId}`]: confirmed + 1,
      ...extra,
    });
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId: id,
      action: 'register',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Registration confirmed.',
      beforeStatus: before.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'confirmed',
    });
    return batch.commit();
  }

  function cancel(db: Firestore, uid: string, id: string, before: Data, roleId: string) {
    const auditId = nextAudit();
    const nextStatus = before.status === 'cancelled' ? 'cancelled' : 'open';
    const left = Number((before.roleConfirmed as Record<string, number>)[roleId]) - 1;
    const batch = writeBatch(db);
    batch.update(doc(db, `volunteerOpportunities/${id}/registrations/${uid}`), {
      status: 'cancelled',
      lastAuditId: auditId,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, `volunteerOpportunities/${id}`), {
      confirmedCount: Number(before.confirmedCount) - 1,
      status: nextStatus,
      updatedAt: serverTimestamp(),
      [`roleConfirmed.${roleId}`]: left > 0 ? left : deleteField(),
    });
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId: id,
      action: 'cancel-registration',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Registration cancelled.',
      beforeStatus: before.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'cancelled',
    });
    return batch.commit();
  }

  async function stored(path: string): Promise<Data | undefined> {
    let data: Data | undefined;
    await env.withSecurityRulesDisabled(async (context) => {
      data = (await getDoc(doc(context.firestore(), path))).data() as Data | undefined;
    });
    return data;
  }

  async function seedSeries(status = 'open') {
    for (const date of FRIDAYS) await assertSucceeds(create(as('organizer'), idFor(date), shift(date, { status })));
  }

  describe('creating dates', () => {
    it('creates each date as its own opportunity with the series plan on the private record', async () => {
      await seedSeries();
      for (const date of FRIDAYS) {
        expect((await stored(`volunteerOpportunities/${idFor(date)}`))?.seriesId).toBe(SERIES);
        expect((await stored(`volunteerAudits/${idFor(date)}`))?.seriesDates).toEqual(FRIDAYS);
      }
    });

    it('refuses creating the same date twice, by the same or another organizer', async () => {
      await seedSeries('draft');
      await assertFails(create(as('organizer'), idFor(FRIDAYS[0]!), shift(FRIDAYS[0]!, { status: 'draft' })));
      await assertFails(
        create(as('organizer-2'), idFor(FRIDAYS[0]!), shift(FRIDAYS[0]!, { status: 'draft' }), {}, 'organizer-2'),
      );
      expect((await stored(`volunteerOpportunityPrivate/${idFor(FRIDAYS[0]!)}`))?.createdByUid).toBe('organizer');
    });

    it('refuses a document id that does not name the series and date', async () => {
      const organizer = as('organizer');
      await assertFails(create(organizer, idFor('2027-03-06'), shift(FRIDAYS[0]!)));
      await assertFails(create(organizer, 'friday-kitchen', shift(FRIDAYS[0]!)));
      await assertFails(create(organizer, idFor(FRIDAYS[0]!, 'sotherseries1'), shift(FRIDAYS[0]!)));
    });

    it('refuses malformed series ids, multi-day dates and members creating dates', async () => {
      const organizer = as('organizer');
      await assertFails(create(organizer, idFor(FRIDAYS[0]!, 'S-BAD'), shift(FRIDAYS[0]!, { seriesId: 'S-BAD' })));
      await assertFails(create(organizer, idFor(FRIDAYS[0]!), shift(FRIDAYS[0]!, { endDate: '2027-03-06' })));
      await assertFails(create(as('member-a'), idFor(FRIDAYS[0]!), shift(FRIDAYS[0]!), {}, 'member-a'));
    });

    it('limits the private plan to 24 dates and keeps other fields off the private record', async () => {
      const organizer = as('organizer');
      const date = FRIDAYS[0]!;
      const tooMany = Array.from({ length: 25 }, (_, i) => `2027-03-${String(i + 1).padStart(2, '0')}`);
      await assertFails(create(organizer, idFor(date), shift(date), { audit: { seriesDates: tooMany } }));
      await assertFails(create(organizer, idFor(date), shift(date), { private: { seriesDates: FRIDAYS } }));
      await assertSucceeds(create(organizer, idFor(date), shift(date), { audit: { seriesDates: tooMany.slice(0, 24) } }));
      const once = shift('2027-03-06');
      delete once.seriesId;
      await assertSucceeds(create(organizer, 'one-time', once));
    });

    it('records the approved details only with the dates on a create audit', async () => {
      const organizer = as('organizer');
      const date = FRIDAYS[1]!;
      await assertFails(create(organizer, idFor(date), shift(date), { audit: { seriesDates: null } }));
      await assertFails(create(organizer, idFor(date), shift(date), { audit: { seriesTemplate: 'Cook 2, Prep 2' } }));
      await assertFails(create(organizer, idFor(date), shift(date), { private: { seriesTemplate: template() } }));
      const once = shift('2027-03-06');
      delete once.seriesId;
      await assertFails(create(organizer, 'one-time', once, { audit: { seriesTemplate: template() } }));
      await assertSucceeds(create(organizer, idFor(date), shift(date)));
      expect((await stored(`volunteerAudits/${idFor(date)}`))?.seriesTemplate).toEqual(template());
      // The approved details are never on the public date.
      expect(await stored(`volunteerOpportunities/${idFor(date)}`)).not.toHaveProperty('seriesTemplate');
      await assertFails(getDoc(doc(as('member-a'), `volunteerAudits/${idFor(date)}`)));
      await assertFails(
        setDoc(doc(organizer, `volunteerAudits/${idFor(date)}`), { seriesTemplate: template({ location: 'Lodge hall' }) }, { merge: true }),
      );
    });

    it('validates the organizer-only contact label on the private record', async () => {
      const organizer = as('organizer');
      const once = shift(FRIDAYS[0]!);
      delete once.seriesId;
      await assertFails(create(organizer, 'c-email', once, { private: { organizerContactLabel: 'cook@example.com' } }));
      await assertFails(create(organizer, 'c-phone', once, { private: { organizerContactLabel: 'Call 360 555 0100' } }));
      await assertFails(create(organizer, 'c-long', once, { private: { organizerContactLabel: 'x'.repeat(121) } }));
      await assertFails(create(organizer, 'c-type', once, { private: { organizerContactLabel: 42 } }));
      await assertSucceeds(create(organizer, 'c-ok', once, { private: { organizerContactLabel: 'Ask the kitchen lead at the lodge' } }));
    });
  });

  describe('reading dates', () => {
    it('lists published dates of a series to anyone and drafts only to organizers', async () => {
      await seedSeries();
      await assertSucceeds(
        create(as('organizer'), idFor('2027-03-26'), shift('2027-03-26', { status: 'draft' }), {
          audit: { seriesDates: [...FRIDAYS, '2027-03-26'] },
        }),
      );
      const published = await getDocs(
        query(
          collection(anon(), 'volunteerOpportunities'),
          where('seriesId', '==', SERIES),
          where('status', 'in', ['open', 'filled', 'cancelled', 'completed']),
          orderBy('startDate', 'asc'),
        ),
      );
      expect(published.docs.map((row) => row.id)).toEqual(FRIDAYS.map((date) => idFor(date)));
      await assertFails(
        getDocs(query(collection(anon(), 'volunteerOpportunities'), where('seriesId', '==', SERIES), orderBy('startDate'))),
      );
      const all = await getDocs(
        query(collection(as('organizer'), 'volunteerOpportunities'), where('seriesId', '==', SERIES), orderBy('startDate')),
      );
      expect(all.size).toBe(4);
      await assertFails(getDoc(doc(anon(), `volunteerOpportunityPrivate/${idFor(FRIDAYS[0]!)}`)));
      await assertFails(getDoc(doc(as('member-a'), `volunteerOpportunityPrivate/${idFor(FRIDAYS[0]!)}`)));
    });
  });

  describe('registering for individual dates', () => {
    it('keeps registrations and counts separate for each date', async () => {
      await seedSeries();
      const [first, second, third] = FRIDAYS.map((date) => idFor(date));
      let before = (await stored(`volunteerOpportunities/${first}`))!;
      await assertSucceeds(register(as('member-a'), 'member-a', first!, before, 'cook'));
      before = (await stored(`volunteerOpportunities/${second}`))!;
      await assertSucceeds(register(as('member-a'), 'member-a', second!, before, 'cook'));
      before = (await stored(`volunteerOpportunities/${first}`))!;
      await assertSucceeds(register(as('member-b'), 'member-b', first!, before, 'prep'));

      expect((await stored(`volunteerOpportunities/${first}`))?.roleConfirmed).toEqual({ cook: 1, prep: 1 });
      expect((await stored(`volunteerOpportunities/${second}`))?.roleConfirmed).toEqual({ cook: 1 });
      expect((await stored(`volunteerOpportunities/${third}`))?.roleConfirmed).toEqual({});

      // Cancelling one date leaves the other untouched.
      before = (await stored(`volunteerOpportunities/${first}`))!;
      await assertSucceeds(cancel(as('member-a'), 'member-a', first!, before, 'cook'));
      expect((await stored(`volunteerOpportunities/${first}`))?.roleConfirmed).toEqual({ prep: 1 });
      expect((await stored(`volunteerOpportunities/${second}`))?.roleConfirmed).toEqual({ cook: 1 });
      expect((await stored(`volunteerOpportunities/${second}/registrations/member-a`))?.status).toBe('confirmed');
    });

    it('refuses a sign-up that changes or removes the series id', async () => {
      await seedSeries();
      const id = idFor(FRIDAYS[0]!);
      const before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertFails(register(as('member-a'), 'member-a', id, before, 'cook', { seriesId: 'sotherseries1' }));
      await assertFails(register(as('member-a'), 'member-a', id, before, 'cook', { seriesId: deleteField() }));
    });

    it('refuses sign-ups for a cancelled date while the others stay open', async () => {
      await seedSeries();
      const id = idFor(FRIDAYS[1]!);
      const before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertSucceeds(update(as('organizer'), id, before, { ...before, status: 'cancelled', cancellationNotice: 'Kitchen closed this week.' }));
      const cancelled = (await stored(`volunteerOpportunities/${id}`))!;
      await assertFails(register(as('member-a'), 'member-a', id, cancelled, 'cook'));
      const other = (await stored(`volunteerOpportunities/${idFor(FRIDAYS[2]!)}`))!;
      await assertSucceeds(register(as('member-a'), 'member-a', idFor(FRIDAYS[2]!), other, 'cook'));
    });
  });

  describe('editing one date', () => {
    it('never changes the series id or the plan', async () => {
      await seedSeries();
      const id = idFor(FRIDAYS[0]!);
      const before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertFails(update(as('organizer'), id, before, { ...before, seriesId: 'sotherseries1' }));
      const withoutSeries = { ...before };
      delete withoutSeries.seriesId;
      await assertFails(update(as('organizer'), id, before, withoutSeries));
      await assertFails(update(as('organizer'), id, before, { ...before }, { seriesDates: [FRIDAYS[0]!] }));
      await assertFails(update(as('organizer'), id, before, { ...before }, { seriesId: 'sotherseries1' }));
      await assertSucceeds(update(as('organizer'), id, before, { ...before, location: 'Lodge hall kitchen' }));
      expect((await stored(`volunteerAudits/${id}`))?.seriesDates).toEqual(FRIDAYS);
    });

    it('never moves a date, and fixes its times once anyone signs up', async () => {
      await seedSeries();
      const id = idFor(FRIDAYS[0]!);
      let before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertFails(
        update(as('organizer'), id, before, { ...before, startDate: '2027-03-06', registrationClosesAt: closes('2027-03-06') }),
      );
      // Nobody signed up yet: new times are fine.
      await assertSucceeds(
        update(as('organizer'), id, before, { ...before, startTime: '15:00', endTime: '19:00', registrationClosesAt: closes(FRIDAYS[0]!, '19:00') }),
      );
      before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertSucceeds(register(as('member-a'), 'member-a', id, before, 'cook'));
      before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertFails(
        update(as('organizer'), id, before, { ...before, startTime: '16:00', endTime: '20:00', registrationClosesAt: closes(FRIDAYS[0]!) }),
      );
      await assertFails(update(as('organizer'), id, before, { ...before, timeKnown: false, startTime: null, endTime: null, registrationClosesAt: closes(FRIDAYS[0]!, null) }));
      // Other changes, and cancelling the date, are still allowed.
      await assertSucceeds(update(as('organizer'), id, before, { ...before, location: 'Lodge hall kitchen' }));
      before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertSucceeds(update(as('organizer'), id, before, { ...before, status: 'cancelled', cancellationNotice: 'Kitchen closed this week.' }));
      const cancelled = (await stored(`volunteerOpportunities/${id}`))!;
      expect(cancelled.confirmedCount).toBe(1);
      expect((await stored(`volunteerOpportunities/${id}/registrations/member-a`))?.status).toBe('confirmed');
    });

    it('refuses members editing a date or the recorded plan', async () => {
      await seedSeries();
      const id = idFor(FRIDAYS[0]!);
      const before = (await stored(`volunteerOpportunities/${id}`))!;
      const member = as('member-a');
      await assertFails(setDoc(doc(member, `volunteerOpportunities/${id}`), { ...before, title: 'Changed by a member' }));
      await assertFails(getDoc(doc(member, `volunteerAudits/${id}`)));
      await assertFails(setDoc(doc(as('organizer'), `volunteerAudits/${id}`), { seriesDates: [FRIDAYS[0]!] }, { merge: true }));
    });

    it('stays within the rules expression limit for the largest recurring date', async () => {
      const ids = Array.from({ length: 6 }, (_, i) => `role-${i}-${'x'.repeat(33)}`);
      const roles = Object.fromEntries(
        ids.map((id, i) => [id, { name: `${i}${'a'.repeat(79)}`, description: 'a'.repeat(500), capacity: i === 0 ? 495 : 1, order: i }]),
      );
      const details = Object.fromEntries(['tasks', 'physical', 'age', 'supplies', 'dress', 'instructions'].map((key) => [key, 'a'.repeat(1000)]));
      const date = FRIDAYS[0]!;
      const id = idFor(date);
      const largest = shift(date, {
        origin: 'lodge-official',
        sourceUrl: 'https://example.org/notice',
        sourceType: 'lodge-notice',
        verificationStatus: 'verified',
        verifiedDate: '2027-01-02',
        contactVisibility: 'public',
        contactLabel: 'Ask the House Committee',
        groupId: 'local-kitchen-crew',
        serviceScope: 'community',
        volunteersRequested: 500,
        roles,
        details,
      });
      await assertSucceeds(
        create(as('organizer'), id, largest, {
          audit: {
            seriesDates: Array.from({ length: 24 }, (_, i) => (i === 0 ? date : `2027-09-${String(i).padStart(2, '0')}`)),
            seriesTemplate: template({ roles: Object.entries(roles).map(([roleId, role]) => ({ id: roleId, ...role })), details }),
          },
        }),
      );
      let before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertSucceeds(register(as('member-a'), 'member-a', id, before, ids[5]!));
      before = (await stored(`volunteerOpportunities/${id}`))!;
      const rewritten = Object.fromEntries(
        ids.map((roleId, i) => [roleId, { name: `${i}${'b'.repeat(79)}`, description: 'b'.repeat(500), capacity: i === 0 ? 494 : 1, order: 5 - i }]),
      );
      await assertSucceeds(
        update(as('organizer'), id, before, {
          ...before,
          volunteersRequested: 499,
          roles: rewritten,
          details: Object.fromEntries(Object.keys(details).map((key) => [key, 'b'.repeat(1000)])),
        }),
      );
      before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertSucceeds(update(as('organizer'), id, before, { ...before, groupId: 'activities' }));
      before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertSucceeds(
        update(as('organizer'), id, before, { ...before, status: 'cancelled', cancellationNotice: 'Kitchen closed this week.' }),
      );
      before = (await stored(`volunteerOpportunities/${id}`))!;
      await assertSucceeds(cancel(as('member-a'), 'member-a', id, before, ids[5]!));
    });
  });
});
