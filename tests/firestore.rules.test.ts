import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, collection, getDocs, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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

  it('allows an administrator to change another user role', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-admin'), profile({
        uid: 'user-admin',
        email: 'admin@example.com',
        displayName: 'Admin',
        role: 'administrator',
      }));
      await setDoc(doc(db, 'users/user-member'), profile());
    });

    const ctx = testEnv.authenticatedContext('user-admin', { email: 'admin@example.com' });
    const db = ctx.firestore();
    await assertSucceeds(
      updateDoc(doc(db, 'users/user-member'), {
        role: 'event-publisher',
        updatedAt: Timestamp.now(),
      }),
    );
    await assertSucceeds(getDocs(collection(db, 'users')));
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

  it('lets publishers create drafts and keeps drafts private from anonymous readers', async () => {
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

    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    await assertSucceeds(setDoc(doc(publisher, 'calendarEvents/evt1'), calendarEvent()));

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'calendarEvents/evt1')));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(getDoc(doc(member, 'calendarEvents/evt1')));
  });

  it('allows anonymous reads of published and cancelled events only', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'calendarEvents/pub1'), calendarEvent({ status: 'published' }));
      await setDoc(
        doc(db, 'calendarEvents/can1'),
        calendarEvent({
          status: 'cancelled',
          cancellationNotice: 'Cancelled for weather.',
          updatedByUid: 'user-publisher',
        }),
      );
      await setDoc(doc(db, 'calendarEvents/arch1'), calendarEvent({ status: 'archived' }));
    });

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anon, 'calendarEvents/pub1')));
    await assertSucceeds(getDoc(doc(anon, 'calendarEvents/can1')));
    await assertFails(getDoc(doc(anon, 'calendarEvents/arch1')));
  });

  it('denies members from writing events and allows append-only audits for publishers', async () => {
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
      await setDoc(doc(db, 'users/user-member'), profile());
    });

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(
      setDoc(doc(member, 'calendarEvents/evt2'), calendarEvent({ createdByUid: 'user-member', updatedByUid: 'user-member' })),
    );

    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    await assertSucceeds(
      setDoc(doc(publisher, 'calendarEventAudits/a1'), {
        eventId: 'evt1',
        action: 'create',
        at: Timestamp.now(),
        byUid: 'user-publisher',
        summary: 'Created draft.',
        beforeStatus: null,
        afterStatus: 'draft',
      }),
    );
    await assertFails(
      updateDoc(doc(publisher, 'calendarEventAudits/a1'), {
        summary: 'tamper',
      }),
    );

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'calendarEventAudits/a1')));
  });
});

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
    createdByUid: 'user-publisher',
    updatedByUid: 'user-publisher',
    ...overrides,
  };
}

