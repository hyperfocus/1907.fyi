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
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type QueryConstraint,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { todayInEventZone } from '../src/lib/events/validate';
import { registrationClosesAtDate } from '../src/lib/volunteers/schedule';
import { VOLUNTEER_TIMEZONE } from '../src/lib/volunteers/types';

const PROJECT_ID = 'demo-1907-fyi';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

function profile(overrides: Record<string, unknown> = {}) {
  const now = Timestamp.now();
  return {
    uid: 'user-member',
    email: 'member@example.com',
    displayName: 'Member Example',
    photoURL: null,
    role: 'member',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('firestore security rules', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules },
    });
  }, 60_000);

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  it('allows a signed-in user to create only their own member profile', async () => {
    const ctx = testEnv.authenticatedContext('user-member', { email: 'member@example.com' });
    const db = ctx.firestore();
    await assertSucceeds(setDoc(doc(db, 'users/user-member'), profile()));
  });

  it('denies creating a profile with an elevated role', async () => {
    const ctx = testEnv.authenticatedContext('user-member', { email: 'member@example.com' });
    const db = ctx.firestore();
    await assertFails(setDoc(doc(db, 'users/user-member'), profile({ role: 'administrator' })));
  });

  it('denies creating a profile for another uid', async () => {
    const ctx = testEnv.authenticatedContext('user-member', { email: 'member@example.com' });
    const db = ctx.firestore();
    await assertFails(
      setDoc(doc(db, 'users/other-user'), profile({ uid: 'other-user', email: 'member@example.com' })),
    );
  });

  it('denies self-service role elevation on update', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-member'), profile());
    });

    const ctx = testEnv.authenticatedContext('user-member', { email: 'member@example.com' });
    const db = ctx.firestore();
    const existing = profile();
    await assertFails(
      updateDoc(doc(db, 'users/user-member'), {
        role: 'administrator',
        updatedAt: Timestamp.now(),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(db, 'users/user-member'), {
        displayName: 'Updated Name',
        updatedAt: Timestamp.now(),
      }),
    );
    expect(existing.role).toBe('member');
  });

  function changeWebsiteRoleBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    targetUid: string,
    before: Record<string, unknown>,
    afterRole: string,
    actorUid: string,
    auditId: string,
    options: {
      reason?: string;
      skipAudit?: boolean;
      keepUpdatedAt?: boolean;
      beforeRole?: string;
      afterRole?: string;
      identityOverrides?: Record<string, unknown>;
    } = {},
  ) {
    const batch = writeBatch(db);
    const beforeRole = options.beforeRole ?? String(before.role);
    const nextRole = options.afterRole ?? afterRole;
    if (!options.skipAudit) {
      batch.set(doc(db, `userRoleAudits/${auditId}`), {
        targetUid,
        byUid: actorUid,
        beforeRole,
        afterRole: nextRole,
        reason: options.reason ?? 'Assign publisher duties.',
        at: serverTimestamp(),
      });
    }
    batch.set(doc(db, `users/${targetUid}`), {
      ...before,
      ...options.identityOverrides,
      role: nextRole,
      updatedAt: options.keepUpdatedAt ? before.updatedAt : serverTimestamp(),
      lastRoleAuditId: auditId,
    });
    return batch.commit();
  }

  it('allows an administrator to change another assignable role with a matching audit', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'users/user-admin'),
        profile({
          uid: 'user-admin',
          email: 'admin@example.com',
          displayName: 'Admin',
          role: 'administrator',
        }),
      );
      await setDoc(doc(db, 'users/user-member'), profile());
    });

    const admin = testEnv.authenticatedContext('user-admin', { email: 'admin@example.com' }).firestore();
    const member = (await getDoc(doc(admin, 'users/user-member'))).data() as Record<string, unknown>;
    await assertSucceeds(
      changeWebsiteRoleBatch(admin, 'user-member', member, 'event-publisher', 'user-admin', 'role-audit-1'),
    );
    await assertSucceeds(getDocs(collection(admin, 'users')));
    await assertSucceeds(getDoc(doc(admin, 'userRoleAudits/role-audit-1')));
  });

  it('rejects self role changes, administrator elevation/demotion, and identity edits', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'users/user-admin'),
        profile({
          uid: 'user-admin',
          email: 'admin@example.com',
          displayName: 'Admin',
          role: 'administrator',
        }),
      );
      await setDoc(
        doc(db, 'users/user-admin-2'),
        profile({
          uid: 'user-admin-2',
          email: 'admin2@example.com',
          displayName: 'Admin Two',
          role: 'administrator',
        }),
      );
      await setDoc(doc(db, 'users/user-member'), profile());
      await setDoc(
        doc(db, 'users/user-publisher'),
        profile({
          uid: 'user-publisher',
          email: 'publisher@example.com',
          displayName: 'Publisher',
          role: 'event-publisher',
        }),
      );
    });

    const admin = testEnv.authenticatedContext('user-admin', { email: 'admin@example.com' }).firestore();
    const memberCtx = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    const member = (await getDoc(doc(admin, 'users/user-member'))).data() as Record<string, unknown>;
    const adminProfile = (await getDoc(doc(admin, 'users/user-admin'))).data() as Record<string, unknown>;
    const admin2 = (await getDoc(doc(admin, 'users/user-admin-2'))).data() as Record<string, unknown>;
    const publisher = (await getDoc(doc(admin, 'users/user-publisher'))).data() as Record<string, unknown>;

    await assertFails(changeWebsiteRoleBatch(admin, 'user-admin', adminProfile, 'member', 'user-admin', 'self-role'));
    await assertFails(
      changeWebsiteRoleBatch(admin, 'user-member', member, 'administrator', 'user-admin', 'elevate-admin', {
        afterRole: 'administrator',
      }),
    );
    await assertFails(changeWebsiteRoleBatch(admin, 'user-admin-2', admin2, 'member', 'user-admin', 'demote-admin'));
    await assertFails(
      changeWebsiteRoleBatch(admin, 'user-member', member, 'volunteer-organizer', 'user-admin', 'identity-edit', {
        identityOverrides: { email: 'changed@example.com' },
      }),
    );
    await assertFails(
      changeWebsiteRoleBatch(memberCtx, 'user-member', member, 'event-publisher', 'user-member', 'member-self'),
    );
    await assertFails(
      changeWebsiteRoleBatch(admin, 'user-publisher', publisher, 'member', 'user-admin', 'no-audit', {
        skipAudit: true,
      }),
    );
    await assertFails(
      setDoc(doc(admin, 'userRoleAudits/orphan-role'), {
        targetUid: 'user-member',
        byUid: 'user-admin',
        beforeRole: 'member',
        afterRole: 'event-publisher',
        reason: 'Orphan audit.',
        at: serverTimestamp(),
      }),
    );
    await assertFails(
      changeWebsiteRoleBatch(admin, 'user-publisher', publisher, 'member', 'user-admin', 'stale-ts', {
        keepUpdatedAt: true,
      }),
    );
  });

  it('rejects incorrect and replayed role audits and supports valid transitions', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'users/user-admin'),
        profile({
          uid: 'user-admin',
          email: 'admin@example.com',
          displayName: 'Admin',
          role: 'administrator',
        }),
      );
      await setDoc(doc(db, 'users/user-member'), profile());
    });

    const admin = testEnv.authenticatedContext('user-admin', { email: 'admin@example.com' }).firestore();
    let current = (await getDoc(doc(admin, 'users/user-member'))).data() as Record<string, unknown>;

    await assertFails(
      changeWebsiteRoleBatch(admin, 'user-member', current, 'event-publisher', 'user-admin', 'wrong-before', {
        beforeRole: 'volunteer-organizer',
      }),
    );
    await assertSucceeds(
      changeWebsiteRoleBatch(admin, 'user-member', current, 'event-publisher', 'user-admin', 'to-publisher'),
    );
    current = (await getDoc(doc(admin, 'users/user-member'))).data() as Record<string, unknown>;
    await assertFails(changeWebsiteRoleBatch(admin, 'user-member', current, 'member', 'user-admin', 'to-publisher'));
    await assertSucceeds(
      changeWebsiteRoleBatch(admin, 'user-member', current, 'volunteer-organizer', 'user-admin', 'to-organizer'),
    );
    current = (await getDoc(doc(admin, 'users/user-member'))).data() as Record<string, unknown>;
    await assertSucceeds(changeWebsiteRoleBatch(admin, 'user-member', current, 'member', 'user-admin', 'to-member'));

    await assertFails(updateDoc(doc(admin, 'userRoleAudits/to-publisher'), { reason: 'Rewritten.' }));
    await assertFails(deleteDoc(doc(admin, 'userRoleAudits/to-publisher')));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(getDocs(collection(member, 'userRoleAudits')));
    await assertFails(getDoc(doc(member, 'userRoleAudits/to-publisher')));
  });

  it('denies unauthenticated reads and unknown collections', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-member'), profile());
      await setDoc(doc(db, 'secrets/alpha'), { value: true });
    });

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'users/user-member')));
    await assertFails(getDoc(doc(anon, 'secrets/alpha')));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(getDoc(doc(member, 'secrets/alpha')));
    await assertFails(getDocs(collection(member, 'users')));
  });

  it('keeps saved items owner-private, including from administrators', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-member'), profile());
      await setDoc(
        doc(db, 'users/user-admin'),
        profile({
          uid: 'user-admin',
          email: 'admin@example.com',
          displayName: 'Admin',
          role: 'administrator',
        }),
      );
      await setDoc(
        doc(db, 'users/user-other'),
        profile({
          uid: 'user-other',
          email: 'other@example.com',
          displayName: 'Other',
        }),
      );
    });

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertSucceeds(
      setDoc(doc(member, 'users/user-member/savedItems/article_privacy'), {
        type: 'article',
        sourceId: 'privacy',
        savedAt: serverTimestamp(),
        occurrenceId: null,
      }),
    );
    await assertSucceeds(
      setDoc(doc(member, 'users/user-member/savedItems/calendar_evt1_2026-12-20'), {
        type: 'calendar',
        sourceId: 'evt1',
        savedAt: serverTimestamp(),
        occurrenceId: '2026-12-20',
      }),
    );
    await assertFails(
      setDoc(doc(member, 'users/user-member/savedItems/article_bad'), {
        type: 'article',
        sourceId: '../evil',
        savedAt: serverTimestamp(),
        occurrenceId: null,
      }),
    );
    await assertFails(
      setDoc(doc(member, 'users/user-member/savedItems/article_privacy'), {
        type: 'article',
        sourceId: 'privacy',
        savedAt: serverTimestamp(),
        occurrenceId: null,
      }),
    );
    await assertFails(
      updateDoc(doc(member, 'users/user-member/savedItems/article_privacy'), {
        sourceId: 'terms',
      }),
    );

    const other = testEnv.authenticatedContext('user-other', { email: 'other@example.com' }).firestore();
    await assertFails(getDoc(doc(other, 'users/user-member/savedItems/article_privacy')));
    await assertFails(getDocs(collection(other, 'users/user-member/savedItems')));
    await assertFails(
      setDoc(doc(other, 'users/user-member/savedItems/article_hijack'), {
        type: 'article',
        sourceId: 'hijack',
        savedAt: serverTimestamp(),
        occurrenceId: null,
      }),
    );

    const admin = testEnv.authenticatedContext('user-admin', { email: 'admin@example.com' }).firestore();
    await assertFails(getDoc(doc(admin, 'users/user-member/savedItems/article_privacy')));
    await assertFails(getDocs(collection(admin, 'users/user-member/savedItems')));
    await assertFails(deleteDoc(doc(admin, 'users/user-member/savedItems/article_privacy')));

    await assertSucceeds(deleteDoc(doc(member, 'users/user-member/savedItems/article_privacy')));
  });

  it('keeps notification preferences and devices owner-private and blocks delivery job creation', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-member'), profile());
      await setDoc(
        doc(db, 'users/user-admin'),
        profile({
          uid: 'user-admin',
          email: 'admin@example.com',
          displayName: 'Admin',
          role: 'administrator',
        }),
      );
      await setDoc(
        doc(db, 'users/user-other'),
        profile({
          uid: 'user-other',
          email: 'other@example.com',
          displayName: 'Other',
        }),
      );
      await setDoc(doc(db, 'users/user-member/notifications/n1'), {
        type: 'volunteer_reminder',
        category: 'volunteerCommitments',
        title: 'Reminder',
        body: 'Your shift starts soon.',
        href: '/volunteer/mine/',
        sourceType: 'volunteer',
        sourceId: 'opp1',
        occurrenceId: null,
        createdAt: Timestamp.now(),
        readAt: null,
        dismissedAt: null,
        deliveryKey: 'n1',
      });
    });

    const fingerprint = 'a'.repeat(64);
    const deviceId = fingerprint.slice(0, 40);
    const prefs = {
      masterEnabled: true,
      pushOptIn: false,
      timezone: 'America/New_York',
      quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
      categories: {
        volunteerCommitments: { enabled: true, offsets: ['1d', '1h'] },
        savedCalendarEvents: { enabled: true, offsets: ['1d', '2h'] },
        importantAnnouncements: { enabled: true },
        volunteerCancellations: { enabled: true },
        savedEventCancellations: { enabled: true },
        materialScheduleChanges: { enabled: true },
      },
      updatedAt: serverTimestamp(),
    };

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertSucceeds(setDoc(doc(member, 'users/user-member/notificationPreferences/settings'), prefs));
    // The hours note category is optional, so preferences saved before it existed stay valid.
    const withHoursNote = { ...prefs, categories: { ...prefs.categories, volunteerHoursReporting: { enabled: false } } };
    await assertSucceeds(setDoc(doc(member, 'users/user-member/notificationPreferences/settings'), withHoursNote));
    await assertFails(
      setDoc(doc(member, 'users/user-member/notificationPreferences/settings'), {
        ...prefs,
        categories: { ...prefs.categories, volunteerHoursReporting: { enabled: true, offsets: ['1d'] } },
      }),
    );
    await assertFails(
      setDoc(doc(member, 'users/user-member/notificationPreferences/settings'), {
        ...prefs,
        categories: { ...prefs.categories, volunteerHoursDeadlines: { enabled: true } },
      }),
    );
    await assertSucceeds(
      setDoc(doc(member, 'users/user-member/notificationPreferences/settings'), {
        ...prefs,
        categories: {
          ...prefs.categories,
          calendarDraftReviews: { enabled: true },
          volunteerDraftReviews: { enabled: false },
        },
      }),
    );
    await assertFails(setDoc(doc(member, 'notificationTestLimits/user-member'), { dayCount: 1 }));
    await assertSucceeds(
      setDoc(doc(member, `users/user-member/notificationDevices/${deviceId}`), {
        tokenFingerprint: fingerprint,
        token: 'fcm-token-example-value-0001',
        deliveryAuth: 'ab'.repeat(32),
        enabled: true,
        label: 'This browser',
        userAgent: 'vitest',
        platform: 'unknown',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(member, 'users/user-member/notifications/n1'), {
        readAt: serverTimestamp(),
      }),
    );
    await assertFails(
      setDoc(doc(member, 'users/user-member/notifications/forged'), {
        type: 'volunteer_reminder',
        category: 'volunteerCommitments',
        title: 'Forged',
        body: 'Nope',
        href: '/volunteer/',
        sourceType: 'volunteer',
        sourceId: 'x',
        occurrenceId: null,
        createdAt: serverTimestamp(),
        readAt: null,
        dismissedAt: null,
        deliveryKey: 'forged',
      }),
    );
    await assertFails(
      setDoc(doc(member, 'reminderWork/job1'), {
        uid: 'user-member',
        status: 'pending',
      }),
    );
    await assertFails(setDoc(doc(member, 'notificationDeliveries/d1'), { uid: 'user-member' }));
    await assertFails(setDoc(doc(member, 'notificationOps/control'), { killSwitch: true }));
    await assertFails(setDoc(doc(member, 'announcementDispatch/a1'), { status: 'pending' }));
    await assertFails(getDoc(doc(member, 'notificationTestLimits/user-member')));

    const other = testEnv.authenticatedContext('user-other', { email: 'other@example.com' }).firestore();
    await assertFails(getDoc(doc(other, 'users/user-member/notificationPreferences/settings')));
    await assertFails(getDocs(collection(other, 'users/user-member/notificationDevices')));
    await assertFails(getDoc(doc(other, 'users/user-member/notifications/n1')));

    const admin = testEnv.authenticatedContext('user-admin', { email: 'admin@example.com' }).firestore();
    await assertFails(getDoc(doc(admin, 'users/user-member/notificationPreferences/settings')));
    await assertFails(getDocs(collection(admin, 'users/user-member/notificationDevices')));
    await assertFails(getDoc(doc(admin, 'users/user-member/notifications/n1')));
    await assertFails(
      updateDoc(doc(admin, 'users/user-member/notifications/n1'), {
        title: 'hijack',
      }),
    );
  });

  async function seedPublisher() {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'users/user-publisher'),
        profile({
          uid: 'user-publisher',
          email: 'publisher@example.com',
          displayName: 'Publisher',
          role: 'event-publisher',
        }),
      );
    });
  }

  function commitEventBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    eventId: string,
    event: Record<string, unknown>,
    uid: string,
    auditId: string,
  ) {
    const now = Timestamp.now();
    // Single batch: rules enforce audit + private via getAfter/existsAfter.
    const batch = writeBatch(db);
    batch.set(doc(db, `calendarEventAudits/${auditId}`), {
      eventId,
      action: 'create',
      at: now,
      byUid: uid,
      summary: 'Created event.',
      beforeStatus: null,
      afterStatus: event.status ?? 'draft',
    });
    batch.set(doc(db, `calendarEventPrivate/${eventId}`), {
      eventId,
      createdByUid: uid,
      updatedByUid: uid,
      lastAuditId: auditId,
      createdAt: now,
      updatedAt: now,
    });
    batch.set(doc(db, `calendarEvents/${eventId}`), event);
    return batch.commit();
  }

  it('lets publishers create drafts atomically with audits and keeps drafts private', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    await assertSucceeds(commitEventBatch(publisher, 'evt1', calendarEvent(), 'user-publisher', 'evt1'));

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'calendarEvents/evt1')));
    await assertFails(getDoc(doc(anon, 'calendarEventPrivate/evt1')));
    await assertFails(getDoc(doc(anon, 'calendarEventAudits/evt1')));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(getDoc(doc(member, 'calendarEvents/evt1')));
  });

  it('accepts the Other category and still refuses unknown categories', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    const other = { category: 'other', origin: 'independent', sourceUrl: null, verificationStatus: 'unverified', verifiedDate: null };
    await assertSucceeds(commitEventBatch(publisher, 'evt-other', calendarEvent(other), 'user-publisher', 'evt-other'));
    await assertSucceeds(
      commitEventBatch(publisher, 'evt-other-pub', calendarEvent({ ...other, status: 'published' }), 'user-publisher', 'evt-other-pub'),
    );
    await assertFails(
      commitEventBatch(publisher, 'evt-holiday', calendarEvent({ ...other, category: 'holiday' }), 'user-publisher', 'evt-holiday'),
    );
  });

  it('rejects private metadata or public creates without a matching same-batch audit', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    const now = Timestamp.now();
    await assertFails(
      setDoc(doc(publisher, 'calendarEventPrivate/evt-orphan'), {
        eventId: 'evt-orphan',
        createdByUid: 'user-publisher',
        updatedByUid: 'user-publisher',
        lastAuditId: 'evt-orphan',
        createdAt: now,
        updatedAt: now,
      }),
    );
    await assertFails(setDoc(doc(publisher, 'calendarEvents/evt-no-audit'), calendarEvent()));
  });

  it('rejects orphan audit creation, standalone event updates, and reuse of previous audits', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    const now = Timestamp.now();

    await assertFails(
      setDoc(doc(publisher, 'calendarEventAudits/evt-orphan-audit'), {
        eventId: 'evt-orphan-audit',
        action: 'create',
        at: now,
        byUid: 'user-publisher',
        summary: 'Orphan audit.',
        beforeStatus: null,
        afterStatus: 'draft',
      }),
    );

    await assertSucceeds(commitEventBatch(publisher, 'evt-guard', calendarEvent(), 'user-publisher', 'evt-guard'));

    let eventData: Record<string, unknown> = {};
    let privateData: Record<string, unknown> = {};
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      eventData = (await getDoc(doc(db, 'calendarEvents/evt-guard'))).data() as Record<string, unknown>;
      privateData = (await getDoc(doc(db, 'calendarEventPrivate/evt-guard'))).data() as Record<string, unknown>;
      await setDoc(doc(db, 'calendarEventAudits/preexisting-audit'), {
        eventId: 'evt-guard',
        action: 'update',
        at: now,
        byUid: 'user-publisher',
        summary: 'Pre-seeded audit to attempt reuse.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
      });
    });

    await assertFails(
      updateDoc(doc(publisher, 'calendarEvents/evt-guard'), {
        title: 'Standalone update without audit',
        updatedAt: Timestamp.now(),
      }),
    );

    // Point private+event at an audit that already exists (!exists fails) — no new audit write.
    const reuseBatch = writeBatch(publisher);
    reuseBatch.set(doc(publisher, 'calendarEventPrivate/evt-guard'), {
      ...privateData,
      lastAuditId: 'preexisting-audit',
      updatedByUid: 'user-publisher',
      updatedAt: Timestamp.now(),
    });
    reuseBatch.set(doc(publisher, 'calendarEvents/evt-guard'), {
      ...eventData,
      title: 'Reuse preexisting audit',
      updatedAt: Timestamp.now(),
    });
    await assertFails(reuseBatch.commit());
  });

  it('allows anonymous reads of published and cancelled events only and hides private metadata', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'calendarEvents/pub1'), calendarEvent({ status: 'published' }));
      await setDoc(
        doc(db, 'calendarEvents/can1'),
        calendarEvent({
          status: 'cancelled',
          cancellationNotice: 'Cancelled for weather.',
        }),
      );
      await setDoc(doc(db, 'calendarEvents/arch1'), calendarEvent({ status: 'archived' }));
      await setDoc(doc(db, 'calendarEventPrivate/pub1'), {
        eventId: 'pub1',
        createdByUid: 'user-publisher',
        updatedByUid: 'user-publisher',
        lastAuditId: 'x',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
    });

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anon, 'calendarEvents/pub1')));
    await assertSucceeds(getDoc(doc(anon, 'calendarEvents/can1')));
    await assertFails(getDoc(doc(anon, 'calendarEvents/arch1')));
    await assertFails(getDoc(doc(anon, 'calendarEventPrivate/pub1')));
  });

  it('denies members from writing events and keeps audits append-only', async () => {
    await seedPublisher();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-member'), profile());
    });

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(commitEventBatch(member, 'evt2', calendarEvent(), 'user-member', 'evt2'));

    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    await assertSucceeds(commitEventBatch(publisher, 'evt3', calendarEvent(), 'user-publisher', 'evt3'));
    await assertFails(
      updateDoc(doc(publisher, 'calendarEventAudits/evt3'), {
        summary: 'tamper',
      }),
    );
  });

  it('rejects publishing official events without source verification and rejects verified member-reported labels', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();

    await assertFails(
      commitEventBatch(
        publisher,
        'evt-official-bad',
        calendarEvent({
          status: 'published',
          sourceUrl: null,
          verificationStatus: 'unverified',
          verifiedDate: null,
        }),
        'user-publisher',
        'evt-official-bad',
      ),
    );

    await assertFails(
      commitEventBatch(
        publisher,
        'evt-member-verified',
        calendarEvent({
          origin: 'member-reported',
          category: 'social',
          verificationStatus: 'verified',
          sourceType: 'member-report',
          sourceUrl: 'https://example.com/member',
        }),
        'user-publisher',
        'evt-member-verified',
      ),
    );

    await assertSucceeds(
      commitEventBatch(
        publisher,
        'evt-official-ok',
        calendarEvent({ status: 'published' }),
        'user-publisher',
        'evt-official-ok',
      ),
    );
  });

  it('accepts a verification dated today or earlier in America/New_York and refuses a later one', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    const offline = { status: 'published', sourceUrl: null, sourceMedium: 'offline', sourceAttribution: 'Notice posted in the lodge' };
    const publish = (id: string, verifiedDate: string) =>
      commitEventBatch(publisher, id, calendarEvent({ ...offline, verifiedDate }), 'user-publisher', id);
    const daysFromToday = (days: number) => {
      const date = new Date(`${todayInEventZone()}T12:00:00Z`);
      date.setUTCDate(date.getUTCDate() + days);
      return date.toISOString().slice(0, 10);
    };

    await assertSucceeds(publish('evt-today', todayInEventZone()));
    await assertSucceeds(publish('evt-earlier', daysFromToday(-30)));
    await assertFails(publish('evt-later', daysFromToday(2)));
    await assertFails(publish('evt-far', '2099-01-01'));
  });

  it('accepts verified information from an offline source or an editor’s direct confirmation without a link, and requires attribution', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    const publish = (id: string, overrides: Record<string, unknown>) =>
      commitEventBatch(publisher, id, calendarEvent({ status: 'published', sourceUrl: null, ...overrides }), 'user-publisher', id);

    await assertSucceeds(publish('evt-offline', { sourceMedium: 'offline', sourceAttribution: 'Notice posted in the lodge, December 20, 2026' }));
    await assertSucceeds(
      publish('evt-direct', { sourceMedium: 'direct-confirmation', sourceAttribution: 'Confirmed with the lodge Secretary, December 22, 2026' }),
    );
    await assertSucceeds(
      publish('evt-offline-link', {
        sourceMedium: 'offline',
        sourceAttribution: 'Printed bulletin, January 2027',
        sourceUrl: 'https://example.com/scan',
      }),
    );

    // Attribution stays required: a description offline, a link online, and none of them for unverified official events.
    await assertFails(publish('evt-offline-bare', { sourceMedium: 'offline', sourceAttribution: null }));
    await assertFails(publish('evt-direct-bare', { sourceMedium: 'direct-confirmation' }));
    await assertFails(publish('evt-online-bare', { sourceMedium: 'online', sourceAttribution: 'Lodge website' }));
    await assertFails(publish('evt-legacy-bare', {}));
    await assertFails(
      publish('evt-unverified', {
        sourceMedium: 'offline',
        sourceAttribution: 'Notice posted in the lodge',
        verificationStatus: 'needs-review',
        verifiedDate: null,
      }),
    );
    await assertFails(
      publish('evt-undated', { sourceMedium: 'offline', sourceAttribution: 'Notice posted in the lodge', verifiedDate: null }),
    );

    // Any verified event needs attribution, not only official ones; unverified drafts need none.
    const independent = { category: 'social', origin: 'independent', status: 'draft', sourceUrl: null };
    await assertFails(commitEventBatch(publisher, 'evt-ind', calendarEvent(independent), 'user-publisher', 'evt-ind'));
    await assertSucceeds(
      commitEventBatch(
        publisher,
        'evt-ind-ok',
        calendarEvent({ ...independent, sourceMedium: 'offline', sourceAttribution: 'Flyer at the bar, January 2027' }),
        'user-publisher',
        'evt-ind-ok',
      ),
    );
    await assertSucceeds(
      commitEventBatch(
        publisher,
        'evt-ind-draft',
        calendarEvent({ ...independent, verificationStatus: 'unverified', verifiedDate: null }),
        'user-publisher',
        'evt-ind-draft',
      ),
    );

    // Descriptions are public: no contact details, fragments, oversize text or unknown media.
    for (const [id, overrides] of [
      ['evt-email', { sourceMedium: 'offline', sourceAttribution: 'Ask secretary@example.org' }],
      ['evt-phone', { sourceMedium: 'offline', sourceAttribution: 'Call (856) 555-0142' }],
      ['evt-short', { sourceMedium: 'offline', sourceAttribution: 'ok' }],
      ['evt-long', { sourceMedium: 'offline', sourceAttribution: 'x'.repeat(241) }],
      ['evt-medium', { sourceMedium: 'rumor', sourceAttribution: 'Heard at the bar' }],
    ] as const) {
      await assertFails(publish(id, overrides));
    }
  });

  async function seedOrganizer() {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'users/user-organizer'),
        profile({
          uid: 'user-organizer',
          email: 'organizer@example.com',
          displayName: 'Organizer',
          role: 'volunteer-organizer',
        }),
      );
      await setDoc(doc(db, 'users/user-member'), profile());
      await setDoc(
        doc(db, 'users/user-member-2'),
        profile({
          uid: 'user-member-2',
          email: 'member2@example.com',
          displayName: 'Member Two',
        }),
      );
    });
  }

  function commitOpportunityBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    opportunityId: string,
    opportunity: Record<string, unknown>,
    uid: string,
    auditId: string,
    organizerContactLabel: string | null = null,
  ) {
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId,
      action: 'create',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Created opportunity.',
      beforeStatus: null,
      afterStatus: opportunity.status ?? 'draft',
      registrationUid: null,
      registrationStatus: null,
    });
    batch.set(doc(db, `volunteerOpportunityPrivate/${opportunityId}`), {
      opportunityId,
      createdByUid: uid,
      updatedByUid: uid,
      lastAuditId: auditId,
      organizerContactLabel,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}`), {
      ...opportunity,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return batch.commit();
  }

  function registerBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    opportunityId: string,
    uid: string,
    displayName: string,
    before: Record<string, unknown>,
    auditId: string,
  ) {
    const nextCount = Number(before.confirmedCount) + 1;
    const nextStatus = nextCount >= Number(before.volunteersRequested) ? 'filled' : 'open';
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}/registrations/${uid}`), {
      opportunityId,
      uid,
      status: 'confirmed',
      displayName,
      lastAuditId: auditId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}`), {
      ...before,
      confirmedCount: nextCount,
      status: nextStatus,
      hasRegistrationHistory: true,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId,
      action: 'register',
      at: serverTimestamp(),
      byUid: uid,
      summary: `Registration confirmed (${nextCount}/${before.volunteersRequested}).`,
      beforeStatus: before.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'confirmed',
    });
    return batch.commit();
  }

  it('lets organizers create draft opportunities and keeps drafts private from anonymous users', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    await assertSucceeds(
      commitOpportunityBatch(organizer, 'vol1', volunteerOpportunity(), 'user-organizer', 'vol1'),
    );

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'volunteerOpportunities/vol1')));
    await assertFails(getDoc(doc(anon, 'volunteerOpportunityPrivate/vol1')));

    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' });
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(
        doc(context.firestore(), 'users/user-publisher'),
        profile({
          uid: 'user-publisher',
          email: 'publisher@example.com',
          role: 'event-publisher',
        }),
      );
    });
    await assertFails(
      commitOpportunityBatch(
        publisher.firestore(),
        'vol-pub',
        volunteerOpportunity(),
        'user-publisher',
        'vol-pub',
      ),
    );
  });

  it('allows anonymous reads of open opportunities and member registration with capacity enforcement', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 1, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-open', openOpp, 'user-organizer', 'vol-open'));
    const storedOpen = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-open'))).data() as Record<
      string,
      unknown
    >;

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anon, 'volunteerOpportunities/vol-open')));
    await assertFails(getDocs(collection(anon, 'volunteerOpportunities/vol-open/registrations')));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertSucceeds(
      registerBatch(member, 'vol-open', 'user-member', 'Member Example', storedOpen, 'reg-audit-1'),
    );

    const filled = await getDoc(doc(member, 'volunteerOpportunities/vol-open'));
    expect(filled.data()?.confirmedCount).toBe(1);
    expect(filled.data()?.status).toBe('filled');
    expect(filled.data()?.hasRegistrationHistory).toBe(true);

    const member2 = testEnv.authenticatedContext('user-member-2', { email: 'member2@example.com' }).firestore();
    const afterFill = (await getDoc(doc(member2, 'volunteerOpportunities/vol-open'))).data() as Record<
      string,
      unknown
    >;
    await assertFails(
      registerBatch(member2, 'vol-open', 'user-member-2', 'Member Two', afterFill, 'reg-audit-2'),
    );

    await assertFails(getDoc(doc(member2, 'volunteerOpportunities/vol-open/registrations/user-member')));
    await assertSucceeds(getDoc(doc(member, 'volunteerOpportunities/vol-open/registrations/user-member')));
  });

  it('rejects direct confirmedCount manipulation without a registration write', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 2, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-guard', openOpp, 'user-organizer', 'vol-guard'));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(
      updateDoc(doc(member, 'volunteerOpportunities/vol-guard'), {
        confirmedCount: 2,
        status: 'filled',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('rejects public contact labels with email or phone and keeps organizers-only labels private', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    await assertFails(
      commitOpportunityBatch(
        organizer,
        'vol-email',
        volunteerOpportunity({
          status: 'open',
          contactVisibility: 'public',
          contactLabel: 'reach me@example.com',
        }),
        'user-organizer',
        'vol-email',
      ),
    );
    await assertFails(
      commitOpportunityBatch(
        organizer,
        'vol-leak',
        volunteerOpportunity({
          status: 'open',
          contactVisibility: 'organizers-only',
          contactLabel: 'House Committee phone',
        }),
        'user-organizer',
        'vol-leak',
      ),
    );
    await assertSucceeds(
      commitOpportunityBatch(
        organizer,
        'vol-private-contact',
        volunteerOpportunity({
          status: 'open',
          contactVisibility: 'organizers-only',
          contactLabel: null,
        }),
        'user-organizer',
        'vol-private-contact',
        'Ask the House Committee',
      ),
    );
  });

  it('rejects registration capacity updates that omit the matching audit', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 2, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-audit', openOpp, 'user-organizer', 'vol-audit'));
    const stored = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-audit'))).data() as Record<
      string,
      unknown
    >;

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    const batch = writeBatch(member);
    batch.set(doc(member, 'volunteerOpportunities/vol-audit/registrations/user-member'), {
      opportunityId: 'vol-audit',
      uid: 'user-member',
      status: 'confirmed',
      displayName: 'Member',
      lastAuditId: 'missing-audit',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(member, 'volunteerOpportunities/vol-audit'), {
      ...stored,
      confirmedCount: 1,
      status: 'open',
      hasRegistrationHistory: true,
      updatedAt: serverTimestamp(),
    });
    await assertFails(batch.commit());
  });

  function updateOpportunityBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    opportunityId: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    uid: string,
    auditId: string,
  ) {
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId,
      action: 'update',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Updated opportunity.',
      beforeStatus: before.status,
      afterStatus: after.status,
      registrationUid: null,
      registrationStatus: null,
    });
    batch.update(doc(db, `volunteerOpportunityPrivate/${opportunityId}`), {
      updatedByUid: uid,
      lastAuditId: auditId,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}`), {
      ...after,
      createdAt: before.createdAt,
      updatedAt: serverTimestamp(),
    });
    return batch.commit();
  }

  function cancelRegistrationBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    opportunityId: string,
    uid: string,
    before: Record<string, unknown>,
    auditId: string,
  ) {
    const nextCount = Number(before.confirmedCount) - 1;
    const nextStatus =
      before.status === 'cancelled'
        ? 'cancelled'
        : nextCount >= Number(before.volunteersRequested)
          ? 'filled'
          : 'open';
    const batch = writeBatch(db);
    batch.update(doc(db, `volunteerOpportunities/${opportunityId}/registrations/${uid}`), {
      status: 'cancelled',
      lastAuditId: auditId,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}`), {
      ...before,
      confirmedCount: nextCount,
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId,
      action: 'cancel-registration',
      at: serverTimestamp(),
      byUid: uid,
      summary: `Registration cancelled (${nextCount}/${before.volunteersRequested}).`,
      beforeStatus: before.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'cancelled',
    });
    return batch.commit();
  }

  it('rejects invalid manager lifecycle transitions and unverified lodge-official opens', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const draft = volunteerOpportunity({ status: 'draft' });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-life', draft, 'user-organizer', 'vol-life'));
    const storedDraft = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-life'))).data() as Record<
      string,
      unknown
    >;

    await assertFails(
      updateOpportunityBatch(
        organizer,
        'vol-life',
        storedDraft,
        { ...storedDraft, status: 'completed' },
        'user-organizer',
        'vol-life-bad',
      ),
    );

    await assertFails(
      commitOpportunityBatch(
        organizer,
        'vol-official',
        volunteerOpportunity({
          status: 'open',
          origin: 'lodge-official',
          sourceUrl: null,
          verificationStatus: 'unverified',
          verifiedDate: null,
        }),
        'user-organizer',
        'vol-official',
      ),
    );

    await assertSucceeds(
      commitOpportunityBatch(
        organizer,
        'vol-official-ok',
        volunteerOpportunity({
          status: 'open',
          origin: 'lodge-official',
          sourceUrl: 'https://example.com/lodge-notice',
          sourceType: 'lodge-notice',
          verificationStatus: 'verified',
          verifiedDate: '2026-12-16',
        }),
        'user-organizer',
        'vol-official-ok',
      ),
    );
  });

  it('rejects registration after registrationClosesAt and preserves cancelled status on cancel', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const expired = volunteerOpportunity({
      status: 'open',
      startDate: '2020-01-01',
      endDate: '2020-01-02',
      timeKnown: true,
      startTime: '09:00',
      endTime: '11:00',
      volunteersRequested: 2,
      confirmedCount: 0,
      registrationClosesAt: Timestamp.fromMillis(Date.now() - 60_000),
    });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-expired', expired, 'user-organizer', 'vol-expired'));
    const expiredStored = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-expired'))).data() as Record<
      string,
      unknown
    >;

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(
      registerBatch(member, 'vol-expired', 'user-member', 'Member Example', expiredStored, 'reg-expired'),
    );

    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 2, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-keep', openOpp, 'user-organizer', 'vol-keep'));
    const keepStored = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-keep'))).data() as Record<
      string,
      unknown
    >;
    await assertSucceeds(
      registerBatch(member, 'vol-keep', 'user-member', 'Member Example', keepStored, 'reg-keep-1'),
    );

    const afterReg = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-keep'))).data() as Record<
      string,
      unknown
    >;
    await assertSucceeds(
      updateOpportunityBatch(
        organizer,
        'vol-keep',
        afterReg,
        {
          ...afterReg,
          status: 'cancelled',
          cancellationNotice: 'Weather forced a postponement.',
        },
        'user-organizer',
        'vol-keep-cancel',
      ),
    );

    const cancelledOpp = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-keep'))).data() as Record<
      string,
      unknown
    >;
    await assertSucceeds(
      cancelRegistrationBatch(member, 'vol-keep', 'user-member', cancelledOpp, 'reg-keep-cancel'),
    );
    const kept = await getDoc(doc(member, 'volunteerOpportunities/vol-keep'));
    expect(kept.data()?.status).toBe('cancelled');
    expect(kept.data()?.confirmedCount).toBe(0);
    expect(kept.data()?.hasRegistrationHistory).toBe(true);
  });

  it('rejects resetting hasRegistrationHistory and accepts registration while registrationClosesAt is future', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 2, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-hist', openOpp, 'user-organizer', 'vol-hist'));
    const stored = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-hist'))).data() as Record<
      string,
      unknown
    >;
    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertSucceeds(registerBatch(member, 'vol-hist', 'user-member', 'Member Example', stored, 'reg-hist-1'));

    const after = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-hist'))).data() as Record<
      string,
      unknown
    >;
    await assertFails(
      updateOpportunityBatch(
        organizer,
        'vol-hist',
        after,
        { ...after, hasRegistrationHistory: false },
        'user-organizer',
        'vol-hist-reset',
      ),
    );
  });

  it('lets members query only their own registration collection group', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 3, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-cg', openOpp, 'user-organizer', 'vol-cg'));
    const stored = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-cg'))).data() as Record<string, unknown>;

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    const member2 = testEnv.authenticatedContext('user-member-2', { email: 'member2@example.com' }).firestore();
    await assertSucceeds(registerBatch(member, 'vol-cg', 'user-member', 'Member Example', stored, 'reg-cg-1'));
    const afterFirst = (await getDoc(doc(organizer, 'volunteerOpportunities/vol-cg'))).data() as Record<
      string,
      unknown
    >;
    await assertSucceeds(
      registerBatch(member2, 'vol-cg', 'user-member-2', 'Member Two', afterFirst, 'reg-cg-2'),
    );

    await assertSucceeds(
      getDocs(query(collectionGroup(member, 'registrations'), where('uid', '==', 'user-member'))),
    );
    await assertFails(
      getDocs(query(collectionGroup(member, 'registrations'), where('uid', '==', 'user-member-2'))),
    );
  });

  describe('announcements', () => {
    async function seedAnnouncementRoles() {
      await testEnv.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore();
        await setDoc(
          doc(db, 'users/user-admin'),
          profile({ uid: 'user-admin', email: 'admin@example.com', displayName: 'Admin', role: 'administrator' }),
        );
        await setDoc(
          doc(db, 'users/user-admin-2'),
          profile({
            uid: 'user-admin-2',
            email: 'admin2@example.com',
            displayName: 'Admin Two',
            role: 'administrator',
          }),
        );
        await setDoc(
          doc(db, 'users/user-publisher'),
          profile({ uid: 'user-publisher', email: 'publisher@example.com', displayName: 'Publisher', role: 'event-publisher' }),
        );
        await setDoc(
          doc(db, 'users/user-organizer'),
          profile({ uid: 'user-organizer', email: 'organizer@example.com', displayName: 'Organizer', role: 'volunteer-organizer' }),
        );
        await setDoc(doc(db, 'users/user-member'), profile());
      });
    }

    const contexts = () => ({
      admin: testEnv.authenticatedContext('user-admin', { email: 'admin@example.com' }).firestore(),
      admin2: testEnv.authenticatedContext('user-admin-2', { email: 'admin2@example.com' }).firestore(),
      publisher: testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore(),
      organizer: testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore(),
      member: testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore(),
      anon: testEnv.unauthenticatedContext().firestore(),
    });

    function announcementUpdateAction(
      beforeStatus: unknown,
      afterStatus: unknown,
    ): 'update' | 'publish' | 'unpublish' | 'archive' {
      if (beforeStatus === afterStatus) return 'update';
      if (beforeStatus === 'draft' && afterStatus === 'published') return 'publish';
      if (beforeStatus === 'published' && afterStatus === 'draft') return 'unpublish';
      if (
        (beforeStatus === 'draft' || beforeStatus === 'published') &&
        afterStatus === 'archived'
      ) {
        return 'archive';
      }
      return 'update';
    }

    function createAnnouncementBatch(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      db: any,
      id: string,
      record: Record<string, unknown>,
      uid: string,
      options: { auditId?: string; skipAudit?: boolean; skipPrivate?: boolean } = {},
    ) {
      const auditId = options.auditId ?? id;
      const batch = writeBatch(db);
      if (!options.skipAudit) {
        batch.set(doc(db, `announcementAudits/${auditId}`), {
          announcementId: id,
          action: 'create',
          at: serverTimestamp(),
          byUid: uid,
          summary: 'Created announcement.',
          beforeStatus: null,
          afterStatus: record.status ?? 'draft',
        });
      }
      if (!options.skipPrivate) {
        batch.set(doc(db, `announcementPrivate/${id}`), {
          announcementId: id,
          createdByUid: uid,
          updatedByUid: uid,
          lastAuditId: auditId,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      batch.set(doc(db, `announcements/${id}`), record);
      return batch.commit();
    }

    function updateAnnouncementBatch(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      db: any,
      id: string,
      before: Record<string, unknown>,
      after: Record<string, unknown>,
      uid: string,
      auditId: string,
      options: {
        movePointer?: boolean;
        skipAnnouncement?: boolean;
        skipPrivate?: boolean;
        skipAudit?: boolean;
        keepUpdatedAt?: boolean;
        action?: string;
        beforeStatus?: unknown;
        afterStatus?: unknown;
      } = {},
    ) {
      const afterStatus = options.afterStatus ?? after.status ?? before.status;
      const beforeStatus = options.beforeStatus ?? before.status;
      const action = options.action ?? announcementUpdateAction(beforeStatus, afterStatus);
      const batch = writeBatch(db);
      if (!options.skipAudit) {
        batch.set(doc(db, `announcementAudits/${auditId}`), {
          announcementId: id,
          action,
          at: serverTimestamp(),
          byUid: uid,
          summary: 'Updated announcement.',
          beforeStatus,
          afterStatus,
        });
      }
      if (options.movePointer !== false && !options.skipPrivate) {
        batch.update(doc(db, `announcementPrivate/${id}`), {
          updatedByUid: uid,
          lastAuditId: auditId,
          updatedAt: serverTimestamp(),
        });
      }
      if (!options.skipAnnouncement) {
        batch.set(doc(db, `announcements/${id}`), {
          ...before,
          ...after,
          status: afterStatus,
          createdAt: 'createdAt' in after ? after.createdAt : before.createdAt,
          updatedAt: options.keepUpdatedAt ? before.updatedAt : serverTimestamp(),
        });
      }
      return batch.commit();
    }

    function liveQuery(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      db: any,
      extra: QueryConstraint[] = [],
      bounds = { publish: Date.now() - 5_000, expire: Date.now() + 60_000 },
    ) {
      return getDocs(
        query(
          collection(db, 'announcements'),
          where('status', '==', 'published'),
          ...extra,
          where('publishAt', '<=', Timestamp.fromMillis(bounds.publish)),
          where('expiresAt', '>', Timestamp.fromMillis(bounds.expire)),
          orderBy('publishAt', 'desc'),
          orderBy('expiresAt', 'desc'),
        ),
      );
    }

    it('lets administrators create drafts atomically and keeps drafts private', async () => {
      await seedAnnouncementRoles();
      const { admin, publisher, organizer, member, anon } = contexts();
      await assertSucceeds(createAnnouncementBatch(admin, 'ann-draft', announcement(), 'user-admin'));

      for (const db of [anon, member, publisher, organizer]) {
        await assertFails(getDoc(doc(db, 'announcements/ann-draft')));
        await assertFails(getDoc(doc(db, 'announcementPrivate/ann-draft')));
        await assertFails(getDoc(doc(db, 'announcementAudits/ann-draft')));
      }
      await assertSucceeds(getDoc(doc(admin, 'announcements/ann-draft')));
      await assertSucceeds(getDoc(doc(admin, 'announcementPrivate/ann-draft')));
      await assertSucceeds(getDocs(collection(admin, 'announcements')));
      await assertSucceeds(
        getDocs(query(collection(admin, 'announcementAudits'), where('announcementId', '==', 'ann-draft'))),
      );
      await assertFails(getDocs(collection(anon, 'announcements')));
    });

    it('denies event publishers, volunteer organizers, and members from writing announcements', async () => {
      await seedAnnouncementRoles();
      const { publisher, organizer, member, anon } = contexts();
      await assertFails(createAnnouncementBatch(publisher, 'ann-pub', announcement(), 'user-publisher'));
      await assertFails(createAnnouncementBatch(organizer, 'ann-org', announcement(), 'user-organizer'));
      await assertFails(createAnnouncementBatch(member, 'ann-mem', announcement(), 'user-member'));
      await assertFails(
        createAnnouncementBatch(
          publisher,
          'ann-pub-live',
          announcement({ status: 'published', verificationStatus: 'verified', verifiedDate: '2027-01-01' }),
          'user-publisher',
        ),
      );
      await assertFails(createAnnouncementBatch(anon, 'ann-anon', announcement(), 'anon'));
    });

    it('shows published announcements only inside the publishAt/expiresAt window', async () => {
      await seedAnnouncementRoles();
      const { admin, anon, member } = contexts();
      const verified = { status: 'published', verificationStatus: 'verified', verifiedDate: '2027-01-01' };
      const hour = 3_600_000;
      await assertSucceeds(
        createAnnouncementBatch(
          admin,
          'ann-live',
          announcement({ ...verified, publishAt: Timestamp.fromMillis(Date.now() - 60_000) }),
          'user-admin',
        ),
      );
      await assertSucceeds(createAnnouncementBatch(admin, 'ann-now', announcement(verified), 'user-admin'));
      await assertSucceeds(
        createAnnouncementBatch(
          admin,
          'ann-scheduled',
          announcement({ ...verified, publishAt: Timestamp.fromMillis(Date.now() + hour) }),
          'user-admin',
        ),
      );
      await assertSucceeds(
        createAnnouncementBatch(
          admin,
          'ann-expired',
          announcement({
            ...verified,
            publishAt: Timestamp.fromMillis(Date.now() - 2 * hour),
            expiresAt: Timestamp.fromMillis(Date.now() - hour),
          }),
          'user-admin',
        ),
      );
      await assertSucceeds(
        createAnnouncementBatch(
          admin,
          'ann-expiring-soon',
          announcement({ ...verified, expiresAt: Timestamp.fromMillis(Date.now() + 10_000) }),
          'user-admin',
        ),
      );

      // publishAt == commit time is readable by id right after the write.
      await assertSucceeds(getDoc(doc(anon, 'announcements/ann-now')));
      await assertSucceeds(getDoc(doc(anon, 'announcements/ann-live')));
      await assertSucceeds(getDoc(doc(member, 'announcements/ann-live')));
      await assertFails(getDoc(doc(anon, 'announcements/ann-scheduled')));
      await assertFails(getDoc(doc(anon, 'announcements/ann-expired')));
      await assertSucceeds(getDoc(doc(anon, 'announcements/ann-expiring-soon')));
      await assertSucceeds(getDoc(doc(admin, 'announcements/ann-scheduled')));
      await assertSucceeds(getDoc(doc(admin, 'announcements/ann-expired')));

      // List queries must bound publishAt/expiresAt so every row satisfies the rule.
      // The skewed bounds hide just-published and nearly expired rows.
      const live = await assertSucceeds(liveQuery(anon));
      expect(live.docs.map((row) => row.id)).toEqual(['ann-live']);
      await assertSucceeds(liveQuery(anon, [where('pinned', '==', false)]));
      await assertSucceeds(liveQuery(anon, [where('category', '==', 'announcement')]));
      await assertFails(getDocs(query(collection(anon, 'announcements'), where('status', '==', 'published'))));
      await assertFails(liveQuery(anon, [], { publish: Date.now() + hour, expire: Date.now() + 60_000 }));
      await assertFails(liveQuery(anon, [], { publish: Date.now() - 5_000, expire: Date.now() - hour }));
    });

    it('rejects expiresAt at or before publishAt and missing schedule fields', async () => {
      await seedAnnouncementRoles();
      const { admin } = contexts();
      const at = Timestamp.fromMillis(Date.now() + 3_600_000);
      await assertFails(createAnnouncementBatch(admin, 'ann-equal', announcement({ publishAt: at, expiresAt: at }), 'user-admin'));
      await assertFails(
        createAnnouncementBatch(
          admin,
          'ann-before',
          announcement({ publishAt: at, expiresAt: Timestamp.fromMillis(at.toMillis() - 1) }),
          'user-admin',
        ),
      );
      const missing = announcement();
      delete (missing as Record<string, unknown>).expiresAt;
      await assertFails(createAnnouncementBatch(admin, 'ann-missing', missing, 'user-admin'));
      await assertFails(createAnnouncementBatch(admin, 'ann-string', announcement({ publishAt: '2027-01-01' }), 'user-admin'));
    });

    it('requires verification to publish and an https source for official announcements', async () => {
      await seedAnnouncementRoles();
      const { admin } = contexts();
      await assertFails(createAnnouncementBatch(admin, 'ann-unverified', announcement({ status: 'published' }), 'user-admin'));
      await assertFails(
        createAnnouncementBatch(admin, 'ann-verified-nodate', announcement({ verificationStatus: 'verified' }), 'user-admin'),
      );
      const official = {
        status: 'published',
        origin: 'lodge-official',
        verificationStatus: 'verified',
        verifiedDate: '2027-01-01',
      };
      await assertFails(createAnnouncementBatch(admin, 'ann-off-none', announcement(official), 'user-admin'));
      await assertFails(
        createAnnouncementBatch(
          admin,
          'ann-off-http',
          announcement({ ...official, sourceUrl: 'http://example.org/notice' }),
          'user-admin',
        ),
      );
      await assertSucceeds(
        createAnnouncementBatch(
          admin,
          'ann-off-https',
          announcement({ ...official, sourceUrl: 'https://example.org/notice' }),
          'user-admin',
        ),
      );
      await assertSucceeds(
        createAnnouncementBatch(admin, 'ann-off-draft', announcement({ origin: 'lodge-official' }), 'user-admin'),
      );
      await assertFails(
        createAnnouncementBatch(admin, 'ann-uid', announcement({ createdByUid: 'user-admin' }), 'user-admin'),
      );
    });

    it('requires the audit and private companion in the same batch', async () => {
      await seedAnnouncementRoles();
      const { admin } = contexts();
      await assertFails(createAnnouncementBatch(admin, 'ann-no-audit', announcement(), 'user-admin', { skipAudit: true }));
      await assertFails(createAnnouncementBatch(admin, 'ann-no-private', announcement(), 'user-admin', { skipPrivate: true }));
      await assertFails(
        createAnnouncementBatch(admin, 'ann-wrong-audit', announcement(), 'user-admin', { auditId: 'other-audit' }),
      );
      await assertFails(
        setDoc(doc(admin, 'announcementAudits/orphan'), {
          announcementId: 'ann-ghost',
          action: 'create',
          at: serverTimestamp(),
          byUid: 'user-admin',
          summary: 'Orphan audit.',
          beforeStatus: null,
          afterStatus: 'draft',
        }),
      );
    });

    it('supports publish/unpublish/archive updates with paired audits and blocks replays', async () => {
      await seedAnnouncementRoles();
      const { admin, anon, publisher } = contexts();
      await assertSucceeds(createAnnouncementBatch(admin, 'ann-life', announcement(), 'user-admin'));
      const draft = (await getDoc(doc(admin, 'announcements/ann-life'))).data() as Record<string, unknown>;
      const publish = { status: 'published', verificationStatus: 'verified', verifiedDate: '2027-01-01', publishAt: serverTimestamp() };

      await assertFails(updateAnnouncementBatch(publisher, 'ann-life', draft, publish, 'user-publisher', 'pub-attempt'));
      await assertFails(
        updateAnnouncementBatch(admin, 'ann-life', draft, publish, 'user-admin', 'no-pointer', { movePointer: false }),
      );
      await assertSucceeds(updateAnnouncementBatch(admin, 'ann-life', draft, publish, 'user-admin', 'audit-publish'));
      await assertSucceeds(getDoc(doc(anon, 'announcements/ann-life')));

      const published = (await getDoc(doc(admin, 'announcements/ann-life'))).data() as Record<string, unknown>;
      // Concurrent/stale replay: reusing an existing audit id is rejected.
      await assertFails(
        updateAnnouncementBatch(admin, 'ann-life', published, { status: 'draft' }, 'user-admin', 'audit-publish'),
      );
      await assertFails(
        updateAnnouncementBatch(admin, 'ann-life', published, { createdAt: Timestamp.now(), status: 'draft' }, 'user-admin', 'audit-created'),
      );
      await assertSucceeds(
        updateAnnouncementBatch(admin, 'ann-life', published, { status: 'draft' }, 'user-admin', 'audit-unpublish'),
      );
      await assertFails(getDoc(doc(anon, 'announcements/ann-life')));

      const unpublished = (await getDoc(doc(admin, 'announcements/ann-life'))).data() as Record<string, unknown>;
      await assertSucceeds(
        updateAnnouncementBatch(admin, 'ann-life', unpublished, { status: 'archived' }, 'user-admin', 'audit-archive'),
      );
      await assertFails(getDoc(doc(anon, 'announcements/ann-life')));

      const audits = await getDocs(
        query(collection(admin, 'announcementAudits'), where('announcementId', '==', 'ann-life')),
      );
      expect(audits.docs.map((row) => row.id).sort()).toEqual(
        ['ann-life', 'audit-archive', 'audit-publish', 'audit-unpublish'].sort(),
      );
      expect(
        audits.docs
          .map((row) => row.data().action)
          .sort(),
      ).toEqual(['archive', 'create', 'publish', 'unpublish'].sort());
    });

    it('lets two administrators edit the same version with distinct audit ids', async () => {
      await seedAnnouncementRoles();
      const { admin, admin2 } = contexts();
      await assertSucceeds(createAnnouncementBatch(admin, 'ann-race', announcement(), 'user-admin'));
      const shared = (await getDoc(doc(admin, 'announcements/ann-race'))).data() as Record<string, unknown>;

      await assertSucceeds(
        updateAnnouncementBatch(admin, 'ann-race', shared, { title: 'Admin one edit' }, 'user-admin', 'audit-admin-1'),
      );
      await assertSucceeds(
        updateAnnouncementBatch(
          admin2,
          'ann-race',
          shared,
          { title: 'Admin two edit' },
          'user-admin-2',
          'audit-admin-2',
        ),
      );

      const stored = await getDoc(doc(admin, 'announcements/ann-race'));
      expect(stored.data()?.title).toBe('Admin two edit');
      const privateMeta = await getDoc(doc(admin, 'announcementPrivate/ann-race'));
      expect(privateMeta.data()?.lastAuditId).toBe('audit-admin-2');
      const audits = await getDocs(
        query(collection(admin, 'announcementAudits'), where('announcementId', '==', 'ann-race')),
      );
      expect(audits.docs.map((row) => row.id).sort()).toEqual(
        ['ann-race', 'audit-admin-1', 'audit-admin-2'].sort(),
      );
    });

    it('rejects stale updates that reuse audits or claim an outdated beforeStatus', async () => {
      await seedAnnouncementRoles();
      const { admin } = contexts();
      await assertSucceeds(createAnnouncementBatch(admin, 'ann-stale', announcement(), 'user-admin'));
      const draft = (await getDoc(doc(admin, 'announcements/ann-stale'))).data() as Record<string, unknown>;
      const publish = {
        status: 'published',
        verificationStatus: 'verified',
        verifiedDate: '2027-01-01',
        publishAt: serverTimestamp(),
      };
      await assertSucceeds(updateAnnouncementBatch(admin, 'ann-stale', draft, publish, 'user-admin', 'audit-stale-publish'));

      const published = (await getDoc(doc(admin, 'announcements/ann-stale'))).data() as Record<string, unknown>;
      await assertFails(
        updateAnnouncementBatch(admin, 'ann-stale', published, { title: 'Replay' }, 'user-admin', 'audit-stale-publish'),
      );
      await assertFails(
        updateAnnouncementBatch(
          admin,
          'ann-stale',
          draft,
          { title: 'Stale draft view' },
          'user-admin',
          'audit-stale-before',
          { beforeStatus: 'draft', afterStatus: 'draft' },
        ),
      );
      await assertFails(
        updateAnnouncementBatch(
          admin,
          'ann-stale',
          published,
          { title: 'No timestamp bump' },
          'user-admin',
          'audit-stale-ts',
          { keepUpdatedAt: true },
        ),
      );
    });

    it('rejects audit and private metadata writes without an announcement mutation', async () => {
      await seedAnnouncementRoles();
      const { admin } = contexts();
      await assertSucceeds(createAnnouncementBatch(admin, 'ann-pair', announcement(), 'user-admin'));
      const draft = (await getDoc(doc(admin, 'announcements/ann-pair'))).data() as Record<string, unknown>;

      await assertFails(
        updateAnnouncementBatch(admin, 'ann-pair', draft, { title: 'Ghost' }, 'user-admin', 'audit-no-ann', {
          skipAnnouncement: true,
        }),
      );
      await assertFails(
        setDoc(doc(admin, 'announcementAudits/orphan-update'), {
          announcementId: 'ann-pair',
          action: 'update',
          at: serverTimestamp(),
          byUid: 'user-admin',
          summary: 'Audit without announcement write.',
          beforeStatus: 'draft',
          afterStatus: 'draft',
        }),
      );
      await assertFails(
        updateDoc(doc(admin, 'announcementPrivate/ann-pair'), {
          updatedByUid: 'user-admin',
          lastAuditId: 'ghost-private',
          updatedAt: serverTimestamp(),
        }),
      );
    });

    it('rejects incorrect audit action and before/after status pairs', async () => {
      await seedAnnouncementRoles();
      const { admin } = contexts();
      await assertSucceeds(createAnnouncementBatch(admin, 'ann-audit-bad', announcement(), 'user-admin'));
      const draft = (await getDoc(doc(admin, 'announcements/ann-audit-bad'))).data() as Record<string, unknown>;
      const publish = {
        status: 'published',
        verificationStatus: 'verified',
        verifiedDate: '2027-01-01',
        publishAt: serverTimestamp(),
      };

      await assertFails(
        updateAnnouncementBatch(admin, 'ann-audit-bad', draft, publish, 'user-admin', 'audit-wrong-action', {
          action: 'update',
        }),
      );
      await assertFails(
        updateAnnouncementBatch(admin, 'ann-audit-bad', draft, publish, 'user-admin', 'audit-wrong-after', {
          action: 'publish',
          afterStatus: 'draft',
        }),
      );
      await assertFails(
        updateAnnouncementBatch(admin, 'ann-audit-bad', draft, { title: 'Same status' }, 'user-admin', 'audit-wrong-publish', {
          action: 'publish',
        }),
      );
      await assertFails(
        updateAnnouncementBatch(admin, 'ann-audit-bad', draft, { status: 'archived' }, 'user-admin', 'audit-wrong-unpublish', {
          action: 'unpublish',
        }),
      );
    });

    it('enforces supported lifecycle transitions only', async () => {
      await seedAnnouncementRoles();
      const { admin } = contexts();
      await assertSucceeds(createAnnouncementBatch(admin, 'ann-transitions', announcement(), 'user-admin'));
      let current = (await getDoc(doc(admin, 'announcements/ann-transitions'))).data() as Record<string, unknown>;

      await assertSucceeds(
        updateAnnouncementBatch(
          admin,
          'ann-transitions',
          current,
          { title: 'Content-only save' },
          'user-admin',
          'audit-content',
        ),
      );
      current = (await getDoc(doc(admin, 'announcements/ann-transitions'))).data() as Record<string, unknown>;

      const publish = {
        status: 'published',
        verificationStatus: 'verified',
        verifiedDate: '2027-01-01',
        publishAt: serverTimestamp(),
      };
      await assertSucceeds(
        updateAnnouncementBatch(admin, 'ann-transitions', current, publish, 'user-admin', 'audit-to-published'),
      );
      current = (await getDoc(doc(admin, 'announcements/ann-transitions'))).data() as Record<string, unknown>;

      await assertSucceeds(
        updateAnnouncementBatch(admin, 'ann-transitions', current, { status: 'draft' }, 'user-admin', 'audit-to-draft'),
      );
      current = (await getDoc(doc(admin, 'announcements/ann-transitions'))).data() as Record<string, unknown>;

      await assertSucceeds(
        updateAnnouncementBatch(admin, 'ann-transitions', current, publish, 'user-admin', 'audit-republish'),
      );
      current = (await getDoc(doc(admin, 'announcements/ann-transitions'))).data() as Record<string, unknown>;

      await assertSucceeds(
        updateAnnouncementBatch(
          admin,
          'ann-transitions',
          current,
          { status: 'archived' },
          'user-admin',
          'audit-to-archived',
        ),
      );
      current = (await getDoc(doc(admin, 'announcements/ann-transitions'))).data() as Record<string, unknown>;

      await assertFails(
        updateAnnouncementBatch(
          admin,
          'ann-transitions',
          current,
          { status: 'draft' },
          'user-admin',
          'audit-from-archived',
        ),
      );
      await assertFails(
        updateAnnouncementBatch(
          admin,
          'ann-transitions',
          current,
          { status: 'published', verificationStatus: 'verified', verifiedDate: '2027-01-01' },
          'user-admin',
          'audit-archived-publish',
        ),
      );

      const createArchived = writeBatch(admin);
      createArchived.set(doc(admin, 'announcementAudits/ann-start-archived'), {
        announcementId: 'ann-start-archived',
        action: 'create',
        at: serverTimestamp(),
        byUid: 'user-admin',
        summary: 'Illegal archived create.',
        beforeStatus: null,
        afterStatus: 'archived',
      });
      createArchived.set(doc(admin, 'announcementPrivate/ann-start-archived'), {
        announcementId: 'ann-start-archived',
        createdByUid: 'user-admin',
        updatedByUid: 'user-admin',
        lastAuditId: 'ann-start-archived',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      createArchived.set(doc(admin, 'announcements/ann-start-archived'), announcement({ status: 'archived' }));
      await assertFails(createArchived.commit());
    });

    it('keeps audits append-only and denies deletes', async () => {
      await seedAnnouncementRoles();
      const { admin } = contexts();
      await assertSucceeds(createAnnouncementBatch(admin, 'ann-del', announcement(), 'user-admin'));
      await assertFails(updateDoc(doc(admin, 'announcementAudits/ann-del'), { summary: 'Rewritten.' }));
      await assertFails(deleteDoc(doc(admin, 'announcementAudits/ann-del')));
      await assertFails(deleteDoc(doc(admin, 'announcements/ann-del')));
      await assertFails(deleteDoc(doc(admin, 'announcementPrivate/ann-del')));
    });
  });
});

function announcement(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Kitchen closed Saturday',
    summary: 'The kitchen will be closed Saturday morning for cleaning.',
    body: 'The kitchen reopens at noon.',
    category: 'announcement',
    origin: 'independent',
    status: 'draft',
    pinned: false,
    publishAt: serverTimestamp(),
    expiresAt: Timestamp.fromDate(new Date('2100-01-01T00:00:00.000Z')),
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function volunteerOpportunity(overrides: Record<string, unknown> = {}) {
  const startDate = (overrides.startDate as string) || '2027-03-15';
  const endDate = (overrides.endDate as string | null | undefined) ?? null;
  const timeKnown = (overrides.timeKnown as boolean | undefined) ?? true;
  const endTime = (overrides.endTime as string | null | undefined) ?? (timeKnown ? '18:00' : null);
  const closes =
    overrides.registrationClosesAt ??
    Timestamp.fromDate(
      registrationClosesAtDate({
        startDate,
        endDate,
        timeKnown,
        endTime,
        timezone: VOLUNTEER_TIMEZONE,
      }),
    );
  return {
    title: 'Kitchen setup',
    description: 'Help set tables before dinner service.',
    kind: 'preparation',
    origin: 'independent',
    startDate,
    endDate,
    timeKnown,
    startTime: timeKnown ? ((overrides.startTime as string | null | undefined) ?? '16:00') : null,
    endTime,
    location: 'Social Quarters',
    timezone: VOLUNTEER_TIMEZONE,
    skills: null,
    volunteersRequested: 4,
    confirmedCount: 0,
    status: 'draft',
    cancellationNotice: null,
    contactVisibility: 'none',
    contactLabel: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    relatedCalendarEventId: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
    registrationClosesAt: overrides.registrationClosesAt ?? closes,
    hasRegistrationHistory: overrides.hasRegistrationHistory ?? false,
  };
}

function calendarEvent(overrides: Record<string, unknown> = {}) {
  const now = Timestamp.now();
  return {
    title: 'Membership meeting',
    description: 'Regular general membership meeting.',
    category: 'official',
    origin: 'lodge-official',
    startDate: '2027-01-12',
    endDate: null,
    timeKnown: true,
    startTime: '19:30',
    endTime: null,
    location: 'Lodge hall',
    timezone: 'America/New_York',
    repeats: 'none',
    repeatUntil: null,
    weekday: null,
    ordinalWeek: null,
    exceptionDates: [],
    status: 'draft',
    cancellationNotice: null,
    demonstration: false,
    sourceUrl: 'https://example.com/notice',
    sourceType: 'lodge-notice',
    verificationStatus: 'verified',
    verifiedDate: '2026-12-16',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

