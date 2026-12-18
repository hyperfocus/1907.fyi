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
  const writeOne = async (index: number) => {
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
  };

  const batchSize = 25;
  for (let start = 0; start < count; start += batchSize) {
    const slice = Array.from(
      { length: Math.min(batchSize, count - start) },
      (_, offset) => writeOne(start + offset),
    );
    await Promise.all(slice);
  }
}

/**
 * Click "Load more" and wait until that page has rendered. The list note already reads
 * "Loaded …" before the click, so waiting on its text alone does not prove the page landed.
 */
async function loadNextUsersPage(page: Page, timeout: number) {
  const more = page.locator('#users-load-more');
  const note = page.locator('#users-list-note');
  const noteBefore = (await note.textContent()) ?? '';
  await more.click();
  await expect(more).toHaveAttribute('aria-busy', 'false', { timeout });
  await expect(note).not.toHaveText(noteBefore, { timeout });
}

/**
 * Search applies only to loaded rows — page until the target card is present. The emulator
 * keeps accounts from earlier tests, so the target may be many pages in.
 */
async function revealAndClickUser(page: Page, uid: string, search: string) {
  const card = page.locator(`[data-user-id="${uid}"]`);
  for (;;) {
    await page.fill('#users-search', search);
    if ((await card.count()) > 0) {
      await card.click();
      return;
    }
    await page.fill('#users-search', '');
    if (!(await page.locator('#users-load-more').isVisible())) break;
    await loadNextUsersPage(page, 15_000);
  }
  await page.fill('#users-search', search);
  await page.locator(`[data-user-id="${uid}"]`).click();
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
    // Auto-accept confirm dialogs for role saves and sort/refresh discard prompts.
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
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

    // Newest-first keeps these just-created accounts inside the first loaded page.
    await page.selectOption('#users-sort', 'createdAt-desc');
    await expect(page.locator('#users-admin-status')).toContainText(/refreshed|Ready/i, { timeout: 15_000 });

    await page.fill('#users-search', 'Role Target');
    await expect(page.locator(`[data-user-id="${memberUid}"]`)).toBeVisible({ timeout: 15_000 });
    await page.locator(`[data-user-id="${memberUid}"]`).click();
    await expect(page.locator('[data-users-detail]')).toBeVisible();
    await expect(page.locator('#users-detail-email')).toContainText(memberEmail);

    await page.selectOption('#users-next-role', 'event-publisher');
    await page.fill('#users-role-reason', 'Publish calendar notices for the lodge.');
    await page.locator('#users-role-save').click();
    await expect(page.locator('#users-admin-status')).toContainText('Updated website role', { timeout: 15_000 });
    await expect(page.locator('#users-detail-role')).toContainText('event publisher');
    await expect(page.locator('#users-audit-list li')).toHaveCount(1);

    await page.fill('#users-search', `admin-users-${stamp}@`);
    await expect(page.locator(`[data-user-id="${adminUid}"]`)).toBeVisible({ timeout: 15_000 });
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
    await page.locator('#users-role-save').click();
    await expect(page.locator('#users-admin-status')).toContainText('Updated website role', { timeout: 15_000 });

    await expect(memberPage.locator('[data-admin-denied]')).toBeVisible({ timeout: 20_000 });
    await expect(memberPage.locator('[data-admin-ready]')).toBeHidden();

    await memberPage.close();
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
    await revealAndClickUser(page, memberUid, 'Refresh Target');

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

  test('ignores delayed audit responses after rapid account switching', async ({ page, browser }) => {
    const stamp = Date.now();
    const firstPage = await browser.newPage();
    const firstUid = await signInWithRole(
      firstPage,
      `switch-a-${stamp}@example.com`,
      'Switch Alpha',
      'member',
    );
    await firstPage.close();
    const secondPage = await browser.newPage();
    const secondUid = await signInWithRole(
      secondPage,
      `switch-b-${stamp}@example.com`,
      'Switch Beta',
      'member',
    );
    await secondPage.close();

    await signInWithRole(page, `admin-switch-${stamp}@example.com`, 'Switch Admin', 'administrator');
    await page.goto('/admin/users/');
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });

    await page.evaluate(({ slowUid }) => {
      const api = window.__1907TestAuth;
      if (!api?.listUserRoleAuditsPage) throw new Error('listUserRoleAuditsPage hook missing');
      const original = api.listUserRoleAuditsPage;
      api.listUserRoleAuditsPage = async (targetUid, pageSize, cursor) => {
        if (targetUid === slowUid) {
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
        return original(targetUid, pageSize, cursor);
      };
    }, { slowUid: firstUid });

    await revealAndClickUser(page, firstUid, 'Switch Alpha');
    await expect(page.locator('#users-detail-uid')).toHaveText(firstUid);
    await expect(page.locator('#users-audit-list li')).toHaveCount(0);

    await revealAndClickUser(page, secondUid, 'Switch Beta');
    await expect(page.locator('#users-detail-uid')).toHaveText(secondUid);
    await expect(page.locator('#users-detail-name')).toContainText('Switch Beta');
    await page.waitForTimeout(1500);
    await expect(page.locator('#users-detail-uid')).toHaveText(secondUid);
    await expect(page.locator('#users-detail-name')).toContainText('Switch Beta');
  });

  test('protects unsaved role edits across account switches and refresh', async ({ page, browser }) => {
    const stamp = Date.now();
    const firstPage = await browser.newPage();
    const firstUid = await signInWithRole(
      firstPage,
      `dirty-a-${stamp}@example.com`,
      'Dirty Alpha',
      'member',
    );
    await firstPage.close();
    const secondPage = await browser.newPage();
    const secondUid = await signInWithRole(
      secondPage,
      `dirty-b-${stamp}@example.com`,
      'Dirty Beta',
      'member',
    );
    await secondPage.close();

    await signInWithRole(page, `admin-dirty-${stamp}@example.com`, 'Dirty Admin', 'administrator');
    await page.goto('/admin/users/');
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });

    await revealAndClickUser(page, firstUid, 'Dirty Alpha');
    await page.selectOption('#users-next-role', 'event-publisher');
    await page.fill('#users-role-reason', 'Draft reason that must survive dismiss.');

    page.once('dialog', (dialog) => dialog.dismiss());
    await revealAndClickUser(page, secondUid, 'Dirty Beta');
    await expect(page.locator('#users-detail-uid')).toHaveText(firstUid);
    await expect(page.locator('#users-next-role')).toHaveValue('event-publisher');
    await expect(page.locator('#users-role-reason')).toHaveValue('Draft reason that must survive dismiss.');

    page.once('dialog', (dialog) => dialog.accept());
    await revealAndClickUser(page, secondUid, 'Dirty Beta');
    await expect(page.locator('#users-detail-uid')).toHaveText(secondUid);
    await expect(page.locator('#users-role-reason')).toHaveValue('');
  });

  test('removes the account from an active role filter after a successful change', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const memberPage = await browser.newPage();
    const memberUid = await signInWithRole(
      memberPage,
      `filter-target-${stamp}@example.com`,
      'Filter Target',
      'member',
    );
    await memberPage.close();

    await signInWithRole(page, `admin-filter-${stamp}@example.com`, 'Filter Admin', 'administrator');
    await page.goto('/admin/users/');
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });
    await page.selectOption('#users-filter-role', 'member');
    await expect(page.locator('#users-admin-status')).toContainText('refreshed', { timeout: 15_000 });

    await revealAndClickUser(page, memberUid, 'Filter Target');
    await page.selectOption('#users-next-role', 'event-publisher');
    await page.fill('#users-role-reason', 'Move out of the member filter.');
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#users-role-save').click();
    await expect(page.locator('#users-admin-status')).toContainText('Updated website role', { timeout: 15_000 });
    await expect(page.locator('#users-detail-role')).toContainText('event publisher');
    await expect(page.locator(`[data-user-id="${memberUid}"]`)).toHaveCount(0);
    const listedIds = await page.locator('#users-list [data-user-id]').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-user-id')),
    );
    expect(listedIds.length).toBe(new Set(listedIds).size);
  });

  test('concurrent administrators produce distinct audits and reject the stale write', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const memberPage = await browser.newPage();
    const memberUid = await signInWithRole(
      memberPage,
      `race-target-${stamp}@example.com`,
      'Race Target',
      'member',
    );
    await memberPage.close();

    const adminAUid = await signInWithRole(
      page,
      `admin-race-a-${stamp}@example.com`,
      'Race Admin A',
      'administrator',
    );
    await page.goto('/admin/users/');
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });

    const adminB = await browser.newPage();
    const adminBUid = await signInWithRole(
      adminB,
      `admin-race-b-${stamp}@example.com`,
      'Race Admin B',
      'administrator',
    );
    await adminB.goto('/admin/users/');
    await expect(adminB.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });

    const expectedUpdatedAtMs = await page.evaluate(async (targetUid) => {
      const profile = await window.__1907TestAuth?.getManagedUser?.(targetUid);
      if (!profile) throw new Error('missing target profile');
      const updatedAt = profile.updatedAt as { toMillis?: () => number } | number | null;
      if (updatedAt && typeof updatedAt === 'object' && typeof updatedAt.toMillis === 'function') {
        return updatedAt.toMillis();
      }
      return Number(updatedAt);
    }, memberUid);

    const [resultA, resultB] = await Promise.all([
      page.evaluate(
        async ({ targetUid, actorUid, expectedUpdatedAtMs: expected }) => {
          try {
            const result = await window.__1907TestAuth!.changeUserWebsiteRole!({
              targetUid,
              actorUid,
              nextRole: 'event-publisher',
              reason: 'Admin A concurrent assignment.',
              expectedUpdatedAtMs: expected,
              expectedRole: 'member',
            });
            return { ok: true as const, auditId: result.value.lastRoleAuditId ?? null };
          } catch (error) {
            return {
              ok: false as const,
              code: error && typeof error === 'object' ? (error as { code?: string }).code ?? null : null,
            };
          }
        },
        { targetUid: memberUid, actorUid: adminAUid, expectedUpdatedAtMs },
      ),
      adminB.evaluate(
        async ({ targetUid, actorUid, expectedUpdatedAtMs: expected }) => {
          try {
            const result = await window.__1907TestAuth!.changeUserWebsiteRole!({
              targetUid,
              actorUid,
              nextRole: 'volunteer-organizer',
              reason: 'Admin B concurrent assignment.',
              expectedUpdatedAtMs: expected,
              expectedRole: 'member',
            });
            return { ok: true as const, auditId: result.value.lastRoleAuditId ?? null };
          } catch (error) {
            return {
              ok: false as const,
              code: error && typeof error === 'object' ? (error as { code?: string }).code ?? null : null,
            };
          }
        },
        { targetUid: memberUid, actorUid: adminBUid, expectedUpdatedAtMs },
      ),
    ]);

    const wins = [resultA, resultB].filter((row) => row.ok);
    const losses = [resultA, resultB].filter((row) => !row.ok);
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(1);
    // Client stale detection or rules rejection both prove the losing write did not commit.
    expect(['user-role-stale', 'permission-denied']).toContain(losses[0]?.code);
    const firstAuditId = wins[0] && wins[0].ok ? wins[0].auditId : null;
    expect(firstAuditId).toBeTruthy();

    const followPage = resultB.ok ? page : adminB;
    const followActor = resultB.ok ? adminAUid : adminBUid;
    const followUp = await followPage.evaluate(async ({ targetUid, actorUid }) => {
      const profile = await window.__1907TestAuth!.getManagedUser!(targetUid);
      if (!profile) throw new Error('missing profile for follow-up');
      const updatedAt = profile.updatedAt as { toMillis?: () => number } | number | null;
      const expected =
        updatedAt && typeof updatedAt === 'object' && typeof updatedAt.toMillis === 'function'
          ? updatedAt.toMillis()
          : Number(updatedAt);
      const result = await window.__1907TestAuth!.changeUserWebsiteRole!({
        targetUid,
        actorUid,
        nextRole: profile.role === 'event-publisher' ? 'volunteer-organizer' : 'event-publisher',
        reason: 'Follow-up after concurrent rejection.',
        expectedUpdatedAtMs: expected,
        expectedRole: profile.role,
      });
      return result.value.lastRoleAuditId ?? null;
    }, { targetUid: memberUid, actorUid: followActor });

    expect(followUp).toBeTruthy();
    expect(followUp).not.toEqual(firstAuditId);

    await adminB.close();
  });

  test('ignores delayed account list results after administrator access is revoked', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const memberPage = await browser.newPage();
    const memberUid = await signInWithRole(
      memberPage,
      `revoke-load-target-${stamp}@example.com`,
      'Revoke Load Target',
      'member',
    );
    await memberPage.close();

    const adminUid = await signInWithRole(
      page,
      `admin-revoke-load-${stamp}@example.com`,
      'Revoke Load Admin',
      'administrator',
    );
    await page.goto('/admin/users/');
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });
    await revealAndClickUser(page, memberUid, 'Revoke Load Target');
    await expect(page.locator('#users-detail-email')).not.toHaveText('');

    await page.evaluate(() => {
      const api = window.__1907TestAuth;
      if (!api?.listManagedUsersPage) throw new Error('listManagedUsersPage hook missing');
      const original = api.listManagedUsersPage;
      api.listManagedUsersPage = async (options) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return original(options);
      };
    });

    await page.locator('#users-refresh').click();
    await page.waitForTimeout(200);

    await setRoleViaEmulator(adminUid, 'member');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-admin-ready]')).toBeHidden();

    await page.waitForTimeout(1800);
    await expect(page.locator('#users-list [data-user-id]')).toHaveCount(0);
    await expect(page.locator('#users-detail-email')).toHaveText('');
    await expect(page.locator('#users-detail-name')).toHaveText('');
    await expect(page.locator('#users-role-reason')).toHaveValue('');
    await expect(page.locator('#users-admin-status')).toContainText('administrator role');
    await expect(page.locator('#app-notifications .app-toast-success')).toHaveCount(0);
  });

  test('suppresses role-save success UI after administrator access is revoked mid-commit', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const memberPage = await browser.newPage();
    const memberUid = await signInWithRole(
      memberPage,
      `revoke-save-target-${stamp}@example.com`,
      'Revoke Save Target',
      'member',
    );
    await memberPage.close();

    const adminUid = await signInWithRole(
      page,
      `admin-revoke-save-${stamp}@example.com`,
      'Revoke Save Admin',
      'administrator',
    );
    await page.goto('/admin/users/');
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });
    await revealAndClickUser(page, memberUid, 'Revoke Save Target');

    await page.evaluate(() => {
      const api = window.__1907TestAuth;
      if (!api?.changeUserWebsiteRole) throw new Error('changeUserWebsiteRole hook missing');
      const original = api.changeUserWebsiteRole;
      api.changeUserWebsiteRole = async (input) => {
        const result = await original(input);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return result;
      };
    });

    await page.selectOption('#users-next-role', 'event-publisher');
    await page.fill('#users-role-reason', 'Should not surface after demotion.');
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#users-role-save').click();

    await page.waitForTimeout(200);
    await setRoleViaEmulator(adminUid, 'member');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 20_000 });

    await page.waitForTimeout(1800);
    await expect(page.locator('#app-notifications .app-toast-success')).toHaveCount(0);
    await expect(page.locator('#users-admin-status')).not.toContainText('Revoke Save Target');
    await expect(page.locator('#users-detail-email')).toHaveText('');
    await expect(page.locator('#users-detail-name')).toHaveText('');
    await expect(page.locator('#users-role-reason')).toHaveValue('');
    await expect(page.locator('#users-audit-list li')).toHaveCount(0);
  });

  test('loads more than 100 accounts across pages and keeps search on loaded rows', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const prefix = `page-${stamp}`;
    await seedUsers(105, prefix);
    await signInWithRole(page, `admin-page-${stamp}@example.com`, 'Paging Admin', 'administrator');
    await page.goto('/admin/users/');
    await expect(page.locator('#users-admin-status')).toContainText('Ready', { timeout: 15_000 });
    await expect(page.locator('#users-load-more')).toBeVisible({ timeout: 15_000 });

    const target = page.locator(`[data-user-id="${prefix}-104"]`);
    const loadedRows = async () => {
      const text = (await page.locator('#users-list-note').textContent()) || '';
      return Number((/Loaded (\d+)/.exec(text) || [])[1] || 0);
    };
    while ((await loadedRows()) <= 100 || (await target.count()) === 0) {
      if (!(await page.locator('#users-load-more').isVisible())) break;
      await loadNextUsersPage(page, 20_000);
    }

    expect(await loadedRows()).toBeGreaterThan(100);
    await page.fill('#users-search', `${prefix}-104`);
    await expect(page.locator('#users-list-note')).toContainText('already loaded');
    await expect(page.locator(`[data-user-id="${prefix}-104"]`)).toBeVisible();
  });
});
