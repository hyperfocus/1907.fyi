import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotificationsConfig } from './config.js';
import { occurrenceDeliveryKey } from './deliver.js';
import { createMemoryDb } from './memory-db.js';
import { runTick } from './processor.js';
import { deliveryDocumentId, reminderWorkDocumentId } from './shared/types.js';
import { nextQuietHoursEnd } from './shared/quiet-hours.js';
import { toDate } from './time.js';
import type { FcmAdapter, FcmMessage } from './fcm.js';
import type { DocData, NotificationDb, QuerySpec } from './db.js';

const NOW = new Date('2026-06-15T15:00:00.000Z');
const QUIET_NOW = new Date('2026-12-17T03:30:00.000Z');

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

function volunteerWorld(now: Date, title = 'Kitchen help'): Record<string, Record<string, unknown>> {
  return {
    'volunteerOpportunities/opp1': {
      title,
      status: 'open',
      startDate: '2026-06-15',
      startTime: '11:30',
      timeKnown: true,
      demonstration: false,
    },
    'volunteerOpportunities/opp1/registrations/u1': {
      uid: 'u1',
      opportunityId: 'opp1',
      status: 'confirmed',
      updatedAt: now,
    },
    'users/u1/notificationPreferences/settings': {
      masterEnabled: true,
      pushOptIn: true,
      quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
      categories: {
        volunteerCommitments: { enabled: true, offsets: ['1h'] },
      },
    },
    'users/u1/notificationDevices/dev1': {
      token: 'fcm-token-do-not-log',
      deliveryAuth: 'ab'.repeat(32),
      enabled: true,
    },
  };
}

function reminderId(): string {
  return reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' });
}

/** opp1 starts 2026-06-15 11:30 America/New_York (15:30Z); reminder delivery keys carry that start. */
const OPP1_START = new Date('2026-06-15T15:30:00.000Z');

function reminderKey(): string {
  return occurrenceDeliveryKey(reminderId(), 'volunteer_reminder', OPP1_START);
}

async function tick(db: NotificationDb, fcm: FcmAdapter, config: NotificationsConfig, now: Date) {
  return runTick({ db, fcm, config, now: () => now });
}

describe('notification processor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns before reconcile when the kill switch is on', async () => {
    const db = createMemoryDb({
      ...volunteerWorld(NOW),
      'notificationOps/control': { killSwitch: true, dryRun: false },
    });
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, testConfig(), NOW);
    expect(summary.killSwitch).toBe(true);
    expect(summary.claimed).toBe(0);
    expect(summary.registrationsReconciled).toBe(0);
    expect(sends).toHaveLength(0);
    expect(await db.get(`reminderWork/${reminderId()}`)).toBeNull();
  });

  it('records a dry run without inbox writes or FCM, then delivers for real', async () => {
    const db = createMemoryDb({
      ...volunteerWorld(NOW),
      'notificationOps/control': { dryRun: true },
    });
    const { fcm, sends } = adapter();
    const dry = await tick(db, fcm, testConfig(), NOW);
    expect(dry.dryRun).toBe(true);
    expect(dry.dryRunRecorded).toBe(1);
    expect(sends).toHaveLength(0);
    expect(await db.get(`reminderWork/${reminderId()}`)).toBeNull();
    const simulatedWork = await db.get(`notificationDryRuns/reminderWork_${reminderId()}`);
    expect(simulatedWork?.data.change).toBe('create');
    expect(simulatedWork?.data.simulatedStatus).toBe('done');
    const inboxId = deliveryDocumentId(reminderKey(), 'inbox');
    expect(await db.get(`notificationDeliveries/${inboxId}`)).toBeNull();
    expect((await db.get(`notificationDryRuns/${inboxId}`))?.data.status).toBe('dry_run');
    expect(await db.query({ collection: 'users/u1/notifications' })).toHaveLength(0);
    expect((await db.get('notificationOps/control'))?.data).toEqual({ dryRun: true });

    await db.set('notificationOps/control', { dryRun: false }, { merge: true });
    const live = await tick(db, fcm, testConfig(), NOW);
    expect(live.dryRun).toBe(false);
    expect(live.delivered).toBe(1);
    expect(sends).toHaveLength(1);
    expect((await db.get(`notificationDeliveries/${inboxId}`))?.data.status).toBe('sent');
    expect((await db.get(`reminderWork/${reminderId()}`))?.data.status).toBe('done');
    expect(await db.query({ collection: 'users/u1/notifications' })).toHaveLength(1);
  });

  it('sends once and does not send again for the same delivery key', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
    vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
    const db = createMemoryDb(volunteerWorld(NOW));
    const { fcm, sends } = adapter();
    const first = await tick(db, fcm, testConfig(), NOW);
    expect(first.delivered).toBe(1);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.title).toBe('Volunteer reminder');
    expect(sends[0]?.href).toBe('/volunteer/opportunity/?id=opp1');
    expect(JSON.stringify(first)).not.toContain('fcm-token-do-not-log');
    expect(logs.join('\n')).not.toContain('fcm-token-do-not-log');

    await db.update(`reminderWork/${reminderId()}`, {
      status: 'pending',
      dueAt: new Date(NOW.getTime() - 1000),
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    const second = await tick(db, fcm, testConfig(), NOW);
    expect(second.duplicates).toBe(1);
    expect(sends).toHaveLength(1);
    const inbox = await db.query({ collection: 'users/u1/notifications' });
    expect(inbox).toHaveLength(1);
    expect(inbox[0]?.data.deliveryKey).toBe(reminderKey());
  });

  it('defers due work until quiet hours end in America/New_York', async () => {
    const quiet = { enabled: true, startMinute: 21 * 60, endMinute: 7 * 60 };
    const db = createMemoryDb({
      'volunteerOpportunities/opp1': {
        title: 'Kitchen help',
        status: 'open',
        startDate: '2026-12-16',
        startTime: '23:00',
        timeKnown: true,
        demonstration: false,
      },
      'volunteerOpportunities/opp1/registrations/u1': {
        uid: 'u1',
        opportunityId: 'opp1',
        status: 'confirmed',
        updatedAt: QUIET_NOW,
      },
      'users/u1/notificationPreferences/settings': {
        masterEnabled: true,
        pushOptIn: false,
        quietHours: quiet,
        categories: { volunteerCommitments: { enabled: true, offsets: ['1h'] } },
      },
    });
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, testConfig(), QUIET_NOW);
    expect(summary.deferred).toBe(1);
    expect(summary.delivered).toBe(0);
    expect(sends).toHaveLength(0);
    const work = await db.get(`reminderWork/${reminderId()}`);
    expect(work?.data.status).toBe('pending');
    expect(toDate(work?.data.dueAt)?.toISOString()).toBe(
      nextQuietHoursEnd(quiet, QUIET_NOW, 'America/New_York').toISOString(),
    );
    expect(await db.query({ collection: 'users/u1/notifications' })).toHaveLength(0);
  });

  it('suppresses election wording and writes no inbox row', async () => {
    const db = createMemoryDb(volunteerWorld(NOW, 'Candidate breakfast'));
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, testConfig(), NOW);
    expect(summary.delivered).toBe(0);
    expect(sends).toHaveLength(0);
    expect(await db.get(`reminderWork/${reminderId()}`)).toBeNull();
    expect(await db.query({ collection: 'users/u1/notifications' })).toHaveLength(0);
  });

  it('returns an expired lease to pending without delivering future work', async () => {
    const id = reminderId();
    const db = createMemoryDb({
      [`reminderWork/${id}`]: {
        uid: 'u1',
        type: 'volunteer_reminder',
        category: 'volunteerCommitments',
        sourceType: 'volunteer',
        sourceId: 'opp1',
        occurrenceId: null,
        offset: '1h',
        dueAt: new Date(NOW.getTime() + 86_400_000),
        eventStartAt: new Date(NOW.getTime() + 90_000_000),
        status: 'claimed',
        leaseOwner: 'other',
        leaseExpiresAt: new Date(NOW.getTime() - 5_000),
        claimGeneration: 2,
        titleHint: 'Kitchen help',
        href: '/volunteer/opportunity/?id=opp1',
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, testConfig(), NOW);
    expect(summary.leasesRecovered).toBe(1);
    expect(summary.claimed).toBe(0);
    expect(sends).toHaveLength(0);
    const work = await db.get(`reminderWork/${id}`);
    expect(work?.data.status).toBe('pending');
    expect(work?.data.leaseOwner).toBeNull();
    expect(work?.data.leaseExpiresAt).toBeNull();
  });

  it('deletes a device when FCM reports an invalid token and does not log it', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
    const db = createMemoryDb(volunteerWorld(NOW));
    const { fcm } = adapter(async (message) => {
      const error = new Error(message.token);
      (error as Error & { code: string }).code = 'messaging/registration-token-not-registered';
      throw error;
    });
    await tick(db, fcm, testConfig(), NOW);
    expect(await db.get('users/u1/notificationDevices/dev1')).toBeNull();
    const push = await db.get(
      `notificationDeliveries/${deliveryDocumentId(reminderKey(), 'push', 'dev1')}`,
    );
    expect(push?.data.status).toBe('failed');
    expect(push?.data.lastError).toBe('messaging/registration-token-not-registered');
    expect(JSON.stringify(push?.data)).not.toContain('fcm-token-do-not-log');
    expect(logs.join('\n')).not.toContain('fcm-token-do-not-log');
    expect(await db.query({ collection: 'users/u1/notifications' })).toHaveLength(1);
  });

  it('pages announcement recipients with a cursor instead of rereading every user', async () => {
    const now = NOW;
    const db = createMemoryDb({
      'announcements/ann1': {
        title: 'Kitchen closed Monday',
        summary: 'The kitchen is closed for cleaning.',
        status: 'published',
        pinned: true,
        publishAt: new Date(now.getTime() - 60_000),
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
      'users/a-user': { uid: 'a-user' },
      'users/b-user': { uid: 'b-user' },
    });
    const { fcm, sends } = adapter();
    const config = testConfig({ maxReconcileBatch: 1 });
    const first = await tick(db, fcm, config, now);
    expect(first.announcementsEnqueued).toBe(1);
    expect(first.announcementUsersPaged).toBe(1);
    expect(await db.query({ collection: 'users/a-user/notifications' })).toHaveLength(1);
    expect(await db.query({ collection: 'users/b-user/notifications' })).toHaveLength(0);

    const second = await tick(db, fcm, config, now);
    expect(second.announcementsEnqueued).toBe(0);
    expect(second.announcementUsersPaged).toBe(1);
    expect(await db.query({ collection: 'users/b-user/notifications' })).toHaveLength(1);
    expect(sends).toHaveLength(0);

    const third = await tick(db, fcm, config, now);
    expect(third.announcementUsersPaged).toBe(0);
    expect((await db.get('announcementDispatch/ann1'))?.data.status).toBe('done');
    expect(await db.query({ collection: 'users/a-user/notifications' })).toHaveLength(1);
  });

  it('ignores a legacy dry_run delivery row when sending for real', async () => {
    const inboxId = deliveryDocumentId(reminderKey(), 'inbox');
    const db = createMemoryDb({
      ...volunteerWorld(NOW),
      [`notificationDeliveries/${inboxId}`]: {
        uid: 'u1',
        deliveryKey: reminderKey(),
        channel: 'inbox',
        status: 'dry_run',
        attemptCount: 1,
        createdAt: NOW,
      },
    });
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, testConfig(), NOW);
    expect(summary.delivered).toBe(1);
    expect(summary.duplicates).toBe(0);
    expect(sends).toHaveLength(1);
    expect((await db.get(`notificationDeliveries/${inboxId}`))?.data.status).toBe('sent');
  });

  it('lets only one of two concurrent ticks send', async () => {
    const db = createMemoryDb(volunteerWorld(NOW));
    const { fcm, sends } = adapter();
    const [first, second] = await Promise.all([
      tick(db, fcm, testConfig({ leaseOwner: 'tick-a' }), NOW),
      tick(db, fcm, testConfig({ leaseOwner: 'tick-b' }), NOW),
    ]);
    expect(sends).toHaveLength(1);
    expect(first.delivered + second.delivered).toBe(1);
    expect(first.claimed + second.claimed).toBe(1);
    expect(await db.query({ collection: 'users/u1/notifications' })).toHaveLength(1);
  });

  it('enqueues pinned announcements beyond the first page across ticks', async () => {
    const docs: Record<string, Record<string, unknown>> = {
      'users/reader': { uid: 'reader' },
    };
    for (let index = 0; index < 25; index += 1) {
      const id = `ann-${String(index).padStart(2, '0')}`;
      docs[`announcements/${id}`] = {
        title: `Lodge update ${index}`,
        summary: 'The lodge posted a pinned update.',
        status: 'published',
        pinned: true,
        publishAt: new Date(NOW.getTime() - (25 - index) * 60_000),
        expiresAt: new Date(NOW.getTime() + 86_400_000),
      };
    }
    const db = createMemoryDb(docs);
    const { fcm } = adapter();
    const config = testConfig({ maxReconcileBatch: 10 });
    let enqueued = 0;
    for (let pass = 0; pass < 3; pass += 1) {
      const summary = await tick(db, fcm, config, NOW);
      enqueued += summary.announcementsEnqueued;
    }
    expect(enqueued).toBe(25);
    expect(await db.query({ collection: 'announcementDispatch' })).toHaveLength(25);
  });

  it('does not skip registrations that share an updatedAt', async () => {
    const stamp = new Date('2026-06-10T12:00:00.000Z');
    const opportunity = {
      title: 'Kitchen help',
      status: 'open',
      startDate: '2026-06-20',
      startTime: '18:00',
      timeKnown: true,
      demonstration: false,
    };
    const prefs = {
      masterEnabled: true,
      pushOptIn: false,
      quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
      categories: { volunteerCommitments: { enabled: true, offsets: ['1d'] } },
    };
    const db = createMemoryDb({
      'volunteerOpportunities/oppA': opportunity,
      'volunteerOpportunities/oppA/registrations/u1': {
        uid: 'u1',
        opportunityId: 'oppA',
        status: 'confirmed',
        updatedAt: stamp,
      },
      'volunteerOpportunities/oppB': opportunity,
      'volunteerOpportunities/oppB/registrations/u2': {
        uid: 'u2',
        opportunityId: 'oppB',
        status: 'confirmed',
        updatedAt: stamp,
      },
      'users/u1/notificationPreferences/settings': prefs,
      'users/u2/notificationPreferences/settings': prefs,
    });
    const { fcm } = adapter();
    const config = testConfig({ maxReconcileBatch: 1 });
    const first = await tick(db, fcm, config, NOW);
    const second = await tick(db, fcm, config, NOW);
    expect(first.registrationsReconciled).toBe(1);
    expect(second.registrationsReconciled).toBe(1);
    const firstWork = reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'oppA', offset: '1d' });
    const secondWork = reminderWorkDocumentId({ uid: 'u2', type: 'volunteer_reminder', sourceId: 'oppB', offset: '1d' });
    expect((await db.get(`reminderWork/${firstWork}`))?.data.status).toBe('pending');
    expect((await db.get(`reminderWork/${secondWork}`))?.data.status).toBe('pending');
  });

  it('keeps a quiet-hour deferral when reconcile runs again', async () => {
    const quiet = { enabled: true, startMinute: 21 * 60, endMinute: 7 * 60 };
    const db = createMemoryDb({
      'volunteerOpportunities/opp1': {
        title: 'Kitchen help',
        status: 'open',
        startDate: '2026-12-16',
        startTime: '23:00',
        timeKnown: true,
        demonstration: false,
      },
      'volunteerOpportunities/opp1/registrations/u1': {
        uid: 'u1',
        opportunityId: 'opp1',
        status: 'confirmed',
        updatedAt: QUIET_NOW,
      },
      'users/u1/notificationPreferences/settings': {
        masterEnabled: true,
        pushOptIn: false,
        quietHours: quiet,
        categories: { volunteerCommitments: { enabled: true, offsets: ['1h'] } },
      },
    });
    const { fcm, sends } = adapter();
    const first = await tick(db, fcm, testConfig(), QUIET_NOW);
    expect(first.deferred).toBe(1);
    const workPath = `reminderWork/${reminderId()}`;
    const deferredUntil = toDate((await db.get(workPath))?.data.dueAt)?.toISOString();
    await db.update(workPath, { attemptCount: 2 });
    const second = await tick(db, fcm, testConfig(), QUIET_NOW);
    expect(second.claimed).toBe(0);
    expect(second.deferred).toBe(0);
    expect(second.delivered).toBe(0);
    const work = await db.get(workPath);
    expect(work?.data.status).toBe('pending');
    expect(work?.data.attemptCount).toBe(2);
    expect(toDate(work?.data.dueAt)?.toISOString()).toBe(deferredUntil);
    expect(sends).toHaveLength(0);
  });

  it('cancels reminder work when the selected offset changes', async () => {
    const db = createMemoryDb({
      'volunteerOpportunities/opp1': {
        title: 'Kitchen help',
        status: 'open',
        startDate: '2026-06-20',
        startTime: '18:00',
        timeKnown: true,
        demonstration: false,
      },
      'volunteerOpportunities/opp1/registrations/u1': {
        uid: 'u1',
        opportunityId: 'opp1',
        status: 'confirmed',
        updatedAt: NOW,
      },
      'users/u1/notificationPreferences/settings': {
        masterEnabled: true,
        pushOptIn: false,
        quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
        categories: { volunteerCommitments: { enabled: true, offsets: ['1h'] } },
      },
    });
    const { fcm, sends } = adapter();
    await tick(db, fcm, testConfig(), NOW);
    const previous = reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' });
    const next = reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'opp1', offset: '2h' });
    expect((await db.get(`reminderWork/${previous}`))?.data.status).toBe('pending');
    await db.update('users/u1/notificationPreferences/settings', {
      categories: { volunteerCommitments: { enabled: true, offsets: ['2h'] } },
    });
    const summary = await tick(db, fcm, testConfig(), NOW);
    expect(summary.delivered).toBe(0);
    expect((await db.get(`reminderWork/${previous}`))?.data.status).toBe('cancelled');
    expect((await db.get(`reminderWork/${next}`))?.data.status).toBe('pending');
    expect(sends).toHaveLength(0);
  });

  it('cancels a due reminder at delivery when that offset is no longer selected', async () => {
    const id = reminderId();
    const db = createMemoryDb({
      ...volunteerWorld(NOW),
      'users/u1/notificationPreferences/settings': {
        masterEnabled: true,
        pushOptIn: true,
        quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
        categories: { volunteerCommitments: { enabled: true, offsets: ['2h'] } },
      },
      'notificationOps/control': {
        // Legacy string cursor, still read as a lower bound. The repair sweep is parked past every row too.
        registrationsCursor: `${NOW.getTime() + 86_400_000}|volunteerOpportunities/zzz/registrations/zzz`,
        registrationsRepairCursor: {
          seconds: Math.floor(NOW.getTime() / 1000) + 86_400,
          nanoseconds: 0,
          path: 'volunteerOpportunities/zzz/registrations/zzz',
          child: null,
        },
      },
      [`reminderWork/${id}`]: {
        uid: 'u1',
        type: 'volunteer_reminder',
        category: 'volunteerCommitments',
        sourceType: 'volunteer',
        sourceId: 'opp1',
        occurrenceId: null,
        offset: '1h',
        dueAt: NOW,
        eventStartAt: new Date('2026-06-15T15:30:00.000Z'),
        status: 'pending',
        leaseOwner: null,
        leaseExpiresAt: null,
        claimGeneration: 0,
        attemptCount: 0,
        titleHint: 'Kitchen help',
        href: '/volunteer/opportunity/?id=opp1',
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, testConfig(), NOW);
    expect(summary.registrationsReconciled).toBe(0);
    expect(summary.cancelled).toBe(1);
    expect(summary.delivered).toBe(0);
    expect(sends).toHaveLength(0);
    expect((await db.get(`reminderWork/${id}`))?.data.status).toBe('cancelled');
    const replacement = reminderWorkDocumentId({
      uid: 'u1',
      type: 'volunteer_reminder',
      sourceId: 'opp1',
      offset: '2h',
    });
    expect(await db.get(`reminderWork/${replacement}`)).toBeNull();
  });

  it('cancels a saved-event reminder when the occurrence is a recurrence exception', async () => {
    const occurrenceId = '2026-06-22';
    const savedId = `calendar_ev1_${occurrenceId}`;
    const db = createMemoryDb({
      'calendarEvents/ev1': {
        title: 'Weekly social',
        status: 'published',
        startDate: '2026-06-01',
        startTime: '18:00',
        timeKnown: true,
        repeats: 'weekly',
        repeatUntil: '2026-12-31',
        exceptionDates: [],
        demonstration: false,
      },
      [`users/u1/savedItems/${savedId}`]: {
        type: 'calendar',
        sourceId: 'ev1',
        occurrenceId,
        savedAt: NOW,
      },
      'users/u1/notificationPreferences/settings': {
        masterEnabled: true,
        pushOptIn: false,
        quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
        categories: { savedCalendarEvents: { enabled: true, offsets: ['1d'] } },
      },
    });
    const { fcm, sends } = adapter();
    await tick(db, fcm, testConfig(), NOW);
    const workId = reminderWorkDocumentId({
      uid: 'u1',
      type: 'event_reminder',
      sourceId: 'ev1',
      occurrenceId,
      offset: '1d',
    });
    expect((await db.get(`reminderWork/${workId}`))?.data.status).toBe('pending');
    await db.update('calendarEvents/ev1', { exceptionDates: [occurrenceId] });
    const summary = await tick(db, fcm, testConfig(), NOW);
    expect(summary.delivered).toBe(0);
    expect((await db.get(`reminderWork/${workId}`))?.data.status).toBe('cancelled');
    expect(sends).toHaveLength(0);
  });

  it('does not consume announcement fanout during a dry run', async () => {
    const db = createMemoryDb({
      'announcements/ann1': {
        title: 'Kitchen closed Monday',
        summary: 'The kitchen is closed for cleaning.',
        status: 'published',
        pinned: true,
        publishAt: new Date(NOW.getTime() - 60_000),
        expiresAt: new Date(NOW.getTime() + 86_400_000),
      },
      'users/a-user': { uid: 'a-user' },
      'notificationOps/control': { dryRun: true },
    });
    const { fcm, sends } = adapter();
    const dry = await tick(db, fcm, testConfig(), NOW);
    expect(dry.dryRunRecorded).toBe(1);
    expect(dry.delivered).toBe(0);
    expect(sends).toHaveLength(0);
    expect(await db.get('announcementDispatch/ann1')).toBeNull();
    const simulated = await db.get('notificationDryRuns/announcementDispatch_ann1');
    expect(simulated?.data.simulatedStatus).toBe('done');
    expect((simulated?.data.simulated as Record<string, unknown>).cursor).toBe('a-user');
    expect(await db.query({ collection: 'users/a-user/notifications' })).toHaveLength(0);
    expect(await db.query({ collection: 'notificationDeliveries' })).toHaveLength(0);

    await db.set('notificationOps/control', { dryRun: false }, { merge: true });
    const live = await tick(db, fcm, testConfig(), NOW);
    expect(live.delivered).toBe(1);
    expect((await db.get('announcementDispatch/ann1'))?.data.status).toBe('done');
    expect(await db.query({ collection: 'users/a-user/notifications' })).toHaveLength(1);
  });
});

/** Records every write path (including inside transactions) and can fail one read. */
function instrument(inner: NotificationDb, failGet?: string): { db: NotificationDb; writes: string[] } {
  const writes: string[] = [];
  const guard = (path: string) => {
    if (failGet && path === failGet) throw new Error('injected read failure');
  };
  const db: NotificationDb = {
    get: async (path) => {
      guard(path);
      return inner.get(path);
    },
    set: async (path, data, options) => {
      writes.push(path);
      await inner.set(path, data, options);
    },
    update: async (path, data) => {
      writes.push(path);
      await inner.update(path, data);
    },
    delete: async (path) => {
      writes.push(path);
      await inner.delete(path);
    },
    query: (spec) => inner.query(spec),
    runTransaction: (fn) =>
      inner.runTransaction((tx) =>
        fn({
          get: async (path) => {
            guard(path);
            return tx.get(path);
          },
          set: (path, data, options) => {
            writes.push(path);
            tx.set(path, data, options);
          },
          update: (path, data) => {
            writes.push(path);
            tx.update(path, data);
          },
          delete: (path) => {
            writes.push(path);
            tx.delete(path);
          },
        }),
      ),
  };
  return { db, writes };
}

async function liveSnapshot(db: NotificationDb): Promise<Record<string, unknown>> {
  const rows = async (spec: QuerySpec) =>
    (await db.query(spec)).map((row) => [row.path, row.data] as const).sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    reminderWork: await rows({ collection: 'reminderWork' }),
    announcementDispatch: await rows({ collection: 'announcementDispatch' }),
    notificationDeliveries: await rows({ collection: 'notificationDeliveries' }),
    control: (await db.get('notificationOps/control'))?.data ?? null,
    inbox: await rows({ collection: 'notifications', group: true }),
    devices: await rows({ collection: 'notificationDevices', group: true }),
  };
}

function workRow(fields: {
  uid: string;
  type: 'volunteer_reminder' | 'important_announcement';
  sourceId: string;
  offset: string | null;
  status: 'pending' | 'claimed';
  dueAt: Date;
  leaseOwner?: string | null;
  leaseExpiresAt?: Date | null;
  claimGeneration?: number;
}): DocData {
  const announcement = fields.type === 'important_announcement';
  return {
    uid: fields.uid,
    type: fields.type,
    category: announcement ? 'importantAnnouncements' : 'volunteerCommitments',
    sourceType: announcement ? 'announcement' : 'volunteer',
    sourceId: fields.sourceId,
    occurrenceId: null,
    offset: fields.offset,
    dueAt: fields.dueAt,
    eventStartAt: new Date('2026-06-15T15:30:00.000Z'),
    status: fields.status,
    leaseOwner: fields.leaseOwner ?? null,
    leaseExpiresAt: fields.leaseExpiresAt ?? null,
    claimGeneration: fields.claimGeneration ?? 0,
    attemptCount: 0,
    titleHint: 'Kitchen help',
    href: '/volunteer/opportunity/?id=opp1',
    createdAt: new Date(NOW.getTime() - 3_600_000),
    updatedAt: new Date(NOW.getTime() - 3_600_000),
  };
}

const QUIET_AT_NOW = { enabled: true, startMinute: 10 * 60, endMinute: 12 * 60 };
const ids = {
  u2Reminder: reminderWorkDocumentId({ uid: 'u2', type: 'volunteer_reminder', sourceId: 'opp2', offset: '1d' }),
  u2Cancellation: reminderWorkDocumentId({ uid: 'u2', type: 'volunteer_cancellation', sourceId: 'opp2' }),
  u3Reminder: reminderWorkDocumentId({ uid: 'u3', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' }),
  u3Announcement: reminderWorkDocumentId({ uid: 'u3', type: 'important_announcement', sourceId: 'ann1' }),
  heldLease: reminderWorkDocumentId({ uid: 'u4', type: 'important_announcement', sourceId: 'ann1' }),
  expiredLease: reminderWorkDocumentId({ uid: 'u5', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' }),
  failing: reminderWorkDocumentId({ uid: 'u7', type: 'volunteer_reminder', sourceId: 'oppBoom', offset: '1h' }),
};

/**
 * One tick that touches every branch with live side effects: a due reminder with push,
 * a cancelled opportunity (cancel open work + cancellation notice), quiet hours for both
 * reminder and announcement, a live lease held by another worker, an expired lease,
 * a processing failure, a prior failed push row, election suppression, and fan-out.
 */
function isolationWorld(): Record<string, DocData> {
  const visible = {
    status: 'published',
    pinned: true,
    publishAt: new Date(NOW.getTime() - 60_000),
    expiresAt: new Date(NOW.getTime() + 86_400_000),
  };
  return {
    ...volunteerWorld(NOW),
    'notificationOps/control': { dryRun: true, maxReconcileBatch: 40 },
    'users/u1': { uid: 'u1' },
    'users/a-user': { uid: 'a-user' },
    [`notificationDeliveries/${deliveryDocumentId(reminderKey(), 'push', 'dev1')}`]: {
      uid: 'u1',
      workId: reminderId(),
      deliveryKey: reminderKey(),
      channel: 'push',
      status: 'failed',
      attemptCount: 1,
      lastError: 'messaging/internal-error',
      deviceId: 'dev1',
      createdAt: new Date(NOW.getTime() - 600_000),
      completedAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
    },

    'volunteerOpportunities/opp2': {
      title: 'Grounds cleanup',
      status: 'cancelled',
      cancellationNotice: 'Rain is expected.',
      startDate: '2026-06-20',
      startTime: '09:00',
      timeKnown: true,
      demonstration: false,
    },
    'volunteerOpportunities/opp2/registrations/u2': { uid: 'u2', opportunityId: 'opp2', status: 'confirmed', updatedAt: NOW },
    'users/u2/notificationPreferences/settings': {
      masterEnabled: true,
      pushOptIn: false,
      quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
      categories: { volunteerCommitments: { enabled: true, offsets: ['1d'] } },
    },
    [`reminderWork/${ids.u2Reminder}`]: workRow({
      uid: 'u2',
      type: 'volunteer_reminder',
      sourceId: 'opp2',
      offset: '1d',
      status: 'pending',
      dueAt: new Date(NOW.getTime() + 86_400_000),
    }),

    'volunteerOpportunities/opp1/registrations/u3': { uid: 'u3', opportunityId: 'opp1', status: 'confirmed', updatedAt: NOW },
    'users/u3': { uid: 'u3' },
    'users/u3/notificationPreferences/settings': {
      masterEnabled: true,
      pushOptIn: true,
      quietHours: QUIET_AT_NOW,
      categories: { volunteerCommitments: { enabled: true, offsets: ['1h'] } },
    },
    'users/u3/notificationDevices/dev3': {
      token: 'fcm-token-u3-do-not-log',
      deliveryAuth: 'cd'.repeat(32),
      enabled: true,
    },

    [`reminderWork/${ids.heldLease}`]: workRow({
      uid: 'u4',
      type: 'important_announcement',
      sourceId: 'ann1',
      offset: null,
      status: 'claimed',
      dueAt: new Date(NOW.getTime() - 60_000),
      leaseOwner: 'other-worker',
      leaseExpiresAt: new Date(NOW.getTime() + 60_000),
      claimGeneration: 1,
    }),
    [`reminderWork/${ids.expiredLease}`]: workRow({
      uid: 'u5',
      type: 'volunteer_reminder',
      sourceId: 'opp1',
      offset: '1h',
      status: 'claimed',
      dueAt: new Date(NOW.getTime() - 60_000),
      leaseOwner: 'crashed-worker',
      leaseExpiresAt: new Date(NOW.getTime() - 5_000),
      claimGeneration: 3,
    }),
    [`reminderWork/${ids.failing}`]: workRow({
      uid: 'u7',
      type: 'volunteer_reminder',
      sourceId: 'oppBoom',
      offset: '1h',
      status: 'pending',
      dueAt: new Date(NOW.getTime() - 60_000),
    }),

    'announcements/ann1': { ...visible, title: 'Kitchen closed Monday', summary: 'The kitchen is closed for cleaning.' },
    'announcements/ann2': { ...visible, title: 'Candidate night', summary: 'Meet the slate.' },
    'announcements/ann3': { ...visible, title: 'Parking lot repaving', summary: 'Use the side entrance.' },
    'announcementDispatch/ann3': {
      announcementId: 'ann3',
      title: 'Parking lot repaving',
      body: 'Use the side entrance.',
      href: '/updates/announcement/?id=ann3',
      publishAt: visible.publishAt,
      status: 'claimed',
      cursor: 'a-user',
      leaseOwner: 'other-worker',
      leaseExpiresAt: new Date(NOW.getTime() + 60_000),
      claimGeneration: 1,
      updatedAt: new Date(NOW.getTime() - 10_000),
    },
  };
}

async function dryRunRows(db: NotificationDb): Promise<Map<string, DocData>> {
  return new Map((await db.query({ collection: 'notificationDryRuns' })).map((row) => [row.id, row.data]));
}

describe('dry-run isolation', () => {
  it('leaves every live operational collection untouched across a mixed dry-run tick, then delivers live', async () => {
    const inner = createMemoryDb(isolationWorld());
    const { db, writes } = instrument(inner, 'volunteerOpportunities/oppBoom');
    const { fcm, sends } = adapter();
    const before = await liveSnapshot(inner);

    const dry = await tick(db, fcm, testConfig(), NOW);

    expect(sends).toHaveLength(0);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.filter((path) => !/^notificationDryRuns\/[^/]+$/.test(path))).toEqual([]);
    const after = await liveSnapshot(inner);
    expect(after).toStrictEqual(before);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));

    expect(dry).toMatchObject({
      dryRun: true,
      leasesRecovered: 1,
      registrationsReconciled: 3,
      announcementsEnqueued: 2,
      announcementUsersPaged: 3,
      claimed: 5,
      dryRunRecorded: 4,
      deferred: 2,
      cancelled: 1,
      failed: 1,
      delivered: 0,
      suppressed: 0,
    });

    const rows = await dryRunRows(inner);
    const inboxId = deliveryDocumentId(reminderKey(), 'inbox');
    expect(rows.get(inboxId)).toMatchObject({ kind: 'delivery', channel: 'inbox', status: 'dry_run' });
    expect(rows.get(deliveryDocumentId(reminderKey(), 'push', 'dev1'))).toMatchObject({ channel: 'push', status: 'dry_run' });
    expect(rows.get(deliveryDocumentId(ids.u2Cancellation, 'inbox'))?.status).toBe('dry_run');

    expect(rows.get(`reminderWork_${reminderId()}`)).toMatchObject({ change: 'create', simulatedStatus: 'done' });
    expect(rows.get(`reminderWork_${ids.u2Reminder}`)).toMatchObject({
      change: 'update',
      liveStatus: 'pending',
      simulatedStatus: 'cancelled',
    });
    expect(rows.get(`reminderWork_${ids.u2Cancellation}`)).toMatchObject({ change: 'create', simulatedStatus: 'done' });

    const quietEnd = nextQuietHoursEnd(QUIET_AT_NOW, NOW, 'America/New_York').toISOString();
    for (const id of [ids.u3Reminder, ids.u3Announcement]) {
      const row = rows.get(`reminderWork_${id}`);
      expect(row?.simulatedStatus).toBe('pending');
      expect(toDate((row?.simulated as DocData).dueAt)?.toISOString()).toBe(quietEnd);
    }

    expect(rows.has(`reminderWork_${ids.heldLease}`)).toBe(false);
    expect(rows.get(`reminderWork_${ids.expiredLease}`)).toMatchObject({
      liveStatus: 'claimed',
      simulatedStatus: 'cancelled',
    });
    const failing = rows.get(`reminderWork_${ids.failing}`);
    expect(failing).toMatchObject({ liveStatus: 'pending', simulatedStatus: 'pending' });
    expect((failing?.simulated as DocData).attemptCount).toBe(1);

    expect(rows.get('announcementDispatch_ann1')).toMatchObject({ change: 'create', simulatedStatus: 'done', active: false });
    expect(rows.get('announcementDispatch_ann2')).toMatchObject({ simulatedStatus: 'suppressed' });
    expect(rows.has('announcementDispatch_ann3')).toBe(false);
    expect(rows.get(deliveryDocumentId(reminderWorkDocumentId({ uid: 'a-user', type: 'important_announcement', sourceId: 'ann1' }), 'inbox'))?.status).toBe('dry_run');

    const report = rows.get('control');
    expect(report?.kind).toBe('control');
    expect((report?.lastSummary as DocData).dryRun).toBe(true);
    expect(JSON.stringify([...rows.values()])).not.toContain('fcm-token');

    await inner.set('notificationOps/control', { dryRun: false }, { merge: true });
    const live = await tick(db, fcm, testConfig(), NOW);
    expect(live.dryRun).toBe(false);
    expect(live.delivered).toBe(4);
    expect(sends.map((send) => send.title).sort()).toEqual(['Kitchen closed Monday', 'Volunteer reminder']);
    expect((await inner.get(`notificationDeliveries/${inboxId}`))?.data.status).toBe('sent');
    expect((await inner.get(`reminderWork/${reminderId()}`))?.data.status).toBe('done');
    expect(await inner.query({ collection: 'users/u1/notifications' })).toHaveLength(2);
    expect(await inner.query({ collection: 'users/u2/notifications' })).toHaveLength(1);
    expect((await inner.get(`reminderWork/${ids.heldLease}`))?.data.leaseOwner).toBe('other-worker');
  });

  it('carries dry-run cursors and fan-out progress in notificationDryRuns, not live state', async () => {
    const inner = createMemoryDb({
      'announcements/ann1': {
        title: 'Kitchen closed Monday',
        summary: 'The kitchen is closed for cleaning.',
        status: 'published',
        pinned: true,
        publishAt: new Date(NOW.getTime() - 60_000),
        expiresAt: new Date(NOW.getTime() + 86_400_000),
      },
      'users/a-user': { uid: 'a-user' },
      'users/b-user': { uid: 'b-user' },
      'notificationOps/control': { dryRun: true },
    });
    const { db, writes } = instrument(inner);
    const { fcm, sends } = adapter();
    const config = testConfig({ maxReconcileBatch: 1 });
    const before = await liveSnapshot(inner);
    const recorded = (uid: string) =>
      `notificationDryRuns/${deliveryDocumentId(reminderWorkDocumentId({ uid, type: 'important_announcement', sourceId: 'ann1' }), 'inbox')}`;

    const first = await tick(db, fcm, config, NOW);
    expect(first.announcementsEnqueued).toBe(1);
    expect(first.announcementUsersPaged).toBe(1);
    expect(await inner.get(recorded('a-user'))).not.toBeNull();
    expect(await inner.get(recorded('b-user'))).toBeNull();
    const progress = await inner.get('notificationDryRuns/announcementDispatch_ann1');
    expect(progress?.data).toMatchObject({ active: true, simulatedStatus: 'paging' });

    const second = await tick(db, fcm, config, NOW);
    expect(second.announcementsEnqueued).toBe(0);
    expect(second.announcementUsersPaged).toBe(1);
    expect(await inner.get(recorded('b-user'))).not.toBeNull();

    const third = await tick(db, fcm, config, NOW);
    expect(third.announcementUsersPaged).toBe(0);
    expect((await inner.get('notificationDryRuns/announcementDispatch_ann1'))?.data.simulatedStatus).toBe('done');

    for (let pass = 0; pass < 2; pass += 1) {
      const later = await tick(db, fcm, config, NOW);
      expect(later.announcementsEnqueued).toBe(0);
      expect(later.dryRunRecorded).toBe(0);
    }

    expect(sends).toHaveLength(0);
    expect(writes.filter((path) => !path.startsWith('notificationDryRuns/'))).toEqual([]);
    expect(await liveSnapshot(inner)).toStrictEqual(before);

    await inner.set('notificationOps/control', { dryRun: false }, { merge: true });
    const live = await tick(db, fcm, config, NOW);
    expect(live.announcementsEnqueued).toBe(1);
    expect(live.delivered).toBe(1);
    expect(await inner.query({ collection: 'users/a-user/notifications' })).toHaveLength(1);
    expect(await inner.query({ collection: 'users/b-user/notifications' })).toHaveLength(0);
  });

  it('ignores stored fan-out progress once the live dispatch has changed', async () => {
    const inner = createMemoryDb({
      'announcements/ann1': {
        title: 'Kitchen closed Monday',
        summary: 'The kitchen is closed for cleaning.',
        status: 'published',
        pinned: true,
        publishAt: new Date(NOW.getTime() - 60_000),
        expiresAt: new Date(NOW.getTime() + 86_400_000),
      },
      'users/a-user': { uid: 'a-user' },
      'announcementDispatch/ann1': {
        announcementId: 'ann1',
        title: 'Kitchen closed Monday',
        body: 'The kitchen is closed for cleaning.',
        href: '/updates/announcement/?id=ann1',
        publishAt: new Date(NOW.getTime() - 60_000),
        status: 'paging',
        cursor: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        claimGeneration: 0,
        updatedAt: new Date(NOW.getTime() - 1_000),
      },
      'notificationDryRuns/announcementDispatch_ann1': {
        kind: 'announcementDispatch',
        livePath: 'announcementDispatch/ann1',
        change: 'create',
        active: false,
        liveExists: false,
        liveUpdatedAtMs: null,
        simulated: { announcementId: 'ann1', status: 'done', cursor: 'a-user' },
      },
      'notificationOps/control': { dryRun: true },
    });
    const { fcm } = adapter();
    const dry = await tick(inner, fcm, testConfig(), NOW);
    expect(dry.announcementUsersPaged).toBe(1);
    expect(dry.dryRunRecorded).toBe(1);
    expect((await inner.get('announcementDispatch/ann1'))?.data.status).toBe('paging');
  });

  it('isolates a dry run forced by the environment even when the control document says live', async () => {
    const inner = createMemoryDb({ ...volunteerWorld(NOW), 'notificationOps/control': { dryRun: false } });
    const { db, writes } = instrument(inner);
    const { fcm, sends } = adapter();
    const before = await liveSnapshot(inner);
    const summary = await tick(db, fcm, testConfig({ dryRun: true }), NOW);
    expect(summary.dryRun).toBe(true);
    expect(summary.dryRunRecorded).toBe(1);
    expect(sends).toHaveLength(0);
    expect(writes.filter((path) => !path.startsWith('notificationDryRuns/'))).toEqual([]);
    expect(await liveSnapshot(inner)).toStrictEqual(before);
  });

  it('writes nothing at all, not even dry-run rows, when the kill switch is also on', async () => {
    const inner = createMemoryDb({ ...volunteerWorld(NOW), 'notificationOps/control': { dryRun: true, killSwitch: true } });
    const { db, writes } = instrument(inner);
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, testConfig(), NOW);
    expect(summary).toMatchObject({ killSwitch: true, dryRun: true, claimed: 0, dryRunRecorded: 0 });
    expect(writes).toEqual([]);
    expect(sends).toHaveLength(0);
  });
});
