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
  collection,
  connectFirestoreEmulator,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  type Firestore,
} from 'firebase/firestore';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';

let app: FirebaseApp;
let auth: Auth;
let db: Firestore;

function requireEmulators() {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('Browser tests require Auth and Firestore emulator hosts.');
  }
  expect(process.env.PUBLIC_FIREBASE_PROJECT_ID).toBe(BROWSER_EMULATOR_PROJECT_ID);
  expect(process.env.PUBLIC_FIREBASE_USE_EMULATORS).toBe('true');
  expect(process.env.PUBLIC_FIREBASE_PROJECT_ID).not.toBe('fyi-7fa4a');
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

async function waitForRole(page: Page, role: string | null) {
  await page.waitForFunction((expected) => window.__1907AuthSession?.role === expected, role, {
    timeout: 15_000,
  });
}

async function refreshProfile(page: Page) {
  await page.evaluate(async () => {
    const api = window.__1907TestAuth;
    if (!api) throw new Error('__1907TestAuth missing');
    await api.refreshAuthProfile();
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

/**
 * Firestore emulator accepts Authorization: Bearer owner to bypass security rules.
 */
async function setRoleViaEmulator(uid: string, role: string) {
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
    throw new Error(`Emulator role update failed (${response.status}): ${text}`);
  }
}

test.describe('auth, profiles, and admin gates', () => {
  test.beforeAll(() => {
    requireEmulators();
    for (const existing of getApps()) {
      void deleteApp(existing);
    }
    app = initializeApp({
      apiKey: 'demo-browser-test-api-key',
      projectId: PROJECT_ID,
      appId: '1:1234567890:web:browser-emulator',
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

  test('organizer access matches navigation visibility', async ({ page }) => {
    const email = `organizer-${Date.now()}@example.com`;
    await signInAs(page, email, 'Organizer Example');
    await waitForRole(page, 'member');

    const userCred = await emulatorSignIn(email, 'Organizer Example');
    await setRoleViaEmulator(userCred.user.uid, 'volunteer-organizer');
    await refreshProfile(page);
    await waitForRole(page, 'volunteer-organizer');

    await page.goto('/admin/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();

    await page.goto('/admin/volunteers/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();

    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();

    await page.goto('/admin/users/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();
  });

  test('role promotion, demotion, and live profile updates', async ({ page }) => {
    const email = `publisher-${Date.now()}@example.com`;
    await signInAs(page, email, 'Publisher Example');
    await waitForRole(page, 'member');

    const userCred = await emulatorSignIn(email, 'Publisher Example');
    const uid = userCred.user.uid;

    await setRoleViaEmulator(uid, 'event-publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });

    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();
    await page.goto('/admin/users/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();

    await setRoleViaEmulator(uid, 'administrator');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'administrator', null, {
      timeout: 15_000,
    });
    await page.goto('/admin/users/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();

    await setRoleViaEmulator(uid, 'member');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'member', null, {
      timeout: 15_000,
    });
    await page.goto('/admin/users/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();
    await page.goto('/admin/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();
  });

  test('publisher can save a draft calendar event that stays private from anonymous visitors', async ({ page }) => {
    const email = `cal-publisher-${Date.now()}@example.com`;
    await signInAs(page, email, 'Calendar Publisher');
    await waitForRole(page, 'member');
    const userCred = await emulatorSignIn(email, 'Calendar Publisher');
    await setRoleViaEmulator(userCred.user.uid, 'event-publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });

    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();
    await expect(page.locator('[data-admin-calendar]')).toBeVisible();
    await page.locator('#ev-new').click();
    await page.locator('#ev-title').fill('Emulator board meeting');
    await page.locator('#ev-description').fill('Draft board meeting created in browser tests.');
    await page.locator('#ev-startDate').fill('2027-02-02');
    await page.locator('#ev-status').selectOption('draft');
    await page.locator('#ev-save').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Saved', { timeout: 15_000 });

    const events = await getDocs(collection(db, 'calendarEvents'));
    const draft = events.docs.find((row) => row.data().title === 'Emulator board meeting');
    expect(draft).toBeTruthy();
    expect(draft?.data().status).toBe('draft');
    const draftId = draft!.id;

    await page.goto('/account/');
    await page.waitForFunction(() => Boolean(window.__1907TestAuth));
    await signOut(page);

    await page.goto(`/calendar/event/?id=${draftId}`);
    await expect(page.locator('[data-live-event-missing]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-live-event-ready]')).toBeHidden();

    await page.goto('/calendar/');
    await expect(page.locator('[data-live-status]')).toBeVisible();
  });

  test('authentication recovery after persistence failure', async ({ page }) => {
    await page.goto('/account/');
    await page.waitForFunction(() => Boolean(window.__1907TestAuth));

    await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      api.armAuthPersistenceFailureForTests();
      try {
        await api.retryAuthInitialization();
      } catch {
        // Expected: first recovery attempt hits the armed persistence failure.
      }
    });

    await page.waitForFunction(() => window.__1907AuthSession?.status === 'error', null, {
      timeout: 15_000,
    });

    await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.retryAuthInitialization();
    });

    await page.waitForFunction(() => window.__1907AuthSession?.status === 'ready', null, {
      timeout: 15_000,
    });

    const email = `recover-${Date.now()}@example.com`;
    await signInAs(page, email, 'Recovered Member');
    await waitForRole(page, 'member');
  });

  test('install banner dismiss and appinstalled lifecycle', async ({ page }) => {
    await page.addInitScript(() => {
      try {
        localStorage.removeItem('1907-install-banner-dismissed');
      } catch {
        // ignore
      }
    });

    await page.goto('/');
    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
      };
      event.prompt = async () => undefined;
      event.userChoice = Promise.resolve({ outcome: 'dismissed' });
      window.dispatchEvent(event);
    });

    const banner = page.locator('#install-banner');
    await expect(banner).toBeVisible();
    await expect(page.locator('[data-install-android]')).toBeVisible();

    await page.locator('[data-install-dismiss]').click();
    await expect(banner).toBeHidden();
    const dismissed = await page.evaluate(() => localStorage.getItem('1907-install-banner-dismissed'));
    expect(dismissed).toBeTruthy();

    await page.reload();
    await expect(page.locator('#install-banner')).toBeHidden();

    await page.evaluate(() => {
      localStorage.removeItem('1907-install-banner-dismissed');
    });
    await page.reload();
    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
      };
      event.prompt = async () => undefined;
      event.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(event);
    });
    await expect(banner).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
    await expect(banner).toBeHidden();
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
