import { expect, test, type Page } from '@playwright/test';
import { initializeApp, getApps, deleteApp, type FirebaseApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  signInWithCredential,
  type Auth,
} from 'firebase/auth';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';

let app: FirebaseApp;
let auth: Auth;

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

async function signInWithRole(page: Page, email: string, displayName: string, role: string) {
  await signInAs(page, email, displayName);
  const cred = await emulatorSignIn(email, displayName);
  await setRoleViaEmulator(cred.user.uid, role);
  await page.evaluate(async () => {
    await window.__1907TestAuth?.refreshAuthProfile();
  });
  await page.waitForFunction((expected) => window.__1907AuthSession?.role === expected, role, {
    timeout: 15_000,
  });
  return cred.user.uid;
}

async function seedUsers(count: number, prefix: string) {
  const [host, port] = FIRESTORE_HOST.split(':');
  for (let index = 0; index < count; index += 1) {
    const id = `${prefix}-${String(index).padStart(3, '0')}`;
    const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${id}`;
    const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
    const response = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: {
          uid: { stringValue: id },
          email: { stringValue: `${id}@example.com` },
          displayName: { stringValue: `Seed User ${String(index).padStart(3, '0')}` },
          photoURL: { nullValue: null },
          role: { stringValue: 'member' },
          createdAt: { timestampValue: stamp },
          updatedAt: { timestampValue: stamp },
        },
      }),
    });
    if (!response.ok) {
      throw new Error(`Seed user failed (${response.status}): ${await response.text()}`);
    }
  }
}

test.describe('website account administration', () => {
  test.beforeAll(async () => {
    requireEmulators();
    if (!getApps().length) {
      app = initializeApp({
        apiKey: 'demo',
        projectId: PROJECT_ID,
        authDomain: `${PROJECT_ID}.firebaseapp.com`,
      });
      auth = getAuth(app);
      connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
    }
  });

  test.afterAll(async () => {
    if (app) await deleteApp(app);
  });

  test.use({ viewport: { width: 390, height: 844 } });

  test('denies anonymous, member, publisher, and organizer access', async ({ page }) => {
    await page.goto('/account/');
    await page.waitForFunction(() => Boolean(window.__1907TestAuth));
    await page.evaluate(async () => {
      await window.__1907TestAuth?.signOutCurrentUser();
    });
    await page.goto('/admin/users/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 15_000 });

    for (const [role, email] of [
      ['member', `member-users-${Date.now()}@example.com`],
      ['event-publisher', `publisher-users-${Date.now()}@example.com`],
      ['volunteer-organizer', `organizer-users-${Date.now()}@example.com`],
    ] as const) {
      await signInWithRole(page, email, `Denied ${role}`, role);
      await page.goto('/admin/users/');
      await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-admin-ready]')).toBeHidden();
      await page.evaluate(async () => {
        await window.__1907TestAuth?.signOutCurrentUser();
      });
    }
  });

  test('administrator assigns roles, blocks self/admin targets, and survives live demotion', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    await page.emulateMedia({ colorScheme: 'dark' });
    const adminUid = await signInWithRole(
      page,
      `admin-users-${stamp}@example.com`,
      'Users Admin',
      'administrator',
    );
    const memberEmail = `member-target-${stamp}@example.com`;
    const memberPage = await browser.newPage();
    const memberUid = await signInWithRole(memberPage, memberEmail, 'Role Target', 'member');

    await page.goto('/admin/users/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });
    await expect(page.locator('html')).toHaveClass(/dark/);

    await page.fill('#users-search', 'Role Target');
    await expect(page.locator(`[data-user-id="${memberUid}"]`)).toBeVisible({ timeout: 15_000 });
    await page.locator(`[data-user-id="${memberUid}"]`).click();
    await expect(page.locator('[data-users-detail]')).toBeVisible();
    await expect(page.locator('#users-detail-email')).toContainText(memberEmail);

    await page.selectOption('#users-next-role', 'event-publisher');
    await page.fill('#users-role-reason', 'Publish calendar notices for the lodge.');
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#users-role-save').click();
    await expect(page.locator('#users-admin-status')).toContainText('Updated website role', { timeout: 15_000 });
    await expect(page.locator('#users-detail-role')).toContainText('event publisher');
    await expect(page.locator('#users-audit-list li')).toHaveCount(1);

    await page.fill('#users-search', '');
    await page.locator(`[data-user-id="${adminUid}"]`).click();
    await expect(page.locator('#users-role-readonly')).toContainText('cannot change your own');
    await expect(page.locator('[data-users-role-panel]')).toBeHidden();

    await memberPage.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 20_000,
    });
    await memberPage.goto('/admin/calendar/');
    await expect(memberPage.locator('[data-admin-ready]')).toBeVisible({ timeout: 15_000 });

    await page.fill('#users-search', 'Role Target');
    await page.locator(`[data-user-id="${memberUid}"]`).click();
    await page.selectOption('#users-next-role', 'member');
    await page.fill('#users-role-reason', 'Return to member after temporary publish access.');
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#users-role-save').click();
    await expect(page.locator('#users-admin-status')).toContainText('Updated website role', { timeout: 15_000 });

    await expect(memberPage.locator('[data-admin-denied]')).toBeVisible({ timeout: 20_000 });
    await expect(memberPage.locator('[data-admin-ready]')).toBeHidden();

    await memberPage.close();
  });

  test('loads more than one page of accounts and keeps search on loaded rows', async ({ page }) => {
    const stamp = Date.now();
    const prefix = `page-${stamp}`;
    await seedUsers(45, prefix);
    await signInWithRole(page, `admin-page-${stamp}@example.com`, 'Paging Admin', 'administrator');
    await page.goto('/admin/users/');
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });
    await expect(page.locator('#users-load-more')).toBeVisible({ timeout: 15_000 });
    const before = await page.locator('#users-list-note').textContent();
    await page.locator('#users-load-more').click();
    await expect(page.locator('#users-list-note')).not.toHaveText(before || '', { timeout: 15_000 });
    await expect(page.locator('#users-list-note')).toContainText('Loaded');
    await page.fill('#users-search', `${prefix}-040`);
    await expect(page.locator('#users-list-note')).toContainText('already loaded');
  });

  test('keeps a successful role change when post-commit refresh fails', async ({ page, browser }) => {
    const stamp = Date.now();
    const memberPage = await browser.newPage();
    const memberUid = await signInWithRole(
      memberPage,
      `refresh-target-${stamp}@example.com`,
      'Refresh Target',
      'member',
    );
    await memberPage.close();

    await signInWithRole(page, `admin-refresh-${stamp}@example.com`, 'Refresh Admin', 'administrator');
    await page.goto('/admin/users/');
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });
    await page.fill('#users-search', 'Refresh Target');
    await page.locator(`[data-user-id="${memberUid}"]`).click();

    await page.evaluate(() => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      api.getManagedUser = async () => {
        throw new Error('forced user refresh failure');
      };
    });

    await page.selectOption('#users-next-role', 'volunteer-organizer');
    await page.fill('#users-role-reason', 'Organize Saturday cleanup.');
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#users-role-save').click();
    await expect(page.locator('#users-admin-status')).toContainText('Updated website role', { timeout: 15_000 });
    await expect(page.locator('#users-admin-status')).toContainText('could not refresh');
    await expect(page.locator('#users-detail-role')).toContainText('Volunteer organizer');
  });
});
