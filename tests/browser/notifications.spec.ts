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
}

async function signInAs(page: Page, email: string, displayName: string) {
  await page.goto('/account/');
  await page.waitForFunction(() => Boolean(window.__1907TestAuth));
  await page.waitForFunction(() => {
    const status = window.__1907AuthSession?.status;
    return status === 'ready' || status === 'error';
  });
  await page.evaluate(
    async ({ email: em, displayName: name }) => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.signInWithEmulatorGoogle(em, name);
    },
    { email, displayName },
  );
  await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();
}

async function signOut(page: Page) {
  await page.goto('/account/');
  await page.waitForFunction(() => Boolean(window.__1907TestAuth));
  await page.evaluate(async () => {
    const api = window.__1907TestAuth;
    if (!api) throw new Error('__1907TestAuth missing');
    await api.signOutCurrentUser();
  });
  await expect(page.locator('#main [data-account-signed-out]')).toBeVisible();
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

test.describe('Notifications center and preferences', () => {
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
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
    db = getFirestore(app);
    connectFirestoreEmulator(db, FIRESTORE_HOST.split(':')[0]!, Number(FIRESTORE_HOST.split(':')[1]));
  });

  test.afterAll(async () => {
    await deleteApp(app);
  });

  test('notification bell and center stay usable on mobile without overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAs(page, 'notify-mobile@example.com', 'Notify Mobile');
    await expect(page.locator('header [data-notification-bell]')).toBeVisible();
    await page.goto('/account/notifications/');
    await expect(page.locator('[data-notification-signed-in]')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(overflow).toBe(true);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveClass(/dark/);
  });

  async function seedInbox(uid: string, id: string, data: Record<string, string | null>) {
    const [host, port] = FIRESTORE_HOST.split(':');
    const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${uid}/notifications/${id}`;
    const fields: Record<string, unknown> = {
      type: { stringValue: data.type },
      category: { stringValue: data.category },
      title: { stringValue: data.title },
      body: { stringValue: data.body },
      href: data.href ? { stringValue: data.href } : { nullValue: null },
      sourceType: data.sourceType ? { stringValue: data.sourceType } : { nullValue: null },
      sourceId: data.sourceId ? { stringValue: data.sourceId } : { nullValue: null },
      occurrenceId: data.occurrenceId ? { stringValue: data.occurrenceId } : { nullValue: null },
      createdAt: { timestampValue: new Date().toISOString() },
      readAt: { nullValue: null },
      dismissedAt: { nullValue: null },
      deliveryKey: { stringValue: data.deliveryKey },
    };
    const response = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields }),
    });
    if (!response.ok) {
      throw new Error(`Inbox seed failed (${response.status}): ${await response.text()}`);
    }
  }

  test('preferences save, reset, and remain private across accounts', async ({ page }) => {
    await signInAs(page, 'notify-a@example.com', 'Notify A');
    await page.goto('/account/notifications/settings/');
    await expect(page.locator('[name="masterEnabled"]')).toBeChecked({ timeout: 15_000 });
    await expect(page.locator('[name="cat-volunteerCommitments-offset-1d"]')).toBeChecked();
    // Wait until the initial load finishes so a late paint cannot restore checkboxes mid-edit.
    await expect(page.locator('[data-notification-prefs-status]')).toHaveText('', { timeout: 15_000 });
    await page.locator('[name="cat-importantAnnouncements-enabled"]').uncheck();
    await expect(page.locator('[name="cat-importantAnnouncements-enabled"]')).not.toBeChecked();
    await page.locator('[data-notification-prefs-form] button[type="submit"]').click();
    await expect(page.locator('[data-notification-prefs-status]')).toContainText(/saved/i, { timeout: 15_000 });
    await expect(page.locator('#app-notifications .app-toast')).toContainText(/saved/i);

    const userA = await emulatorSignIn('notify-a@example.com', 'Notify A');
    const prefsSnap = await getDoc(doc(db, `users/${userA.user.uid}/notificationPreferences/settings`));
    expect(prefsSnap.exists()).toBe(true);
    expect(prefsSnap.data()?.categories?.importantAnnouncements?.enabled).toBe(false);

    await signOut(page);
    await signInAs(page, 'notify-b@example.com', 'Notify B');
    await page.goto('/account/notifications/settings/');
    await expect(page.locator('[name="cat-importantAnnouncements-enabled"]')).toBeChecked({ timeout: 15_000 });

    await emulatorSignIn('notify-b@example.com', 'Notify B');
    let denied = false;
    try {
      await getDoc(doc(db, `users/${userA.user.uid}/notificationPreferences/settings`));
    } catch {
      denied = true;
    }
    expect(denied).toBe(true);
  });

  test('direct account switch clears preference form before loading the next account', async ({ page }) => {
    await signInAs(page, 'notify-prefs-switch-a@example.com', 'Notify Prefs A');
    await page.goto('/account/notifications/settings/');
    await expect(page.locator('[data-notification-prefs-status]')).toHaveText('', { timeout: 15_000 });
    await page.locator('[name="cat-importantAnnouncements-enabled"]').uncheck();
    await page.locator('[data-notification-prefs-form] button[type="submit"]').click();
    await expect(page.locator('[data-notification-prefs-status]')).toContainText(/saved/i, {
      timeout: 15_000,
    });
    await expect(page.locator('[name="cat-importantAnnouncements-enabled"]')).not.toBeChecked();

    await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.signOutCurrentUser();
      await api.signInWithEmulatorGoogle('notify-prefs-switch-b@example.com', 'Notify Prefs B');
    });

    // Defaults are painted immediately; B must never keep A's unchecked announcement switch.
    await expect(page.locator('[name="cat-importantAnnouncements-enabled"]')).toBeChecked({
      timeout: 15_000,
    });
    await expect(page.locator('[data-notification-devices]')).toContainText(/No devices registered|Loading/i, {
      timeout: 15_000,
    });
  });

  test('inbox read and dismiss update only interaction fields', async ({ page }) => {
    await signInAs(page, 'notify-inbox@example.com', 'Notify Inbox');
    const cred = await emulatorSignIn('notify-inbox@example.com', 'Notify Inbox');
    await seedInbox(cred.user.uid, 'demo1', {
      type: 'important_announcement',
      category: 'importantAnnouncements',
      title: 'Kitchen update',
      body: 'Floor work tonight.',
      href: '/updates/',
      sourceType: 'announcement',
      sourceId: 'ann1',
      occurrenceId: null,
      deliveryKey: 'demo1',
    });

    await page.goto('/account/notifications/');
    await expect(page.locator('[data-notification-list] li')).toContainText('Kitchen update', {
      timeout: 15_000,
    });
    await page.getByRole('button', { name: 'Mark read' }).click();
    await expect(page.getByRole('button', { name: 'Mark read' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.locator('[data-notification-empty]')).toBeVisible();
  });

  test('header bell reflects unread badge after inbox load', async ({ page }) => {
    await signInAs(page, 'notify-badge@example.com', 'Notify Badge');
    const cred = await emulatorSignIn('notify-badge@example.com', 'Notify Badge');
    await seedInbox(cred.user.uid, 'badge1', {
      type: 'event_reminder',
      category: 'savedCalendarEvents',
      title: 'Saved event soon',
      body: 'Starts in one hour.',
      href: '/calendar/',
      sourceType: 'calendar',
      sourceId: 'evt1',
      occurrenceId: '2026-12-20',
      deliveryKey: 'badge1',
    });
    await page.goto('/account/notifications/');
    await expect(page.locator('[data-notification-list] li')).toContainText('Saved event soon');
    await page.goto('/account/');
    await expect(page.locator('header [data-notification-badge]')).not.toHaveClass(/hidden/, {
      timeout: 15_000,
    });
  });

  test('direct account switch clears previous inbox UI immediately', async ({ page }) => {
    await signInAs(page, 'notify-switch-a@example.com', 'Notify Switch A');
    const credA = await emulatorSignIn('notify-switch-a@example.com', 'Notify Switch A');
    await seedInbox(credA.user.uid, 'switch-a1', {
      type: 'important_announcement',
      category: 'importantAnnouncements',
      title: 'Account A only notice',
      body: 'Should disappear on switch.',
      href: '/updates/',
      sourceType: 'announcement',
      sourceId: 'ann-a',
      occurrenceId: null,
      deliveryKey: 'switch-a1',
    });
    await page.goto('/account/notifications/');
    await expect(page.locator('[data-notification-list] li')).toContainText('Account A only notice', {
      timeout: 15_000,
    });

    await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.signOutCurrentUser();
      await api.signInWithEmulatorGoogle('notify-switch-b@example.com', 'Notify Switch B');
    });

    await expect(page.locator('[data-notification-list] li')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('[data-notification-empty]')).toBeVisible();
    await expect(page.locator('#main')).not.toContainText('Account A only notice');
  });

  test('offline logout completes without waiting for push cleanup network', async ({ page, context }) => {
    await signInAs(page, 'notify-offline@example.com', 'Notify Offline');
    await page.goto('/account/');
    await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();

    await context.setOffline(true);
    const started = Date.now();
    await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.signOutCurrentUser();
    });
    const elapsed = Date.now() - started;
    await expect(page.locator('#main [data-account-signed-out]')).toBeVisible({ timeout: 10_000 });
    // Offline logout must not hang on Firestore/FCM cleanup.
    expect(elapsed).toBeLessThan(5_000);
    await context.setOffline(false);
  });

  test('delayed mark-read after account switch does not paint previous account state', async ({ page }) => {
    await signInAs(page, 'notify-delay-a@example.com', 'Notify Delay A');
    const credA = await emulatorSignIn('notify-delay-a@example.com', 'Notify Delay A');
    await seedInbox(credA.user.uid, 'delay-a1', {
      type: 'important_announcement',
      category: 'importantAnnouncements',
      title: 'Delayed mutation item',
      body: 'Should not reappear for B.',
      href: '/updates/',
      sourceType: 'announcement',
      sourceId: 'ann-delay',
      occurrenceId: null,
      deliveryKey: 'delay-a1',
    });
    await page.goto('/account/notifications/');
    await expect(page.locator('[data-notification-list] li')).toContainText('Delayed mutation item', {
      timeout: 15_000,
    });

    await page.route('**/users/*/notifications/**', async (route) => {
      if (route.request().method() === 'PATCH') {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      await route.continue();
    });

    const markRead = page.getByRole('button', { name: 'Mark read' });
    await markRead.click();
    await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.signOutCurrentUser();
      await api.signInWithEmulatorGoogle('notify-delay-b@example.com', 'Notify Delay B');
    });

    await expect(page.locator('#main')).not.toContainText('Delayed mutation item', { timeout: 15_000 });
    await expect(page.locator('[data-notification-list] li')).toHaveCount(0);
  });
});

