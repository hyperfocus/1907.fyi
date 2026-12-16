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
});
