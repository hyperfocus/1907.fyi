import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import type { NotificationsConfig } from './config.js';
import { parseCursor, type Cursor } from './cursor.js';
import type { DocData, NotificationDb } from './db.js';
import { occurrenceDeliveryKey } from './deliver.js';
import type { FcmAdapter, FcmMessage } from './fcm.js';
import { createMemoryDb } from './memory-db.js';
import { runTick } from './processor.js';
import { deliveryDocumentId, reminderWorkDocumentId, type ReminderOffset } from './shared/types.js';
import { toDate, toInstant } from './time.js';

const NOW = new Date('2026-06-15T15:00:00.000Z');
/** opp1 in `dueWorld` starts 2026-06-15 11:30 America/New_York. */
const OPP1_START = new Date('2026-06-15T15:30:00.000Z');
/** `futureWorld` and `calendarWorld` start 2026-06-20 18:00 America/New_York. */
const FUTURE_START = new Date('2026-06-20T22:00:00.000Z');

function later(ms: number): Date {
  return new Date(NOW.getTime() + ms);
}

function testConfig(overrides: Partial<NotificationsConfig> = {}): NotificationsConfig {
  return {
    projectId: 'fyi-7fa4a',
    dryRun: false,
    killSwitch: false,
    maxDeliveriesPerTick: 50,
    maxReconcileBatch: 40,
    leaseSeconds: 90,
    region: '',
    authMode: 'test',
    httpMode: 'combined',
    testSecret: 'test-secret',
    oidcAudience: null,
    oidcEmail: null,
    port: 0,
    leaseOwner: 'tester',
    ...overrides,
  };
}

function adapter(send: FcmAdapter['send'] = async () => 'id'): { fcm: FcmAdapter; sends: FcmMessage[] } {
  const sends: FcmMessage[] = [];
  return {
    sends,
    fcm: {
      async send(message) {
        sends.push({ ...message });
        return send(message);
      },
    },
  };
}

function tick(db: NotificationDb, fcm: FcmAdapter, now: Date, config: NotificationsConfig = testConfig()) {
  return runTick({ db, fcm, config, now: () => now });
}

async function until(condition: () => boolean): Promise<void> {
  for (let spin = 0; spin < 5_000 && !condition(); spin += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!condition()) throw new Error('condition never became true');
}

async function cursor(db: NotificationDb, field: string): Promise<Cursor | null> {
  return parseCursor((await db.get('notificationOps/control'))?.data[field]);
}

function prefs(offsets: ReminderOffset[], extra: DocData = {}): DocData {
  return {
    masterEnabled: true,
    pushOptIn: false,
    quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
    categories: {
      volunteerCommitments: { enabled: true, offsets },
      savedCalendarEvents: { enabled: true, offsets },
    },
    ...extra,
  };
}

function opportunity(startDate: string, startTime: string, extra: DocData = {}): DocData {
  return { title: 'Kitchen help', status: 'open', startDate, startTime, timeKnown: true, demonstration: false, ...extra };
}

/** opp1 is due now for a 1h reminder, with push to one device. */
function dueWorld(): Record<string, DocData> {
  return {
    'volunteerOpportunities/opp1': opportunity('2026-06-15', '11:30'),
    'volunteerOpportunities/opp1/registrations/u1': { uid: 'u1', opportunityId: 'opp1', status: 'confirmed', updatedAt: NOW },
    'users/u1/notificationPreferences/settings': prefs(['1h'], { pushOptIn: true }),
    'users/u1/notificationDevices/dev1': {
      token: 'fcm-token-do-not-log',
      deliveryAuth: 'ab'.repeat(32),
      enabled: true,
    },
  };
}

function calendarWorld(bookmarks: string[] = ['u1']): Record<string, DocData> {
  const docs: Record<string, DocData> = {
    'calendarEvents/ev1': {
      title: 'Lodge supper',
      status: 'published',
      startDate: '2026-06-20',
      startTime: '18:00',
      timeKnown: true,
      repeats: 'none',
      exceptionDates: [],
      demonstration: false,
      updatedAt: later(-86_400_000),
    },
  };
  for (const uid of bookmarks) {
    docs[`users/${uid}/savedItems/calendar_ev1`] = { type: 'calendar', sourceId: 'ev1', savedAt: later(-3_600_000) };
    docs[`users/${uid}/notificationPreferences/settings`] = prefs(['1d'], { updatedAt: later(-86_400_000) });
  }
  return docs;
}

function reminderWork(fields: {
  uid: string;
  sourceId: string;
  offset: ReminderOffset;
  status: 'pending' | 'claimed' | 'done';
  dueAt: Date;
  eventStartAt: Date;
  leaseOwner?: string | null;
  leaseExpiresAt?: Date | null;
  claimGeneration?: number;
}): DocData {
  return {
    uid: fields.uid,
    type: 'volunteer_reminder',
    category: 'volunteerCommitments',
    sourceType: 'volunteer',
    sourceId: fields.sourceId,
    occurrenceId: null,
    offset: fields.offset,
    dueAt: fields.dueAt,
    eventStartAt: fields.eventStartAt,
    status: fields.status,
    leaseOwner: fields.leaseOwner ?? null,
    leaseExpiresAt: fields.leaseExpiresAt ?? null,
    claimGeneration: fields.claimGeneration ?? 0,
    attemptCount: 0,
    titleHint: 'Kitchen help',
    href: `/volunteer/opportunity/?id=${fields.sourceId}`,
    createdAt: later(-3_600_000),
    updatedAt: later(-3_600_000),
  };
}

/** Park both registration scans past every row so a test can exercise delivery-time checks alone. */
function parkedRegistrationScans(): DocData {
  const parked = { seconds: Math.floor(NOW.getTime() / 1000) + 86_400, nanoseconds: 0, path: 'volunteerOpportunities/zzz/registrations/zzz', child: null };
  return { registrationsCursor: parked, registrationsRepairCursor: parked };
}

/** 2,000 registrations on a past opportunity, each with a distinct updatedAt before NOW. */
function historicalRegistrations(count = 2_000): Record<string, DocData> {
  const docs: Record<string, DocData> = {
    'volunteerOpportunities/oppOld': opportunity('2026-01-10', '18:00', { status: 'completed' }),
  };
  for (let index = 0; index < count; index += 1) {
    const uid = `h${String(index).padStart(4, '0')}`;
    docs[`volunteerOpportunities/oppOld/registrations/${uid}`] = {
      uid,
      opportunityId: 'oppOld',
      status: 'confirmed',
      updatedAt: later(-(count + 1_000 - index) * 1_000),
    };
  }
  return docs;
}

/** A registration saved after the history, for an opportunity 90 minutes out, with a 15-minute reminder. */
async function addFreshRegistration(db: NotificationDb, savedAt: Date): Promise<string> {
  await db.set('volunteerOpportunities/oppNew', opportunity('2026-06-15', '12:30'));
  await db.set('users/fresh/notificationPreferences/settings', prefs(['15m']));
  await db.set('volunteerOpportunities/oppNew/registrations/fresh', {
    uid: 'fresh',
    opportunityId: 'oppNew',
    status: 'confirmed',
    updatedAt: savedAt,
  });
  return reminderWorkDocumentId({ uid: 'fresh', type: 'volunteer_reminder', sourceId: 'oppNew', offset: '15m' });
}

describe('reconcile high-water marks and cursors', () => {
  it('keeps the high-water mark on a short page and then reads only the new row after 2,000 historical rows', async () => {
    const db = createMemoryDb(historicalRegistrations());
    const { fcm } = adapter();
    const config = testConfig({ maxReconcileBatch: 500 });
    for (let pass = 0; pass < 4; pass += 1) {
      expect((await tick(db, fcm, NOW, config)).registrationsReconciled).toBe(500);
    }
    const caughtUp = await cursor(db, 'registrationsCursor');
    expect(caughtUp?.path).toBe('volunteerOpportunities/oppOld/registrations/h1999');

    const idle = await tick(db, fcm, later(30_000), config);
    expect(idle.registrationsReconciled).toBe(0);
    expect(idle.freshReconciled).toBe(0);
    expect(await cursor(db, 'registrationsCursor')).toEqual(caughtUp);

    const workId = await addFreshRegistration(db, later(60_000));
    const next = await tick(db, fcm, later(120_000), config);
    expect(next.registrationsReconciled).toBe(1);
    const work = await db.get(`reminderWork/${workId}`);
    expect(work?.data.status).toBe('pending');
    expect(toDate(work?.data.dueAt)?.toISOString()).toBe('2026-06-15T16:15:00.000Z');
    expect((await cursor(db, 'registrationsCursor'))?.path).toBe('volunteerOpportunities/oppNew/registrations/fresh');
  });

  it('schedules a new 15-minute reminder on the next tick while 2,000 historical rows are still catching up', async () => {
    const db = createMemoryDb(historicalRegistrations());
    const { fcm } = adapter();
    const first = await tick(db, fcm, NOW);
    expect(first.registrationsReconciled).toBe(40);

    const workId = await addFreshRegistration(db, later(60_000));
    const second = await tick(db, fcm, later(120_000));
    expect(second.registrationsReconciled).toBe(40);
    expect(second.freshReconciled).toBeGreaterThanOrEqual(1);
    expect((await cursor(db, 'registrationsCursor'))?.path).toBe('volunteerOpportunities/oppOld/registrations/h0079');
    const work = await db.get(`reminderWork/${workId}`);
    expect(work?.data.status).toBe('pending');
    expect(toDate(work?.data.dueAt)?.toISOString()).toBe('2026-06-15T16:15:00.000Z');
  });

  it('neither revisits nor skips rows whose timestamps are identical or differ below a millisecond', async () => {
    const seconds = Math.floor(NOW.getTime() / 1000) - 3_600;
    const stamp = (nanoseconds: number) => ({ seconds, nanoseconds });
    const row = (uid: string, nanoseconds: number) => ({ uid, opportunityId: 'oppF', status: 'confirmed', updatedAt: stamp(nanoseconds) });
    const db = createMemoryDb({
      'volunteerOpportunities/oppF': opportunity('2026-06-20', '18:00'),
      // ub and ua share a millisecond; ua sorts first by path but is later by nanoseconds.
      'volunteerOpportunities/oppF/registrations/ub': row('ub', 100_000_200),
      'volunteerOpportunities/oppF/registrations/ua': row('ua', 100_000_900),
      'volunteerOpportunities/oppF/registrations/uc': row('uc', 100_000_900),
      'volunteerOpportunities/oppF/registrations/ud': row('ud', 100_000_901),
    });
    const { fcm } = adapter();
    const config = testConfig({ maxReconcileBatch: 1 });
    const visited: Array<[string | undefined, number | undefined]> = [];
    for (let pass = 0; pass < 4; pass += 1) {
      expect((await tick(db, fcm, NOW, config)).registrationsReconciled).toBe(1);
      const current = await cursor(db, 'registrationsCursor');
      visited.push([current?.path.split('/').pop(), current?.nanoseconds]);
    }
    expect(visited).toEqual([
      ['ub', 100_000_200],
      ['ua', 100_000_900],
      ['uc', 100_000_900],
      ['ud', 100_000_901],
    ]);
    const end = await cursor(db, 'registrationsCursor');
    expect(end?.seconds).toBe(seconds);
    expect((await tick(db, fcm, NOW, config)).registrationsReconciled).toBe(0);
    expect(await cursor(db, 'registrationsCursor')).toEqual(end);
  });

  it('reads Admin SDK timestamps and stored cursors at nanosecond precision', () => {
    expect(toInstant(new Timestamp(1_781_000_000, 123_456_789))).toEqual({ seconds: 1_781_000_000, nanoseconds: 123_456_789 });
    expect(toInstant(new Date('2026-06-15T15:00:00.123Z'))).toEqual({ seconds: 1_781_535_600, nanoseconds: 123_000_000 });
    expect(parseCursor({ seconds: 5, nanoseconds: 999_999_999, path: 'a/b', child: null })).toEqual({
      seconds: 5,
      nanoseconds: 999_999_999,
      path: 'a/b',
      child: null,
    });
    expect(parseCursor('1781535600123|a/b')).toEqual({ seconds: 1_781_535_600, nanoseconds: 123_000_000, path: 'a/b', child: null });
    expect(parseCursor({ seconds: 5, nanoseconds: 1_000_000_000, path: 'a/b' })).toBeNull();
  });

  it('re-reconciles bookmarks through the calendar change watermark when an event moves', async () => {
    const db = createMemoryDb(calendarWorld());
    const { fcm } = adapter();
    await tick(db, fcm, NOW);
    const workId = reminderWorkDocumentId({ uid: 'u1', type: 'event_reminder', sourceId: 'ev1', offset: '1d' });
    expect(toDate((await db.get(`reminderWork/${workId}`))?.data.eventStartAt)?.toISOString()).toBe(FUTURE_START.toISOString());

    await db.update('calendarEvents/ev1', { startTime: '19:00', updatedAt: later(60_000) });
    const moved = await tick(db, fcm, later(120_000));
    expect(moved.savedItemsReconciled).toBe(0);
    expect(moved.sourceChangesReconciled).toBe(1);
    const work = await db.get(`reminderWork/${workId}`);
    expect(toDate(work?.data.eventStartAt)?.toISOString()).toBe('2026-06-20T23:00:00.000Z');
    const inbox = await db.query({ collection: 'users/u1/notifications' });
    expect(inbox.map((row) => row.data.type)).toEqual(['schedule_change']);
    expect((await cursor(db, 'calendarEventsCursor'))?.path).toBe('calendarEvents/ev1');
  });

  it('re-reconciles a member through the preference watermark when offsets change', async () => {
    const db = createMemoryDb(calendarWorld());
    const { fcm } = adapter();
    await tick(db, fcm, NOW);
    const oneDay = reminderWorkDocumentId({ uid: 'u1', type: 'event_reminder', sourceId: 'ev1', offset: '1d' });
    const twoHours = reminderWorkDocumentId({ uid: 'u1', type: 'event_reminder', sourceId: 'ev1', offset: '2h' });
    expect((await db.get(`reminderWork/${oneDay}`))?.data.status).toBe('pending');

    await db.set('users/u1/notificationPreferences/settings', prefs(['2h'], { updatedAt: later(60_000) }));
    const changed = await tick(db, fcm, later(120_000));
    expect(changed.preferenceChangesReconciled).toBe(1);
    expect((await db.get(`reminderWork/${oneDay}`))?.data.status).toBe('cancelled');
    expect((await db.get(`reminderWork/${twoHours}`))?.data.status).toBe('pending');
  });

  it('bounds one source fan-out per tick and resumes from the dependent sub-cursor', async () => {
    const uids = Array.from({ length: 12 }, (_, index) => `u${String(index).padStart(2, '0')}`);
    const db = createMemoryDb(calendarWorld(uids));
    const { fcm } = adapter();
    const config = testConfig({ maxReconcileBatch: 8 });
    await tick(db, fcm, NOW, config);
    await tick(db, fcm, later(30_000), config);

    await db.update('calendarEvents/ev1', { startTime: '19:00', updatedAt: later(60_000) });
    const first = await tick(db, fcm, later(120_000), config);
    expect(first.sourceChangesReconciled).toBe(8);
    const partway = await cursor(db, 'calendarEventsCursor');
    expect(partway?.path).toBe('calendarEvents/ev1');
    expect(partway?.child).toBe('users/u07/savedItems/calendar_ev1');

    const second = await tick(db, fcm, later(150_000), config);
    expect(second.sourceChangesReconciled).toBe(4);
    expect((await cursor(db, 'calendarEventsCursor'))?.child).toBeNull();
    expect((await tick(db, fcm, later(180_000), config)).sourceChangesReconciled).toBe(0);
  });
});

describe('delivery validation and concurrency', () => {
  it('does not let reconcile overwrite a reminder another worker holds a live lease on', async () => {
    const workId = reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'oppF', offset: '1d' });
    const oldStart = new Date('2026-06-20T21:00:00.000Z');
    const db = createMemoryDb({
      'volunteerOpportunities/oppF': opportunity('2026-06-20', '18:00'),
      'volunteerOpportunities/oppF/registrations/u1': { uid: 'u1', opportunityId: 'oppF', status: 'confirmed', updatedAt: later(-60_000) },
      'users/u1/notificationPreferences/settings': prefs(['1d']),
      [`reminderWork/${workId}`]: reminderWork({
        uid: 'u1',
        sourceId: 'oppF',
        offset: '1d',
        status: 'claimed',
        dueAt: new Date('2026-06-19T21:00:00.000Z'),
        eventStartAt: oldStart,
        leaseOwner: 'other-worker',
        leaseExpiresAt: later(60_000),
        claimGeneration: 4,
      }),
    });
    const { fcm } = adapter();
    const summary = await tick(db, fcm, NOW);
    expect(summary.registrationsReconciled).toBe(1);
    const held = await db.get(`reminderWork/${workId}`);
    expect(held?.data).toMatchObject({ status: 'claimed', leaseOwner: 'other-worker', claimGeneration: 4 });
    expect(toDate(held?.data.eventStartAt)?.toISOString()).toBe(oldStart.toISOString());

    await tick(db, fcm, later(120_000));
    const released = await db.get(`reminderWork/${workId}`);
    expect(released?.data.status).toBe('pending');
    expect(toDate(released?.data.eventStartAt)?.toISOString()).toBe(FUTURE_START.toISOString());
    expect(toDate(released?.data.dueAt)?.toISOString()).toBe('2026-06-19T22:00:00.000Z');
  });

  it('ignores a late push result from a worker whose lease expired and was reclaimed', async () => {
    const db = createMemoryDb(dueWorld());
    const order: string[] = [];
    let releaseA = () => {};
    let releaseB = () => {};
    const gateA = new Promise<void>((resolve) => (releaseA = resolve));
    const gateB = new Promise<void>((resolve) => (releaseB = resolve));
    const workerA: FcmAdapter = { send: async () => (order.push('a'), await gateA, 'id-a') };
    const workerB: FcmAdapter = { send: async () => (order.push('b'), await gateB, 'id-b') };
    const pushPath = `notificationDeliveries/${deliveryDocumentId(occurrenceDeliveryKey(reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' }), 'volunteer_reminder', OPP1_START), 'push', 'dev1')}`;
    const workPath = `reminderWork/${reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' })}`;

    const a = tick(db, workerA, NOW, testConfig({ leaseOwner: 'tick-a' }));
    await until(() => order.includes('a'));
    // Worker A is stuck inside FCM past its 90-second lease. Worker B recovers and reclaims.
    const b = tick(db, workerB, later(100_000), testConfig({ leaseOwner: 'tick-b' }));
    await until(() => order.includes('b'));
    const reclaimed = await db.get(pushPath);
    expect(reclaimed?.data).toMatchObject({ status: 'claimed', attemptCount: 2 });
    expect(String(reclaimed?.data.leaseOwner)).toMatch(/^tick-b\//);

    releaseA();
    await a;
    const afterLateResult = await db.get(pushPath);
    expect(afterLateResult?.data).toMatchObject({ status: 'claimed', attemptCount: 2 });
    expect(String(afterLateResult?.data.leaseOwner)).toMatch(/^tick-b\//);
    expect((await db.get(workPath))?.data).toMatchObject({ status: 'claimed', claimGeneration: 2 });

    releaseB();
    await b;
    expect((await db.get(pushPath))?.data).toMatchObject({ status: 'sent', attemptCount: 2, leaseOwner: null });
    expect((await db.get(workPath))?.data.status).toBe('done');
    expect(await db.query({ collection: 'users/u1/notifications' })).toHaveLength(1);
  });

  it('does not send while another worker holds a live push claim', async () => {
    const key = occurrenceDeliveryKey(
      reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' }),
      'volunteer_reminder',
      OPP1_START,
    );
    const pushPath = `notificationDeliveries/${deliveryDocumentId(key, 'push', 'dev1')}`;
    const db = createMemoryDb({
      ...dueWorld(),
      [pushPath]: {
        uid: 'u1',
        deliveryKey: key,
        channel: 'push',
        status: 'claimed',
        attemptCount: 1,
        deviceId: 'dev1',
        leaseOwner: 'other-worker',
        leaseExpiresAt: later(60_000),
      },
    });
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, NOW);
    expect(sends).toHaveLength(0);
    expect(summary.failed).toBe(1);
    expect((await db.get(pushPath))?.data).toMatchObject({ status: 'claimed', leaseOwner: 'other-worker', attemptCount: 1 });
  });

  it('reschedules a claimed reminder whose start moved later instead of sending it early', async () => {
    const workId = reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' });
    const db = createMemoryDb({
      ...dueWorld(),
      'volunteerOpportunities/opp1': opportunity('2026-06-15', '13:30'),
      'notificationOps/control': parkedRegistrationScans(),
      [`reminderWork/${workId}`]: reminderWork({
        uid: 'u1',
        sourceId: 'opp1',
        offset: '1h',
        status: 'pending',
        dueAt: later(-60_000),
        eventStartAt: OPP1_START,
      }),
    });
    const { fcm, sends } = adapter();
    const early = await tick(db, fcm, NOW);
    expect(early.rescheduled).toBe(1);
    expect(early.delivered).toBe(0);
    expect(sends).toHaveLength(0);
    const parked = await db.get(`reminderWork/${workId}`);
    expect(parked?.data.status).toBe('pending');
    expect(toDate(parked?.data.dueAt)?.toISOString()).toBe('2026-06-15T16:30:00.000Z');
    expect(toDate(parked?.data.eventStartAt)?.toISOString()).toBe('2026-06-15T17:30:00.000Z');

    const onTime = await tick(db, fcm, new Date('2026-06-15T16:30:00.000Z'));
    expect(onTime.delivered).toBe(1);
    const inbox = await db.query({ collection: 'users/u1/notifications' });
    expect(inbox.map((row) => row.data.deliveryKey)).toEqual([`${workId}_20260615T1730Z`]);
  });

  it('skips a volunteer cancellation notice when the member is no longer confirmed', async () => {
    const workId = reminderWorkDocumentId({ uid: 'u2', type: 'volunteer_cancellation', sourceId: 'opp2' });
    const db = createMemoryDb({
      'volunteerOpportunities/opp2': opportunity('2026-06-20', '09:00', {
        status: 'cancelled',
        cancellationNotice: 'Rain is expected.',
      }),
      'volunteerOpportunities/opp2/registrations/u2': { uid: 'u2', opportunityId: 'opp2', status: 'cancelled', updatedAt: NOW },
      'notificationOps/control': parkedRegistrationScans(),
      [`reminderWork/${workId}`]: {
        ...reminderWork({ uid: 'u2', sourceId: 'opp2', offset: '1h', status: 'pending', dueAt: later(-60_000), eventStartAt: NOW }),
        type: 'volunteer_cancellation',
        category: 'volunteerCancellations',
        offset: null,
        eventStartAt: null,
      },
    });
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, NOW);
    expect(summary.cancelled).toBe(1);
    expect(summary.delivered).toBe(0);
    expect(sends).toHaveLength(0);
    expect((await db.get(`reminderWork/${workId}`))?.data.status).toBe('cancelled');
    expect(await db.query({ collection: 'users/u2/notifications' })).toHaveLength(0);
    expect(await db.query({ collection: 'notificationDeliveries' })).toHaveLength(0);
  });

  it('delivers a reminder for a new start even though the earlier start was already sent', async () => {
    const workId = reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' });
    const db = createMemoryDb(dueWorld());
    const { fcm, sends } = adapter();
    expect((await tick(db, fcm, NOW)).delivered).toBe(1);
    expect((await db.get(`reminderWork/${workId}`))?.data.status).toBe('done');

    await db.update('volunteerOpportunities/opp1', { startTime: '13:00', updatedAt: later(60_000) });
    const moved = await tick(db, fcm, later(120_000));
    expect(moved.sourceChangesReconciled).toBe(1);
    const reopened = await db.get(`reminderWork/${workId}`);
    expect(reopened?.data).toMatchObject({ status: 'pending', attemptCount: 0 });
    expect(toDate(reopened?.data.dueAt)?.toISOString()).toBe('2026-06-15T16:00:00.000Z');

    const due = await tick(db, fcm, new Date('2026-06-15T16:00:00.000Z'));
    expect(due.delivered).toBe(1);
    expect(due.duplicates).toBe(0);
    const inbox = await db.query({ collection: 'users/u1/notifications' });
    const reminders = inbox.filter((row) => row.data.type === 'volunteer_reminder').map((row) => row.data.deliveryKey).sort();
    expect(reminders).toEqual([`${workId}_20260615T1530Z`, `${workId}_20260615T1700Z`]);
    expect(inbox.filter((row) => row.data.type === 'schedule_change')).toHaveLength(1);
    expect(sends.filter((send) => send.title === 'Volunteer reminder')).toHaveLength(2);
  });

  it('creates an announcement dispatch once when two ticks overlap', async () => {
    const db = createMemoryDb({
      'announcements/ann1': {
        title: 'Kitchen closed Monday',
        summary: 'The kitchen is closed for cleaning.',
        status: 'published',
        pinned: true,
        publishAt: later(-60_000),
        expiresAt: later(86_400_000),
      },
      'users/a-user': { uid: 'a-user' },
    });
    const { fcm } = adapter();
    const [first, second] = await Promise.all([
      tick(db, fcm, NOW, testConfig({ leaseOwner: 'tick-a' })),
      tick(db, fcm, NOW, testConfig({ leaseOwner: 'tick-b' })),
    ]);
    expect(first.announcementsEnqueued + second.announcementsEnqueued).toBe(1);
    expect(await db.query({ collection: 'users/a-user/notifications' })).toHaveLength(1);
  });
});
