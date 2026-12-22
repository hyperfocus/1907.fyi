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
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  armVolunteerAttendanceFaultForTests,
  volunteerAttendanceStore,
} from '../../src/lib/firebase/volunteer-attendance-store';
import { ORGANIZATION_COLLECTIONS as C, grantIdFor } from '../../src/lib/organization/operations/types';
import { attendanceSummary, type AttendanceStatus } from '../../src/lib/volunteers/attendance';
import { VOLUNTEER_TIMEZONE } from '../../src/lib/volunteers/types';

/** Milestone 4B: attendance per registered member per date, against the real rules and production store. */

const PROJECT_ID = 'demo-1907-fyi-attendance';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

const KITCHEN = 'local-kitchen';
const GROUNDS = 'local-grounds';
const COORDINATOR = 'att-coordinator';
const ORGANIZER = 'att-organizer';
const ADMIN = 'att-admin';
const MEMBER = 'att-member';
const OTHER = 'att-other';
const FINDER = 'att-finder';
const REVIEWER = 'att-reviewer';
const GROUNDS_COORDINATOR = 'att-grounds';
const EXPIRED = 'att-expired';

/** Three dates of one repeating Friday kitchen schedule, all in the past. */
const FRIDAY_1 = 'friday-kitchen-2026-11-06';
const FRIDAY_2 = 'friday-kitchen-2026-11-13';
const FRIDAY_3 = 'friday-kitchen-2026-11-20';
const FUTURE = 'friday-kitchen-2030-03-15';
const GROUNDS_DAY = 'grounds-day-2026-11-07';

type Data = Record<string, unknown>;

function opportunity(overrides: Data = {}): Data {
  return {
    title: 'Friday Kitchen Assistance',
    description: 'Help prepare and serve Friday dinner.',
    kind: 'preparation',
    origin: 'independent',
    startDate: '2026-11-06',
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '20:00',
    location: 'Lodge kitchen',
    timezone: VOLUNTEER_TIMEZONE,
    skills: null,
    volunteersRequested: 3,
    confirmedCount: 1,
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
    groupId: KITCHEN,
    serviceScope: 'lodge',
    details: null,
    roles: { cook: { name: 'Kitchen assistant', description: null, capacity: 3, order: 0 } },
    roleConfirmed: { cook: 1 },
    seriesId: 'friday-kitchen',
    registrationClosesAt: Timestamp.fromMillis(Date.parse('2026-11-07T01:00:59Z')),
    hasRegistrationHistory: true,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

/** Eastern wall-clock date and time of an instant, for dates that start relative to now. */
function easternClock(ms: number): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: VOLUNTEER_TIMEZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(ms))
      .map((part) => [part.type, part.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

describe('milestone 4B: attendance', () => {
  let env: RulesTestEnvironment;

  const as = (uid: string): Firestore => env.authenticatedContext(uid).firestore() as unknown as Firestore;
  const anonymous = (): Firestore => env.unauthenticatedContext().firestore() as unknown as Firestore;
  const store = (uid: string) => volunteerAttendanceStore(as(uid));

  async function seed(path: string, data: Data) {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore() as unknown as Firestore, path), data);
    });
  }

  async function read(path: string): Promise<Data | undefined> {
    let value: Data | undefined;
    await env.withSecurityRulesDisabled(async (context) => {
      const snap = await getDoc(doc(context.firestore() as unknown as Firestore, path));
      value = snap.exists() ? snap.data() : undefined;
    });
    return value;
  }

  async function count(path: string): Promise<number> {
    let value = 0;
    await env.withSecurityRulesDisabled(async (context) => {
      value = (await getDocs(collection(context.firestore() as unknown as Firestore, path))).size;
    });
    return value;
  }

  async function grant(uid: string, groupId: string, capabilities: string[], overrides: Data = {}) {
    const now = Timestamp.now();
    await seed(`${C.grants}/${grantIdFor(uid, groupId)}`, {
      uid, groupId, capabilities, status: 'active',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000), revokedAt: null, version: 1,
      lastAuditId: 'oa_seeded_grant', createdAt: now, updatedAt: now, ...overrides,
    });
  }

  async function registration(opportunityId: string, uid: string, status = 'confirmed') {
    await seed(`volunteerOpportunities/${opportunityId}/registrations/${uid}`, {
      opportunityId, uid, status, displayName: `Fictional ${uid}`, roleId: 'cook', lastAuditId: `seed-${uid}`,
      createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });
  }

  /** A hand-built write that skips the store's own checks, to show the rules refuse it on their own. */
  function raw(
    db: Firestore,
    opportunityId: string,
    uid: string,
    change: { status: AttendanceStatus; version: number; previousStatus: AttendanceStatus; actor: string; createdAt?: unknown },
    options: { audit?: boolean; auditId?: string } = {},
  ) {
    const batch = writeBatch(db);
    const auditId = options.auditId ?? `${uid}__v${change.version}`;
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}/attendance/${uid}`), {
      opportunityId, uid, status: change.status, version: change.version, recordedByUid: change.actor,
      recordedAt: serverTimestamp(), lastAuditId: auditId, createdAt: change.createdAt ?? serverTimestamp(), updatedAt: serverTimestamp(),
    });
    if (options.audit !== false) {
      batch.set(doc(db, `volunteerOpportunities/${opportunityId}/attendanceAudits/${auditId}`), {
        opportunityId, uid, version: change.version, status: change.status, previousStatus: change.previousStatus,
        byUid: change.actor, at: serverTimestamp(),
      });
    }
    return batch.commit();
  }

  const first = (actor: string, status: AttendanceStatus = 'attended') => ({ status, version: 1, previousStatus: 'unrecorded' as const, actor });

  beforeAll(async () => {
    env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await env.cleanup();
  });

  beforeEach(async () => {
    armVolunteerAttendanceFaultForTests(null);
    await env.clearFirestore();
    const now = Timestamp.now();
    const account = (uid: string, role = 'member') => ({
      uid, email: `${uid}@example.com`, displayName: `Fictional ${uid}`, photoURL: null, role, createdAt: now, updatedAt: now,
    });
    for (const uid of [COORDINATOR, MEMBER, OTHER, FINDER, REVIEWER, GROUNDS_COORDINATOR, EXPIRED]) {
      await seed(`users/${uid}`, account(uid));
    }
    await seed(`users/${ORGANIZER}`, account(ORGANIZER, 'volunteer-organizer'));
    await seed(`users/${ADMIN}`, account(ADMIN, 'administrator'));
    await seed('organizationSettings/control', { enabled: true });
    await grant(COORDINATOR, KITCHEN, ['record-attendance']);
    await grant(FINDER, KITCHEN, ['find-volunteers']);
    await grant(REVIEWER, KITCHEN, ['review-interest', 'read-group-config']);
    await grant(GROUNDS_COORDINATOR, GROUNDS, ['record-attendance']);
    await grant(EXPIRED, KITCHEN, ['record-attendance'], { expiresAt: Timestamp.fromMillis(Date.now() - 60_000) });
    await seed(`volunteerOpportunities/${FRIDAY_1}`, opportunity());
    await seed(`volunteerOpportunities/${FRIDAY_2}`, opportunity({ startDate: '2026-11-13' }));
    await seed(`volunteerOpportunities/${FRIDAY_3}`, opportunity({ startDate: '2026-11-20' }));
    await seed(`volunteerOpportunities/${FUTURE}`, opportunity({ startDate: '2030-03-15' }));
    await seed(`volunteerOpportunities/${GROUNDS_DAY}`, opportunity({ title: 'Grounds day', groupId: GROUNDS, startDate: '2026-11-07' }));
    for (const id of [FRIDAY_1, FRIDAY_2, FRIDAY_3, FUTURE, GROUNDS_DAY]) await registration(id, MEMBER);
  });

  it('acceptance: three Fridays keep independent attendance, and registrations and staffing are untouched', async () => {
    const before = await read(`volunteerOpportunities/${FRIDAY_1}/registrations/${MEMBER}`);
    const attended = await store(COORDINATOR).record({
      opportunityId: FRIDAY_1, memberUid: MEMBER, actorUid: COORDINATOR, target: 'attended', expectedVersion: 0,
    });
    expect(attended.kind).toBe('recorded');
    const absent = await store(COORDINATOR).record({
      opportunityId: FRIDAY_2, memberUid: MEMBER, actorUid: COORDINATOR, target: 'absent', expectedVersion: 0,
    });
    expect(absent.kind).toBe('recorded');

    expect((await store(MEMBER).get(FRIDAY_1, MEMBER))?.status).toBe('attended');
    expect((await store(MEMBER).get(FRIDAY_2, MEMBER))?.status).toBe('absent');
    expect(await store(MEMBER).get(FRIDAY_3, MEMBER)).toBeNull();

    const list = await store(COORDINATOR).list(FRIDAY_1);
    const roster = await store(COORDINATOR).roster(FRIDAY_1, list);
    expect(attendanceSummary(roster.filter((row) => row.status === 'confirmed').map((row) => row.uid), list)).toEqual({
      registered: 1, attended: 1, absent: 0, unrecorded: 0,
    });
    expect((await store(COORDINATOR).list(FRIDAY_3)).size).toBe(0);

    // One audit per change, nothing else written, and the registration and counts are unchanged.
    expect(await read(`volunteerOpportunities/${FRIDAY_1}/attendanceAudits/${MEMBER}__v1`)).toMatchObject({
      status: 'attended', previousStatus: 'unrecorded', byUid: COORDINATOR, version: 1,
    });
    expect(await count(`volunteerOpportunities/${FRIDAY_1}/attendanceAudits`)).toBe(1);
    expect(await read(`volunteerOpportunities/${FRIDAY_1}/registrations/${MEMBER}`)).toEqual(before);
    expect((await read(`volunteerOpportunities/${FRIDAY_1}`))?.confirmedCount).toBe(1);
    // Nothing about hours exists anywhere in the record.
    expect(Object.keys((await read(`volunteerOpportunities/${FRIDAY_1}/attendance/${MEMBER}`)) ?? {}).sort()).toEqual([
      'createdAt', 'lastAuditId', 'opportunityId', 'recordedAt', 'recordedByUid', 'status', 'uid', 'updatedAt', 'version',
    ]);
  });

  it('corrections move the version by one, keep the full audit history and record who decided', async () => {
    const s = store(ORGANIZER);
    const base = { opportunityId: FRIDAY_1, memberUid: MEMBER, actorUid: ORGANIZER };
    expect((await s.record({ ...base, target: 'attended', expectedVersion: 0 })).kind).toBe('recorded');
    expect((await s.record({ ...base, target: 'absent', expectedVersion: 1 })).kind).toBe('recorded');
    const third = await store(COORDINATOR).record({ ...base, actorUid: COORDINATOR, target: 'unrecorded', expectedVersion: 2 });
    expect(third).toMatchObject({ kind: 'recorded', record: { status: 'unrecorded', version: 3, recordedByUid: COORDINATOR } });
    expect(await read(`volunteerOpportunities/${FRIDAY_1}/attendanceAudits/${MEMBER}__v2`)).toMatchObject({
      status: 'absent', previousStatus: 'attended', byUid: ORGANIZER,
    });
    expect(await read(`volunteerOpportunities/${FRIDAY_1}/attendanceAudits/${MEMBER}__v3`)).toMatchObject({
      status: 'unrecorded', previousStatus: 'absent', byUid: COORDINATOR,
    });
    // Choosing the state that is already stored writes nothing.
    expect(await s.record({ ...base, target: 'unrecorded', expectedVersion: 3 })).toEqual({ kind: 'refused', reason: 'unchanged' });
    expect(await count(`volunteerOpportunities/${FRIDAY_1}/attendanceAudits`)).toBe(3);
  });

  it('a stale page or a second organizer cannot overwrite a newer decision', async () => {
    const base = { opportunityId: FRIDAY_1, memberUid: MEMBER };
    await store(ORGANIZER).record({ ...base, actorUid: ORGANIZER, target: 'attended', expectedVersion: 0 });
    const stale = await store(COORDINATOR).record({ ...base, actorUid: COORDINATOR, target: 'absent', expectedVersion: 0 });
    expect(stale).toMatchObject({ kind: 'conflict', current: { status: 'attended', version: 1 } });
    expect((await read(`volunteerOpportunities/${FRIDAY_1}/attendance/${MEMBER}`))?.status).toBe('attended');
    // The rules refuse the same overwrite without the store's own check.
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, MEMBER, { ...first(COORDINATOR, 'absent') }));
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, MEMBER, { status: 'absent', version: 3, previousStatus: 'attended', actor: COORDINATOR }));
  });

  it('a lost response is confirmed from the server, and a retry never writes twice', async () => {
    const base = { opportunityId: FRIDAY_1, memberUid: MEMBER, actorUid: COORDINATOR, target: 'attended' as const, expectedVersion: 0 };
    armVolunteerAttendanceFaultForTests({ mode: 'after-write' });
    expect(await store(COORDINATOR).record(base)).toMatchObject({ kind: 'recorded', record: { version: 1 } });

    await seed(`volunteerOpportunities/${FRIDAY_2}`, opportunity({ startDate: '2026-11-13' }));
    armVolunteerAttendanceFaultForTests({ mode: 'after-write', readBack: 'fail' });
    const unknown = await store(COORDINATOR).record({ ...base, opportunityId: FRIDAY_2 });
    expect(unknown).toEqual({ kind: 'unconfirmed' });
    // Retrying the same change finds it already applied, and adds no second audit.
    expect(await store(COORDINATOR).record({ ...base, opportunityId: FRIDAY_2 })).toMatchObject({ kind: 'recorded', record: { version: 1 } });
    expect(await count(`volunteerOpportunities/${FRIDAY_2}/attendanceAudits`)).toBe(1);

    armVolunteerAttendanceFaultForTests({ mode: 'before-write' });
    await expect(store(COORDINATOR).record({ ...base, opportunityId: FRIDAY_3 })).rejects.toThrow(/before the write/);
    expect(await read(`volunteerOpportunities/${FRIDAY_3}/attendance/${MEMBER}`)).toBeUndefined();
  });

  it('dates that have not started are refused, with the start computed in Eastern time', async () => {
    expect(
      await store(ORGANIZER).record({ opportunityId: FUTURE, memberUid: MEMBER, actorUid: ORGANIZER, target: 'attended', expectedVersion: 0 }),
    ).toEqual({ kind: 'refused', reason: 'not-started' });
    await assertFails(raw(as(ORGANIZER), FUTURE, MEMBER, first(ORGANIZER)));

    const started = easternClock(Date.now() - 3 * 60_000);
    const later = easternClock(Date.now() + 40 * 60_000);
    await seed('volunteerOpportunities/started-now', opportunity({ startDate: started.date, startTime: started.time, seriesId: null }));
    await seed('volunteerOpportunities/starts-soon', opportunity({ startDate: later.date, startTime: later.time, seriesId: null }));
    await registration('started-now', MEMBER);
    await registration('starts-soon', MEMBER);
    await assertSucceeds(raw(as(ORGANIZER), 'started-now', MEMBER, first(ORGANIZER)));
    await assertFails(raw(as(ORGANIZER), 'starts-soon', MEMBER, first(ORGANIZER)));
    // A grant holder sees no roster before the date starts.
    await seed('volunteerOpportunities/starts-soon', opportunity({ startDate: later.date, startTime: later.time, seriesId: null }));
    await assertFails(getDocs(collection(as(COORDINATOR), 'volunteerOpportunities/starts-soon/registrations')));
  });

  it('nobody records their own attendance, not even an organizer or administrator', async () => {
    await registration(FRIDAY_1, ORGANIZER);
    await registration(FRIDAY_1, COORDINATOR);
    expect(
      await store(ORGANIZER).record({ opportunityId: FRIDAY_1, memberUid: ORGANIZER, actorUid: ORGANIZER, target: 'attended', expectedVersion: 0 }),
    ).toEqual({ kind: 'refused', reason: 'self' });
    await assertFails(raw(as(ORGANIZER), FRIDAY_1, ORGANIZER, first(ORGANIZER)));
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, COORDINATOR, first(COORDINATOR)));
    await assertFails(raw(as(MEMBER), FRIDAY_1, MEMBER, first(MEMBER)));
    // Someone else may.
    await assertSucceeds(raw(as(COORDINATOR), FRIDAY_1, ORGANIZER, first(COORDINATOR)));
    await assertSucceeds(raw(as(ADMIN), FRIDAY_1, MEMBER, first(ADMIN)));
  });

  it('only organizers and the sponsor’s attendance coordinators record attendance', async () => {
    for (const uid of [FINDER, REVIEWER, GROUNDS_COORDINATOR, EXPIRED, OTHER]) {
      await assertFails(raw(as(uid), FRIDAY_1, MEMBER, first(uid)));
    }
    await assertFails(raw(anonymous(), FRIDAY_1, MEMBER, first('nobody')));
    // A grant for one group never reaches another group's dates.
    await assertFails(raw(as(COORDINATOR), GROUNDS_DAY, MEMBER, first(COORDINATOR)));
    await assertSucceeds(raw(as(GROUNDS_COORDINATOR), GROUNDS_DAY, MEMBER, first(GROUNDS_COORDINATOR)));
    // Operations off, a revoked grant and an unsponsored date all end grant access, but not the website role.
    await seed('organizationSettings/control', { enabled: false });
    await assertFails(raw(as(COORDINATOR), FRIDAY_2, MEMBER, first(COORDINATOR)));
    await seed('organizationSettings/control', { enabled: true });
    await grant(COORDINATOR, KITCHEN, ['record-attendance'], { status: 'revoked', revokedAt: Timestamp.now() });
    await assertFails(raw(as(COORDINATOR), FRIDAY_2, MEMBER, first(COORDINATOR)));
    await grant(COORDINATOR, KITCHEN, ['record-attendance']);
    await seed(`volunteerOpportunities/${FRIDAY_2}`, opportunity({ startDate: '2026-11-13', groupId: null }));
    await assertFails(raw(as(COORDINATOR), FRIDAY_2, MEMBER, first(COORDINATOR)));
    await assertSucceeds(raw(as(ORGANIZER), FRIDAY_2, MEMBER, first(ORGANIZER)));
  });

  it('the roster and attendance stay private: members see only their own record', async () => {
    await registration(FRIDAY_1, OTHER);
    await raw(as(COORDINATOR), FRIDAY_1, OTHER, first(COORDINATOR, 'absent'));
    await raw(as(COORDINATOR), FRIDAY_1, MEMBER, first(COORDINATOR));

    await assertSucceeds(getDoc(doc(as(MEMBER), `volunteerOpportunities/${FRIDAY_1}/attendance/${MEMBER}`)));
    await assertFails(getDoc(doc(as(MEMBER), `volunteerOpportunities/${FRIDAY_1}/attendance/${OTHER}`)));
    await assertFails(getDocs(collection(as(MEMBER), `volunteerOpportunities/${FRIDAY_1}/attendance`)));
    await assertFails(getDocs(collection(as(MEMBER), `volunteerOpportunities/${FRIDAY_1}/attendanceAudits`)));
    await assertFails(getDoc(doc(anonymous(), `volunteerOpportunities/${FRIDAY_1}/attendance/${MEMBER}`)));
    for (const uid of [FINDER, REVIEWER, GROUNDS_COORDINATOR, EXPIRED]) {
      await assertFails(getDocs(collection(as(uid), `volunteerOpportunities/${FRIDAY_1}/attendance`)));
      await assertFails(getDocs(collection(as(uid), `volunteerOpportunities/${FRIDAY_1}/registrations`)));
    }
    await assertSucceeds(getDocs(query(collection(as(COORDINATOR), `volunteerOpportunities/${FRIDAY_1}/registrations`), where('status', '==', 'confirmed'))));
    await assertFails(getDocs(collection(as(COORDINATOR), `volunteerOpportunities/${FRIDAY_1}/attendanceAudits`)));
    await assertSucceeds(getDocs(collection(as(ORGANIZER), `volunteerOpportunities/${FRIDAY_1}/attendanceAudits`)));
    await assertSucceeds(getDocs(collection(as(ORGANIZER), `volunteerOpportunities/${FRIDAY_1}/attendance`)));
  });

  it('registration and integrity checks: confirmed sign-up first, paired audit, no deletes or edits', async () => {
    // No registration, or a cancelled one, cannot be recorded for the first time.
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, OTHER, first(COORDINATOR)));
    await registration(FRIDAY_1, OTHER, 'cancelled');
    expect(
      await store(ORGANIZER).record({ opportunityId: FRIDAY_1, memberUid: OTHER, actorUid: ORGANIZER, target: 'attended', expectedVersion: 0 }),
    ).toEqual({ kind: 'refused', reason: 'not-registered' });
    // A coordinator cannot even read a cancelled sign-up that has no attendance.
    await expect(
      store(COORDINATOR).record({ opportunityId: FRIDAY_1, memberUid: OTHER, actorUid: COORDINATOR, target: 'attended', expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, OTHER, first(COORDINATOR)));

    // Not yet recorded is the default, not a first record; the audit is required and must match.
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, MEMBER, first(COORDINATOR, 'unrecorded')));
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, MEMBER, first(COORDINATOR), { audit: false }));
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, MEMBER, first(COORDINATOR), { auditId: 'made-up' }));
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, MEMBER, { ...first(COORDINATOR), actor: ORGANIZER }));
    await assertFails(
      setDoc(doc(as(COORDINATOR), `volunteerOpportunities/${FRIDAY_1}/attendanceAudits/${MEMBER}__v1`), {
        opportunityId: FRIDAY_1, uid: MEMBER, version: 1, status: 'attended', previousStatus: 'unrecorded', byUid: COORDINATOR, at: serverTimestamp(),
      }),
    );

    await assertSucceeds(raw(as(COORDINATOR), FRIDAY_1, MEMBER, first(COORDINATOR)));
    const stored = (await read(`volunteerOpportunities/${FRIDAY_1}/attendance/${MEMBER}`))!;
    // The same state again, a skipped version, or a rewritten createdAt are refused.
    await assertFails(raw(as(ORGANIZER), FRIDAY_1, MEMBER, { status: 'attended', version: 2, previousStatus: 'attended', actor: ORGANIZER, createdAt: stored.createdAt }));
    await assertFails(raw(as(ORGANIZER), FRIDAY_1, MEMBER, { status: 'absent', version: 2, previousStatus: 'attended', actor: ORGANIZER, createdAt: Timestamp.now() }));
    await assertFails(raw(as(ORGANIZER), FRIDAY_1, MEMBER, { status: 'absent', version: 2, previousStatus: 'unrecorded', actor: ORGANIZER, createdAt: stored.createdAt }));
    await assertSucceeds(raw(as(ORGANIZER), FRIDAY_1, MEMBER, { status: 'absent', version: 2, previousStatus: 'attended', actor: ORGANIZER, createdAt: stored.createdAt }));
    await assertFails(deleteDoc(doc(as(ORGANIZER), `volunteerOpportunities/${FRIDAY_1}/attendance/${MEMBER}`)));
    await assertFails(updateDoc(doc(as(ORGANIZER), `volunteerOpportunities/${FRIDAY_1}/attendanceAudits/${MEMBER}__v1`), { status: 'absent' }));
    await assertFails(deleteDoc(doc(as(ADMIN), `volunteerOpportunities/${FRIDAY_1}/attendanceAudits/${MEMBER}__v1`)));
  });

  it('a later cancellation leaves attendance alone and still allows a correction', async () => {
    await store(COORDINATOR).record({ opportunityId: FRIDAY_1, memberUid: MEMBER, actorUid: COORDINATOR, target: 'attended', expectedVersion: 0 });
    await registration(FRIDAY_1, MEMBER, 'cancelled');
    expect((await read(`volunteerOpportunities/${FRIDAY_1}/attendance/${MEMBER}`))?.status).toBe('attended');
    expect(
      await store(COORDINATOR).record({ opportunityId: FRIDAY_1, memberUid: MEMBER, actorUid: COORDINATOR, target: 'absent', expectedVersion: 1 }),
    ).toMatchObject({ kind: 'recorded', record: { status: 'absent', version: 2 } });
  });

  it('cancelled and archived dates take no attendance', async () => {
    await seed(`volunteerOpportunities/${FRIDAY_1}`, opportunity({ status: 'cancelled' }));
    await assertFails(raw(as(ORGANIZER), FRIDAY_1, MEMBER, first(ORGANIZER)));
    await seed(`volunteerOpportunities/${FRIDAY_1}`, opportunity({ status: 'archived' }));
    await assertFails(raw(as(ORGANIZER), FRIDAY_1, MEMBER, first(ORGANIZER)));
    await seed(`volunteerOpportunities/${FRIDAY_1}`, opportunity({ status: 'completed' }));
    await assertSucceeds(raw(as(ORGANIZER), FRIDAY_1, MEMBER, first(ORGANIZER)));
  });

  it('coordinators get only names, roles and attendance: no cancelled sign-ups, audits or other fields', async () => {
    const CANCELLED = 'att-cancelled';
    const CORRECTED = 'att-corrected';
    const registrations = `volunteerOpportunities/${FRIDAY_1}/registrations`;
    await registration(FRIDAY_1, CORRECTED);
    await raw(as(ORGANIZER), FRIDAY_1, CORRECTED, first(ORGANIZER));
    await registration(FRIDAY_1, CORRECTED, 'cancelled');
    await registration(FRIDAY_1, CANCELLED, 'cancelled');

    // Only confirmed sign-ups can be listed; a query that could return cancelled ones is refused.
    await assertFails(getDocs(collection(as(COORDINATOR), registrations)));
    await assertFails(getDocs(query(collection(as(COORDINATOR), registrations), where('status', '==', 'cancelled'))));
    const listed = await getDocs(query(collection(as(COORDINATOR), registrations), where('status', '==', 'confirmed')));
    expect(listed.docs.map((row) => row.id)).toEqual([MEMBER]);
    // A cancelled sign-up is readable only when it already has attendance to correct.
    await assertFails(getDoc(doc(as(COORDINATOR), `${registrations}/${CANCELLED}`)));
    await assertSucceeds(getDoc(doc(as(COORDINATOR), `${registrations}/${CORRECTED}`)));
    // The change history is for website organizers and administrators.
    await assertFails(getDoc(doc(as(COORDINATOR), `volunteerOpportunities/${FRIDAY_1}/attendanceAudits/${CORRECTED}__v1`)));
    await assertFails(getDocs(collection(as(COORDINATOR), `volunteerOpportunities/${FRIDAY_1}/attendanceAudits`)));
    await assertSucceeds(getDocs(collection(as(ADMIN), `volunteerOpportunities/${FRIDAY_1}/attendanceAudits`)));

    // The store keeps uid, name, role and status only, and includes the cancelled member with a record.
    const s = store(COORDINATOR);
    const roster = await s.roster(FRIDAY_1, await s.list(FRIDAY_1));
    expect(roster.map((row) => [row.uid, row.status])).toEqual([[MEMBER, 'confirmed'], [CORRECTED, 'cancelled']]);
    for (const row of roster) expect(Object.keys(row).sort()).toEqual(['displayName', 'roleId', 'status', 'uid']);
    expect(roster[0]).toEqual({ uid: MEMBER, displayName: `Fictional ${MEMBER}`, roleId: 'cook', status: 'confirmed' });
    // That record can still be corrected by the coordinator.
    expect(
      await s.record({ opportunityId: FRIDAY_1, memberUid: CORRECTED, actorUid: COORDINATOR, target: 'absent', expectedVersion: 1 }),
    ).toMatchObject({ kind: 'recorded', record: { version: 2 } });

    // Website volunteer organizers and administrators keep their full access.
    expect((await getDocs(collection(as(ORGANIZER), registrations))).size).toBe(3);
    expect((await getDocs(collection(as(ADMIN), registrations))).size).toBe(3);
    await assertSucceeds(getDoc(doc(as(ORGANIZER), `${registrations}/${CANCELLED}`)));
  });

  it('sponsor reassignment, expiry and revocation end every coordinator read at once', async () => {
    await raw(as(ORGANIZER), FRIDAY_1, MEMBER, first(ORGANIZER));
    const confirmedOnly = (uid: string) =>
      getDocs(query(collection(as(uid), `volunteerOpportunities/${FRIDAY_1}/registrations`), where('status', '==', 'confirmed')));
    const reads = (uid: string): Array<() => Promise<unknown>> => [
      () => confirmedOnly(uid),
      () => getDoc(doc(as(uid), `volunteerOpportunities/${FRIDAY_1}/registrations/${MEMBER}`)),
      () => getDocs(collection(as(uid), `volunteerOpportunities/${FRIDAY_1}/attendance`)),
      () => getDoc(doc(as(uid), `volunteerOpportunities/${FRIDAY_1}/attendance/${MEMBER}`)),
    ];
    for (const read of reads(COORDINATOR)) await assertSucceeds(read());
    for (const read of reads(GROUNDS_COORDINATOR)) await assertFails(read());
    for (const read of reads(EXPIRED)) await assertFails(read());

    // The date moves to the grounds group: the kitchen coordinator loses it, the grounds one gains it.
    await seed(`volunteerOpportunities/${FRIDAY_1}`, opportunity({ groupId: GROUNDS }));
    for (const read of reads(COORDINATOR)) await assertFails(read());
    for (const read of reads(GROUNDS_COORDINATOR)) await assertSucceeds(read());
    await assertFails(raw(as(COORDINATOR), FRIDAY_1, MEMBER, { status: 'absent', version: 2, previousStatus: 'attended', actor: COORDINATOR }));
    await seed(`volunteerOpportunities/${FRIDAY_1}`, opportunity());
    for (const read of reads(COORDINATOR)) await assertSucceeds(read());

    // Revoked, expired, or operations switched off: nothing is readable.
    await grant(COORDINATOR, KITCHEN, ['record-attendance'], { status: 'revoked', revokedAt: Timestamp.now() });
    for (const read of reads(COORDINATOR)) await assertFails(read());
    await grant(COORDINATOR, KITCHEN, ['record-attendance'], { expiresAt: Timestamp.fromMillis(Date.now() - 1_000) });
    for (const read of reads(COORDINATOR)) await assertFails(read());
    await grant(COORDINATOR, KITCHEN, ['record-attendance']);
    await seed('organizationSettings/control', { enabled: false });
    for (const read of reads(COORDINATOR)) await assertFails(read());
  });

  it('opens with the start of the day in Eastern time when the start time is unknown', async () => {
    const today = easternClock(Date.now()).date;
    const tomorrow = easternClock(Date.now() + 86_400_000).date;
    await seed('volunteerOpportunities/today-unknown', opportunity({ startDate: today, timeKnown: false, startTime: null, endTime: null, seriesId: null }));
    await seed('volunteerOpportunities/tomorrow-unknown', opportunity({ startDate: tomorrow, timeKnown: false, startTime: null, endTime: null, seriesId: null }));
    await registration('today-unknown', MEMBER);
    await registration('tomorrow-unknown', MEMBER);
    await assertSucceeds(raw(as(ORGANIZER), 'today-unknown', MEMBER, first(ORGANIZER)));
    await assertFails(raw(as(ORGANIZER), 'tomorrow-unknown', MEMBER, first(ORGANIZER)));
    expect(
      await store(ORGANIZER).record({ opportunityId: 'tomorrow-unknown', memberUid: MEMBER, actorUid: ORGANIZER, target: 'attended', expectedVersion: 0 }),
    ).toEqual({ kind: 'refused', reason: 'not-started' });
  });
});
