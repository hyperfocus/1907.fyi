import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotificationsConfig } from './config.js';
import { createMemoryDb } from './memory-db.js';
import { runTick } from './processor.js';
import { deliveryDocumentId, reminderWorkDocumentId } from './shared/types.js';
import { nextQuietHoursEnd } from './shared/quiet-hours.js';
import { toDate } from './time.js';
import type { FcmAdapter, FcmMessage } from './fcm.js';
import type { NotificationDb } from './db.js';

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
      enabled: true,
    },
  };
}

function reminderId(): string {
  return reminderWorkDocumentId({ uid: 'u1', type: 'volunteer_reminder', sourceId: 'opp1', offset: '1h' });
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
    const work = await db.get(`reminderWork/${reminderId()}`);
    expect(work?.data.status).toBe('pending');
    const inboxId = deliveryDocumentId(reminderId(), 'inbox');
    expect(await db.get(`notificationDeliveries/${inboxId}`)).toBeNull();
    expect((await db.get(`notificationDryRuns/${inboxId}`))?.data.status).toBe('dry_run');
    expect(await db.query({ collection: 'users/u1/notifications' })).toHaveLength(0);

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
    expect(inbox[0]?.data.deliveryKey).toBe(reminderId());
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
      `notificationDeliveries/${deliveryDocumentId(reminderId(), 'push', 'dev1')}`,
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
    const inboxId = deliveryDocumentId(reminderId(), 'inbox');
    const db = createMemoryDb({
      ...volunteerWorld(NOW),
      [`notificationDeliveries/${inboxId}`]: {
        uid: 'u1',
        deliveryKey: reminderId(),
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
        registrationsCursor: `${NOW.getTime() + 86_400_000}|volunteerOpportunities/zzz/registrations/zzz`,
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
    const dispatch = await db.get('announcementDispatch/ann1');
    expect(dispatch?.data.status).toBe('paging');
    expect(dispatch?.data.cursor ?? null).toBeNull();
    expect(dispatch?.data.dryRunStatus).toBe('done');
    expect(await db.query({ collection: 'users/a-user/notifications' })).toHaveLength(0);
    expect(await db.query({ collection: 'notificationDeliveries' })).toHaveLength(0);

    await db.set('notificationOps/control', { dryRun: false }, { merge: true });
    const live = await tick(db, fcm, testConfig(), NOW);
    expect(live.delivered).toBe(1);
    expect((await db.get('announcementDispatch/ann1'))?.data.status).toBe('done');
    expect(await db.query({ collection: 'users/a-user/notifications' })).toHaveLength(1);
  });
});
