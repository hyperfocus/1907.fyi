import { describe, expect, it } from 'vitest';
import type { NotificationsConfig } from './config.js';
import type { DocData, NotificationDb } from './db.js';
import { processClaimedWork } from './deliver.js';
import type { FcmAdapter, FcmMessage } from './fcm.js';
import { createMemoryDb } from './memory-db.js';
import { runTick } from './processor.js';
import { reminderWorkDocumentId } from './shared/types.js';

/** Saturday after the third Friday shift, 10:00 in America/New_York. */
const NOW = new Date('2026-11-21T15:00:00.000Z');
const FRIDAYS = ['2026-11-06', '2026-11-13', '2026-11-20'] as const;
const IDS = ['kitchen-1106', 'kitchen-1113', 'kitchen-1120'] as const;
const BODY =
  'Thanks for helping with Friday kitchen. If this activity can be reported, you can record the hours you worked with Moose International. Whether it counts, and which activity type applies, may need confirmation.';

function later(ms: number): Date {
  return new Date(NOW.getTime() + ms);
}

function config(overrides: Partial<NotificationsConfig> = {}): NotificationsConfig {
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

function tick(db: NotificationDb, fcm: FcmAdapter, now: Date = NOW) {
  return runTick({ db, fcm, config: config(), now: () => now });
}

function attendance(id: string, uid: string, status: 'attended' | 'absent', version: number, updatedAt: Date): DocData {
  return { opportunityId: id, uid, status, version, recordedByUid: 'organizer', recordedAt: updatedAt, lastAuditId: `${uid}__v${version}`, createdAt: updatedAt, updatedAt };
}

/** The acceptance scenario: three Friday kitchen shifts; attended, did not attend, not yet recorded. */
function fridays(extra: Record<string, DocData> = {}, prefs: DocData = {}): Record<string, DocData> {
  const docs: Record<string, DocData> = {
    'users/m1/notificationPreferences/settings': {
      masterEnabled: true,
      pushOptIn: true,
      quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
      // The note is optional and off by default; this member turned it on.
      categories: { volunteerHoursReporting: { enabled: true } },
      ...prefs,
    },
    'users/m1/notificationDevices/dev1': { token: 'fcm-token-do-not-log', deliveryAuth: 'ab'.repeat(32), enabled: true },
  };
  FRIDAYS.forEach((date, index) => {
    const id = IDS[index];
    docs[`volunteerOpportunities/${id}`] = {
      title: 'Friday kitchen',
      status: 'open',
      startDate: date,
      startTime: '16:00',
      timeKnown: true,
      demonstration: false,
      seriesId: 'friday-kitchen',
      updatedAt: later(-14 * 86_400_000),
    };
    docs[`volunteerOpportunities/${id}/registrations/m1`] = {
      uid: 'm1',
      opportunityId: id,
      status: 'confirmed',
      updatedAt: later(-20 * 86_400_000 + index),
    };
  });
  docs[`volunteerOpportunities/${IDS[0]}/attendance/m1`] = attendance(IDS[0], 'm1', 'attended', 1, later(-3_600_000));
  docs[`volunteerOpportunities/${IDS[1]}/attendance/m1`] = attendance(IDS[1], 'm1', 'absent', 1, later(-3_500_000));
  return { ...docs, ...extra };
}

function workId(id: string, uid = 'm1'): string {
  return reminderWorkDocumentId({ uid, type: 'volunteer_hours_report', sourceId: id });
}

async function inbox(db: NotificationDb, uid = 'm1') {
  return db.query({ collection: `users/${uid}/notifications` });
}

describe('optional volunteer hours note after attendance', () => {
  it('sends one note for the attended Friday only, never for did-not-attend or not-yet-recorded, and never twice', async () => {
    const db = createMemoryDb(fridays());
    const { fcm, sends } = adapter();
    await tick(db, fcm);

    const rows = await inbox(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data).toMatchObject({
      type: 'volunteer_hours_report',
      category: 'volunteerHoursReporting',
      title: 'Volunteer hours',
      body: BODY,
      href: `/volunteer/mine/?report=${IDS[0]}`,
      sourceId: IDS[0],
    });
    expect(sends).toHaveLength(1);
    expect((await db.get(`reminderWork/${workId(IDS[0])}`))?.data.status).toBe('done');
    expect(await db.get(`reminderWork/${workId(IDS[1])}`)).toBeNull();
    expect(await db.get(`reminderWork/${workId(IDS[2])}`)).toBeNull();

    // A correction to "did not attend" and back to "attended" does not send it again.
    await db.set(`volunteerOpportunities/${IDS[0]}/attendance/m1`, attendance(IDS[0], 'm1', 'absent', 2, later(60_000)));
    await tick(db, fcm, later(120_000));
    await db.set(`volunteerOpportunities/${IDS[0]}/attendance/m1`, attendance(IDS[0], 'm1', 'attended', 3, later(180_000)));
    await tick(db, fcm, later(240_000));
    await tick(db, fcm, later(300_000));
    expect(await inbox(db)).toHaveLength(1);
    expect(sends).toHaveLength(1);
  });

  it('stores nothing about hours: the note and its work row carry no hours or durations', async () => {
    const db = createMemoryDb(fridays());
    const { fcm } = adapter();
    await tick(db, fcm);
    const work = (await db.get(`reminderWork/${workId(IDS[0])}`))?.data ?? {};
    const note = (await inbox(db))[0]?.data ?? {};
    for (const record of [work, note]) {
      expect(Object.keys(record).some((key) => /hour|minute|duration/i.test(key))).toBe(false);
    }
    expect(String(note.body)).not.toMatch(/submitted|recorded your|logged your/i);
  });

  it('respects the category, the master switch, and push opt-in', async () => {
    const off = createMemoryDb(fridays({}, { categories: { volunteerHoursReporting: { enabled: false } } }));
    await tick(off, adapter().fcm);
    expect(await inbox(off)).toHaveLength(0);

    const master = createMemoryDb(fridays({}, { masterEnabled: false }));
    await tick(master, adapter().fcm);
    expect(await inbox(master)).toHaveLength(0);

    const noPush = createMemoryDb(fridays({}, { pushOptIn: false }));
    const { fcm, sends } = adapter();
    await tick(noPush, fcm);
    expect(await inbox(noPush)).toHaveLength(1);
    expect(sends).toHaveLength(0);
  });

  it('is off unless the member turned it on: older preference documents and members without any stay opted out', async () => {
    const older = createMemoryDb(
      fridays({}, { categories: { volunteerCommitments: { enabled: true, offsets: ['1d'] }, importantAnnouncements: { enabled: true } } }),
    );
    const { fcm, sends } = adapter();
    await tick(older, fcm);
    expect(await inbox(older)).toHaveLength(0);
    expect(await older.get(`reminderWork/${workId(IDS[0])}`)).toBeNull();

    const base = fridays();
    delete base['users/m1/notificationPreferences/settings'];
    const none = createMemoryDb(base);
    await tick(none, fcm);
    expect(await inbox(none)).toHaveLength(0);
    expect(sends).toHaveLength(0);

    // Turning it on never turns on push: without push opt-in the note stays in the inbox.
    const inboxOnly = createMemoryDb(fridays({}, { pushOptIn: false }));
    await tick(inboxOnly, fcm);
    expect(await inbox(inboxOnly)).toHaveLength(1);
    expect(sends).toHaveLength(0);
    expect((await inboxOnly.get('users/m1/notificationPreferences/settings'))?.data.pushOptIn).toBe(false);
  });

  it('keeps the existing delivery controls: the kill switch sends nothing and a dry run never reaches FCM', async () => {
    const killed = createMemoryDb(fridays());
    const { fcm, sends } = adapter();
    const summary = await runTick({ db: killed, fcm, config: config({ killSwitch: true }), now: () => NOW });
    expect(summary.killSwitch).toBe(true);
    expect(await inbox(killed)).toHaveLength(0);
    expect(await killed.get(`reminderWork/${workId(IDS[0])}`)).toBeNull();

    const dry = createMemoryDb(fridays());
    const dryRun = await runTick({ db: dry, fcm, config: config({ dryRun: true }), now: () => NOW });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.delivered).toBe(0);
    expect(await inbox(dry)).toHaveLength(0);
    expect(sends).toHaveLength(0);
  });

  it('waits for quiet hours to end', async () => {
    const db = createMemoryDb(fridays({}, { quietHours: { enabled: true, startMinute: 9 * 60, endMinute: 11 * 60 } }));
    const { fcm } = adapter();
    await tick(db, fcm);
    expect(await inbox(db)).toHaveLength(0);
    expect((await db.get(`reminderWork/${workId(IDS[0])}`))?.data.status).toBe('pending');
    await tick(db, fcm, later(61 * 60_000));
    expect(await inbox(db)).toHaveLength(1);
  });

  it('sends nothing for a cancelled registration, a cancelled date, a demonstration, or stale attendance', async () => {
    const cancelledRegistration = createMemoryDb(
      fridays({
        [`volunteerOpportunities/${IDS[0]}/registrations/m1`]: { uid: 'm1', opportunityId: IDS[0], status: 'cancelled', updatedAt: later(-60_000) },
      }),
    );
    await tick(cancelledRegistration, adapter().fcm);
    expect(await inbox(cancelledRegistration)).toHaveLength(0);

    const base = fridays();
    const cancelledDate = createMemoryDb({
      ...base,
      [`volunteerOpportunities/${IDS[0]}`]: { ...base[`volunteerOpportunities/${IDS[0]}`], status: 'cancelled' },
    });
    await tick(cancelledDate, adapter().fcm);
    expect((await inbox(cancelledDate)).filter((row) => row.data.type === 'volunteer_hours_report')).toHaveLength(0);

    const demonstration = createMemoryDb({
      ...base,
      [`volunteerOpportunities/${IDS[0]}`]: { ...base[`volunteerOpportunities/${IDS[0]}`], demonstration: true },
    });
    await tick(demonstration, adapter().fcm);
    expect(await inbox(demonstration)).toHaveLength(0);

    const stale = createMemoryDb(
      fridays({
        [`volunteerOpportunities/${IDS[0]}/attendance/m1`]: attendance(IDS[0], 'm1', 'attended', 1, later(-8 * 86_400_000)),
      }),
    );
    await tick(stale, adapter().fcm);
    expect(await inbox(stale)).toHaveLength(0);
  });

  it('rechecks attendance and the registration immediately before sending', async () => {
    const claimed = (generation: number): DocData => ({
      uid: 'm1',
      type: 'volunteer_hours_report',
      category: 'volunteerHoursReporting',
      sourceType: 'volunteer',
      sourceId: IDS[0],
      occurrenceId: null,
      offset: null,
      dueAt: later(-60_000),
      eventStartAt: null,
      status: 'claimed',
      leaseOwner: 'tester',
      leaseExpiresAt: later(90_000),
      claimGeneration: generation,
      attemptCount: 0,
      titleHint: 'Friday kitchen',
      href: `/volunteer/mine/?report=${IDS[0]}`,
      createdAt: later(-60_000),
      updatedAt: later(-60_000),
    });
    const run = (db: NotificationDb) =>
      processClaimedWork({
        db,
        fcm: adapter().fcm,
        now: NOW,
        dryRun: false,
        path: `reminderWork/${workId(IDS[0])}`,
        generation: 1,
        leaseOwner: 'tester',
        leaseSeconds: 90,
      });

    const changed = createMemoryDb(
      fridays({
        [`reminderWork/${workId(IDS[0])}`]: claimed(1),
        [`volunteerOpportunities/${IDS[0]}/attendance/m1`]: attendance(IDS[0], 'm1', 'absent', 2, later(-30_000)),
      }),
    );
    expect(await run(changed)).toBe('cancelled');
    expect(await inbox(changed)).toHaveLength(0);

    const withdrawn = createMemoryDb(
      fridays({
        [`reminderWork/${workId(IDS[0])}`]: claimed(1),
        [`volunteerOpportunities/${IDS[0]}/registrations/m1`]: { uid: 'm1', opportunityId: IDS[0], status: 'cancelled', updatedAt: later(-30_000) },
      }),
    );
    expect(await run(withdrawn)).toBe('cancelled');

    const still = createMemoryDb(fridays({ [`reminderWork/${workId(IDS[0])}`]: claimed(1) }));
    expect(await run(still)).toBe('delivered');
    expect(await inbox(still)).toHaveLength(1);
  });
});
