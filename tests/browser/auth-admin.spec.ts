import { expect, test, type Page } from '@playwright/test';
import { initializeApp, getApps, deleteApp, type FirebaseApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  signInWithCredential,
  type Auth,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  doc,
  getDoc,
  getFirestore,
  type Firestore,
} from 'firebase/firestore';

const PROJECT_ID = process.env.PUBLIC_FIREBASE_PROJECT_ID || 'demo-1907-fyi';
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';

let app: FirebaseApp;
let auth: Auth;
let db: Firestore;

function requireEmulators() {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('Browser tests require Auth and Firestore emulator hosts.');
  }
}

async function signInAs(page: Page, email: string, displayName: string) {
  await page.goto('/account/');
  await page.waitForFunction(() => Boolean(window.__1907TestAuth));
  await page.evaluate(
    async ({ email: em, displayName: name }) => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.signInWithEmulatorGoogle(em, name);
    },
    { email, displayName },
  );
  await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();
  await expect(page.locator('#main [data-account-name]')).not.toHaveText('');
}

async function signOut(page: Page) {
  await page.evaluate(async () => {
    const api = window.__1907TestAuth;
    if (!api) throw new Error('__1907TestAuth missing');
    await api.signOutCurrentUser();
  });
  await expect(page.locator('#main [data-account-signed-out]')).toBeVisible();
}

async function waitForRole(page: Page, role: string) {
  await page.waitForFunction((expected) => window.__1907AuthSession?.role === expected, role, {
    timeout: 15_000,
  });
}

async function emulatorSignIn(email: string, displayName: string) {
  const sub = email.replace(/[^a-zA-Z0-9]/g, '_');
  const credential = GoogleAuthProvider.credential(
    JSON.stringify({
      sub,
      email,
      email_verified: true,
      name: displayName,
    }),
  );
  return signInWithCredential(auth, credential);
}

test.describe('auth, profiles, and admin gates', () => {
  test.beforeAll(() => {
    requireEmulators();
    for (const existing of getApps()) {
      void deleteApp(existing);
    }
    app = initializeApp({
      apiKey: 'demo-api-key',
      projectId: PROJECT_ID,
      appId: '1:1234567890:web:demo',
    });
    auth = getAuth(app);
    db = getFirestore(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
    const [host, port] = FIRESTORE_HOST.split(':');
    connectFirestoreEmulator(db, host, Number(port));
  });

  test.afterAll(async () => {
    if (app) await deleteApp(app);
  });

  test('sign-in creates a member profile; sign-out clears the session', async ({ page }) => {
    const email = `member-${Date.now()}@example.com`;
    await signInAs(page, email, 'Member Example');
    await waitForRole(page, 'member');

    const userCred = await emulatorSignIn(email, 'Member Example');
    const snap = await getDoc(doc(db, 'users', userCred.user.uid));
    expect(snap.exists()).toBe(true);
    expect(snap.data()?.role).toBe('member');
    expect(snap.data()?.email).toBe(email);

    await signOut(page);
    await page.waitForFunction(() => window.__1907AuthSession?.signedIn === false);
  });

  test('direct navigation to admin routes enforces the same permissions as nav', async ({ page }) => {
    const email = `member-admin-${Date.now()}@example.com`;
    await signInAs(page, email, 'Member Gate');
    await waitForRole(page, 'member');

    await page.goto('/admin/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();
    await expect(page.locator('[data-admin-ready]')).toBeHidden();

    await page.goto('/admin/users/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();

    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();
  });

  test('role change is honored after profile refresh', async ({ page }) => {
    const email = `publisher-${Date.now()}@example.com`;
    await signInAs(page, email, 'Publisher Example');
    await waitForRole(page, 'member');

    const userCred = await emulatorSignIn(email, 'Publisher Example');
    const uid = userCred.user.uid;

    // Emulator client cannot self-elevate; use a rules-disabled style update via the
    // signed-in user only after we temporarily write through the same uid with Admin-less
    // workaround: Auth emulator users can update their own display fields, but not role.
    // Promote by signing in as the user is insufficient. Use Firestore REST with emulator
    // open rules bypass is not available. Instead update via a second app with
    // experimental force - we use the Auth emulator JWT against a privileged path.
    // Practical approach: use fetch to Firestore emulator with auth override header.
    await promoteRoleViaEmulator(uid, 'event-publisher');

    await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.refreshAuthProfile();
    });
    await waitForRole(page, 'event-publisher');

    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();

    await page.goto('/admin/users/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();

    await promoteRoleViaEmulator(uid, 'administrator');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await waitForRole(page, 'administrator');
    await page.goto('/admin/users/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();
  });

  test('service worker does not cache private account/admin pages', async ({ page, context }) => {
    await page.goto('/');
    await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) throw new Error('serviceWorker unavailable');
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });

    await page.goto('/account/');
    await page.goto('/admin/');
    await page.goto('/');

    const cachedPrivate = await page.evaluate(async () => {
      const keys = await caches.keys();
      const hits: string[] = [];
      for (const key of keys) {
        const cache = await caches.open(key);
        for (const path of ['/account/', '/admin/', '/admin/users/']) {
          const match = await cache.match(new URL(path, location.origin).href);
          if (match) hits.push(`${key}:${path}`);
        }
      }
      return hits;
    });

    expect(cachedPrivate).toEqual([]);
    await context.clearCookies();
  });
});

/**
 * Firestore emulator accepts Authorization: Bearer owner to bypass security rules.
 * Used only in local/CI emulator browser tests to simulate out-of-band role changes.
 */
async function promoteRoleViaEmulator(uid: string, role: string) {
  const [host, port] = FIRESTORE_HOST.split(':');
  const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${uid}?updateMask.fieldPaths=role&updateMask.fieldPaths=updatedAt`;
  const response = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: 'Bearer owner',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: {
        role: { stringValue: role },
        updatedAt: { timestampValue: new Date().toISOString() },
      },
    }),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Emulator role promote failed (${response.status}): ${text}`);
  }
}
