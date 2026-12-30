import { describe, expect, it } from 'vitest';
import type { NotificationsConfig } from './config.js';
import type { DocData, NotificationDb } from './db.js';
import type { FcmAdapter, FcmMessage } from './fcm.js';
import { createMemoryDb } from './memory-db.js';
import { runTick } from './processor.js';
import { reminderWorkDocumentId } from './shared/types.js';

const NOW = new Date('2026-06-15T15:00:00.000Z');

function config(): NotificationsConfig {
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
  };
}

function adapter(): { fcm: FcmAdapter; sends: FcmMessage[] } {
  const sends: FcmMessage[] = [];
  return {
    sends,
    fcm: {
      async send(message) {
        sends.push({ ...message });
        return 'id';
      },
    },
  };
}

function prefs(overrides: DocData = {}): DocData {
  return {
    masterEnabled: true,
    pushOptIn: true,
    quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
    categories: {
      calendarDraftReviews: { enabled: true },
      volunteerDraftReviews: { enabled: true },
    },
    ...overrides,
  };
}

function seed(extra: Record<string, DocData> = {}): Record<string, DocData> {
  return {
    'users/admin1': { role: 'administrator' },
    'users/publisher1': { role: 'event-publisher' },
    'users/organizer1': { role: 'volunteer-organizer' },
    'users/member1': { role: 'member' },
    'users/admin1/notificationPreferences/settings': prefs(),
    'users/publisher1/notificationPreferences/settings': prefs(),
    'users/organizer1/notificationPreferences/settings': prefs(),
    'users/member1/notificationPreferences/settings': prefs(),
    'users/admin1/notificationDevices/devadmin': {
      token: 'token-admin',
      deliveryAuth: 'ab'.repeat(32),
      enabled: true,
    },
    'calendarEvents/draft-cal': {
      title: 'Hall cleanup',
      description: 'Draft listing',
      status: 'draft',
      demonstration: false,
      updatedAt: NOW,
    },
    'volunteerOpportunities/draft-vol': {
      title: 'Kitchen help',
      description: 'Draft opportunity',
      status: 'draft',
      demonstration: false,
      updatedAt: NOW,
    },
    ...extra,
  };
}

function tick(db: NotificationDb, fcm: FcmAdapter, now: Date = NOW) {
  return runTick({ db, fcm, config: config(), now: () => now });
}

describe('administrative draft review notifications', () => {
  it('notifies authorized reviewers when drafts appear and links to the review page', async () => {
    const db = createMemoryDb(seed());
    const { fcm, sends } = adapter();
    const summary = await tick(db, fcm);
    expect(summary.delivered).toBeGreaterThan(0);

    const calendarWork = reminderWorkDocumentId({ uid: 'publisher1', type: 'calendar_draft_review', sourceId: 'draft-cal' });
    const volunteerWork = reminderWorkDocumentId({ uid: 'organizer1', type: 'volunteer_draft_review', sourceId: 'draft-vol' });
    expect((await db.get(`reminderWork/${calendarWork}`))?.data.status).toBe('done');
    expect((await db.get(`reminderWork/${volunteerWork}`))?.data.status).toBe('done');

    const publisherInbox = await db.query({ collection: 'users/publisher1/notifications' });
    expect(publisherInbox).toHaveLength(1);
    expect(publisherInbox[0]?.data.href).toBe('/admin/calendar/?edit=draft-cal');
    expect(publisherInbox[0]?.data.type).toBe('calendar_draft_review');

    const organizerInbox = await db.query({ collection: 'users/organizer1/notifications' });
    expect(organizerInbox[0]?.data.href).toBe('/admin/volunteers/?edit=draft-vol');

    const memberInbox = await db.query({ collection: 'users/member1/notifications' });
    expect(memberInbox).toHaveLength(0);
    expect(sends.length).toBeGreaterThan(0);
  });

  it('does not notify members, publishers about volunteer drafts, or organizers about calendar drafts', async () => {
    const db = createMemoryDb(seed());
    await tick(db, adapter().fcm);
    expect(await db.get(`reminderWork/${reminderWorkDocumentId({ uid: 'member1', type: 'calendar_draft_review', sourceId: 'draft-cal' })}`)).toBeNull();
    expect(await db.get(`reminderWork/${reminderWorkDocumentId({ uid: 'publisher1', type: 'volunteer_draft_review', sourceId: 'draft-vol' })}`)).toBeNull();
    expect(await db.get(`reminderWork/${reminderWorkDocumentId({ uid: 'organizer1', type: 'calendar_draft_review', sourceId: 'draft-cal' })}`)).toBeNull();
  });

  it('does not send a second notice for the same draft', async () => {
    const db = createMemoryDb(seed());
    const first = adapter();
    await tick(db, first.fcm);
    const inboxBefore = await db.query({ collection: 'users/admin1/notifications' });
    await tick(db, adapter().fcm, new Date(NOW.getTime() + 60_000));
    const inboxAfter = await db.query({ collection: 'users/admin1/notifications' });
    expect(inboxAfter).toHaveLength(inboxBefore.length);
  });

  it('cancels delivery when the reviewer category is off, quiet hours defer, and a lost role suppresses send', async () => {
    const disabled = createMemoryDb(
      seed({
        'users/publisher1/notificationPreferences/settings': prefs({
          categories: { calendarDraftReviews: { enabled: false }, volunteerDraftReviews: { enabled: false } },
        }),
      }),
    );
    await tick(disabled, adapter().fcm);
    expect(await disabled.query({ collection: 'users/publisher1/notifications' })).toHaveLength(0);

    const quiet = createMemoryDb(
      seed({
        'users/admin1/notificationPreferences/settings': prefs({
          quietHours: { enabled: true, startMinute: 0, endMinute: 23 * 60 + 59 },
        }),
        'users/publisher1/notificationPreferences/settings': prefs({
          categories: { calendarDraftReviews: { enabled: false }, volunteerDraftReviews: { enabled: false } },
        }),
        'users/organizer1/notificationPreferences/settings': prefs({
          categories: { calendarDraftReviews: { enabled: false }, volunteerDraftReviews: { enabled: false } },
        }),
      }),
    );
    const quietSummary = await tick(quiet, adapter().fcm);
    expect(quietSummary.deferred).toBeGreaterThan(0);
    expect(await quiet.query({ collection: 'users/admin1/notifications' })).toHaveLength(0);

    const lostRole = createMemoryDb(seed());
    const workId = reminderWorkDocumentId({ uid: 'publisher1', type: 'calendar_draft_review', sourceId: 'draft-cal' });
    await lostRole.set(`reminderWork/${workId}`, {
      uid: 'publisher1',
      type: 'calendar_draft_review',
      category: 'calendarDraftReviews',
      sourceType: 'calendar',
      sourceId: 'draft-cal',
      occurrenceId: null,
      offset: null,
      dueAt: NOW,
      eventStartAt: null,
      titleHint: 'Hall cleanup',
      href: '/admin/calendar/?edit=draft-cal',
      status: 'pending',
      leaseOwner: null,
      leaseExpiresAt: null,
      claimGeneration: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await lostRole.set('users/publisher1', { role: 'member' });
    await tick(lostRole, adapter().fcm);
    expect(await lostRole.query({ collection: 'users/publisher1/notifications' })).toHaveLength(0);
  });
});
