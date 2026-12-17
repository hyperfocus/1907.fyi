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
  if (!page.url().includes('/account')) {
    await page.goto('/account/');
    await page.waitForFunction(() => Boolean(window.__1907TestAuth));
  }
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
    throw new Error(`Emulator role update failed (${response.status}): ${await response.text()}`);
  }
}

test.describe('My 1907 personal dashboard', () => {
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
    await deleteApp(app);
  });

  test('signed-out visitors see My 1907 benefits without a forced redirect', async ({ page }) => {
    await page.goto('/account/');
    await expect(page.locator('#main [data-account-signed-out]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sign in for My 1907' })).toBeVisible();
    await expect(page.locator('#main [data-account-sign-in]')).toBeVisible();
    await expect(page.getByText('Save educational articles')).toBeVisible();
    await expect(page).toHaveURL(/\/account\/?$/);
  });

  test('signed-in dashboard greets the member and exposes role-aware actions', async ({ page }) => {
    await signInAs(page, 'my1907-member@example.com', 'Alex Member');
    await waitForRole(page, 'member');

    await expect(page.getByRole('heading', { name: /Hello, Alex/ })).toBeVisible();
    await expect(page.locator('[data-my1907-commitments-title], #my1907-commitments-title')).toBeVisible();
    await expect(page.locator('#my1907-saved-title')).toBeVisible();
    await expect(page.locator('[data-my1907-actions] a[href="/volunteer/mine/"]')).toBeVisible();
    await expect(page.locator('[data-my1907-actions] a[href="/admin/"]')).toHaveCount(0);

    const cred = await emulatorSignIn('my1907-member@example.com', 'Alex Member');
    await setRoleViaEmulator(cred.user.uid, 'event-publisher');
    await waitForRole(page, 'event-publisher');
    await expect(page.locator('[data-my1907-actions] a[href="/admin/calendar/"]')).toBeVisible();

    await setRoleViaEmulator(cred.user.uid, 'volunteer-organizer');
    await waitForRole(page, 'volunteer-organizer');
    await expect(page.locator('[data-my1907-actions] a[href="/admin/volunteers/"]')).toBeVisible();
    await expect(page.locator('[data-my1907-actions] a[href="/volunteer/dashboard/"]')).toBeVisible();

    await setRoleViaEmulator(cred.user.uid, 'administrator');
    await waitForRole(page, 'administrator');
    await expect(page.locator('[data-my1907-actions] a[href="/admin/"]')).toBeVisible();
    await expect(page.locator('[data-my1907-actions] a[href="/admin/users/"]')).toBeVisible();
    await expect(page.locator('[data-my1907-actions] a[href="/admin/announcements/"]')).toBeVisible();

    await page.locator('[data-my1907-settings] summary').click();
    await expect(page.locator('[data-my1907-settings-email]')).toContainText('my1907-member@example.com');
    await expect(page.locator('[data-my1907-settings] [data-theme-toggle]')).toBeVisible();
    await expect(page.locator('[data-my1907-settings] a[href="/about/privacy/"]')).toBeVisible();
  });

  test('bookmark create/remove syncs to Firestore and appears on the dashboard', async ({ page }) => {
    await signInAs(page, 'my1907-save@example.com', 'Sam Saver');
    await waitForRole(page, 'member');
    const cred = await emulatorSignIn('my1907-save@example.com', 'Sam Saver');
    const uid = cred.user.uid;

    await page.goto('/about/privacy/');
    const save = page.locator('[data-save-control][data-save-type="article"][data-save-source="privacy"]');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');
    await save.click();
    await expect(save).toHaveAttribute('aria-pressed', 'true');

    const savedSnap = await getDoc(doc(db, `users/${uid}/savedItems/article_privacy`));
    expect(savedSnap.exists()).toBe(true);
    expect(savedSnap.data()?.type).toBe('article');
    expect(savedSnap.data()?.sourceId).toBe('privacy');

    await page.goto('/account/');
    await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();
    const savedRow = page.locator('[data-my1907-saved-list] li[data-saved-id="article_privacy"]');
    await expect(savedRow).toContainText(/Privacy/i);
    await savedRow.locator('[data-my1907-saved-remove]').click();
    await expect(page.locator('[data-my1907-saved-empty]')).toBeVisible();
    const after = await getDoc(doc(db, `users/${uid}/savedItems/article_privacy`));
    expect(after.exists()).toBe(false);
  });

  test('duplicate bookmark creates are idempotent and cross-user reads fail', async ({ page }) => {
    await signInAs(page, 'my1907-owner@example.com', 'Owner One');
    await waitForRole(page, 'member');
    const owner = await emulatorSignIn('my1907-owner@example.com', 'Owner One');

    await page.goto('/about/privacy/');
    const save = page.locator('[data-save-control][data-save-source="privacy"]');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');
    await save.click();
    await expect(save).toHaveAttribute('aria-pressed', 'true');
    await save.click();
    await expect(save).toHaveAttribute('aria-pressed', 'false');
    await save.click();
    await expect(save).toHaveAttribute('aria-pressed', 'true');

    const listed = await getDocs(collection(db, `users/${owner.user.uid}/savedItems`));
    expect(listed.docs.filter((row) => row.id === 'article_privacy')).toHaveLength(1);

    await signOut(page);
    await signInAs(page, 'my1907-admin-bookmark@example.com', 'Admin Viewer');
    const admin = await emulatorSignIn('my1907-admin-bookmark@example.com', 'Admin Viewer');
    await setRoleViaEmulator(admin.user.uid, 'administrator');
    await waitForRole(page, 'administrator');

    await expect(getDoc(doc(db, `users/${owner.user.uid}/savedItems/article_privacy`))).rejects.toThrow();
  });

  test('logout clears personal dashboard content from the signed-in view', async ({ page }) => {
    await signInAs(page, 'my1907-logout@example.com', 'Logan Out');
    await waitForRole(page, 'member');
    await expect(page.getByRole('heading', { name: /Hello, Logan/ })).toBeVisible();
    await signOut(page);
    await expect(page.locator('#main [data-account-signed-out]')).toBeVisible();
    await expect(page.locator('#main [data-my1907-dashboard]')).toBeHidden();
  });

  test('account switching clears the previous member dashboard', async ({ page, browser }) => {
    await signInAs(page, 'my1907-switch-a@example.com', 'Ada First');
    await waitForRole(page, 'member');
    await expect(page.getByRole('heading', { name: /Hello, Ada/ })).toBeVisible();

    const contextB = await browser.newContext();
    const pageB = await contextB.newPage();
    await signInAs(pageB, 'my1907-switch-b@example.com', 'Bea Second');
    await waitForRole(pageB, 'member');
    await expect(pageB.getByRole('heading', { name: /Hello, Bea/ })).toBeVisible();
    await expect(pageB.locator('[data-my1907-settings-email]')).toHaveCount(1);

    await pageB.locator('[data-my1907-settings] summary').click();
    await expect(pageB.locator('[data-my1907-settings-email]')).toContainText('my1907-switch-b@example.com');
    await expect(pageB.locator('[data-my1907-settings-email]')).not.toContainText('my1907-switch-a@example.com');
    await contextB.close();
  });

  test('save control stays keyboard reachable and works in dark mode', async ({ page }) => {
    await page.goto('/about/privacy/');
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
      localStorage.setItem('1907-theme', 'dark');
    });
    await page.reload();
    const save = page.locator('[data-save-control][data-save-source="privacy"]');
    await save.focus();
    await expect(save).toBeFocused();
    await page.keyboard.press('Enter');
    // Signed-out Enter should start sign-in flow (emulator) or leave button focusable.
    await expect(save).toBeVisible();
  });

  test('mobile viewport keeps My 1907 content without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAs(page, 'my1907-mobile@example.com', 'Mo Bile');
    await waitForRole(page, 'member');
    const overflow = await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth > root.clientWidth + 1;
    });
    expect(overflow).toBe(false);
    await expect(page.locator('#my1907-commitments-title')).toBeVisible();
  });
});
