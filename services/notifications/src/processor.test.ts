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

  it('records a dry run without inbox writes or FCM', async () => {
    const db = createMemoryDb({
      ...volunteerWorld(NOW),
      'notificationOps/control': { dryRun: true },
    });
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm, testConfig(), NOW);
    expect(summary.dryRun).toBe(true);
    expect(summary.dryRunRecorded).toBe(1);
    expect(sends).toHaveLength(0);
    const work = await db.get(`reminderWork/${reminderId()}`);
    expect(work?.data.status).toBe('done');
    const delivery = await db.get(`notificationDeliveries/${deliveryDocumentId(reminderId(), 'inbox')}`);
    expect(delivery?.data.status).toBe('dry_run');
    const inbox = await db.query({ collection: 'users/u1/notifications' });
    expect(inbox).toHaveLength(0);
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
});
