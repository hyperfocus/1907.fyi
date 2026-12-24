import { expect, test, type Browser, type Page } from '@playwright/test';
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
const HOUR = 3_600_000;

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
}

/**
 * Rules forbid creating an already-expired announcement through the client, so the
 * expired fixture is written with emulator owner credentials (rules bypassed).
 */
async function seedExpiredAnnouncement(id: string, title: string) {
  const [host, port] = FIRESTORE_HOST.split(':');
  const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/announcements/${id}`;
  const stamp = (offset: number) => ({ timestampValue: new Date(Date.now() + offset).toISOString() });
  const response = await fetch(url, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        title: { stringValue: title },
        summary: { stringValue: 'This notice already expired.' },
        body: { stringValue: 'Expired body.' },
        category: { stringValue: 'announcement' },
        origin: { stringValue: 'independent' },
        status: { stringValue: 'published' },
        pinned: { booleanValue: true },
        publishAt: stamp(-2 * HOUR),
        expiresAt: stamp(-HOUR),
        createdAt: stamp(-2 * HOUR),
        updatedAt: stamp(-2 * HOUR),
        sourceUrl: { nullValue: null },
        sourceType: { nullValue: null },
        verificationStatus: { stringValue: 'verified' },
        verifiedDate: { stringValue: '2026-12-01' },
      },
    }),
  });
  if (!response.ok) {
    throw new Error(`Emulator announcement seed failed (${response.status}): ${await response.text()}`);
  }
}

async function openAdminAnnouncements(page: Page) {
  await page.goto('/admin/announcements/');
  await expect(page.locator('#announcement-admin-status')).toContainText('Ready', { timeout: 15_000 });
}

async function openPublicDetail(page: Page, id: string) {
  await page.goto(`/updates/announcement/?id=${encodeURIComponent(id)}`);
}

async function expectPublicMissing(page: Page, id: string) {
  await openPublicDetail(page, id);
  await expect(page.locator('[data-ann-missing]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-ann-ready]')).toBeHidden();
}

async function anonymousPage(browser: Browser) {
  const context = await browser.newContext();
  return context.newPage();
}

test.describe('operational announcements', () => {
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
  });

  test.afterAll(async () => {
    await deleteApp(app);
  });

  test('administrator saves a draft, publishes, unpublishes, and archives through the admin UI', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const title = `Kitchen closed for cleaning ${stamp}`;
    await signInWithRole(page, `admin-ann-${stamp}@example.com`, 'Admin Announcements', 'administrator');
    await openAdminAnnouncements(page);
    await expect(page.locator('[data-election-policy]')).toBeVisible();

    await page.fill('#an-title', title);
    await page.fill('#an-summary', 'The kitchen is closed Tuesday for deep cleaning.');
    await page.fill('#an-body', 'This mentions a candidate.');
    await expect(page.locator('#an-election-warning')).toBeVisible();
    await page.fill('#an-body', '## Details\n\nBring a **covered dish** to Wednesday dinner instead.\n\n- Tuesday: closed');
    await expect(page.locator('#an-election-warning')).toBeHidden();
    await page.check('#an-pinned');
    await page.selectOption('#an-verification', 'verified');
    await page.fill('#an-verifiedDate', '2026-12-01');

    await page.locator('#an-save').click();
    await expect(page.locator('#announcement-admin-status')).toContainText('Saved draft', { timeout: 15_000 });
    const id = await page.inputValue('#an-id');
    expect(id).toBeTruthy();
    await expect(page.locator(`[data-announcement-id="${id}"]`)).toContainText('Draft');

    const visitor = await anonymousPage(browser);
    await expectPublicMissing(visitor, id);

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#an-publish').click();
    await expect(page.locator('#announcement-admin-status')).toContainText('Published', { timeout: 15_000 });
    await expect(page.locator('#an-current-status')).toContainText('Published');
    await expect(page.locator('#an-unpublish')).toBeVisible();

    await openPublicDetail(visitor, id);
    await expect(visitor.locator('[data-ann-title]')).toHaveText(title, { timeout: 15_000 });
    await expect(visitor.locator('[data-ann-body] strong')).toHaveText('covered dish');
    await expect(visitor.locator('[data-ann-body] li')).toHaveText('Tuesday: closed');
    await expect(visitor.locator('[data-ann-not-public]')).toBeHidden();

    // Public list queries hide rows for a few seconds after publish to absorb clock skew.
    await expect(async () => {
      await visitor.goto('/');
      await expect(visitor.locator('[data-home-announcements] [data-live-announcement]', { hasText: title })).toBeVisible({
        timeout: 3_000,
      });
    }).toPass({ timeout: 30_000 });
    await visitor.goto('/updates/');
    await expect(
      visitor.locator('[data-live-section="announcement"] [data-live-announcement]', { hasText: title }),
    ).toBeVisible({ timeout: 15_000 });

    // Unpinning removes the homepage promotion while retaining the public notice.
    await page.uncheck('#an-pinned');
    await page.locator('#an-save').click();
    await expect(page.locator('#announcement-admin-status')).toContainText('Saved changes');
    await visitor.reload();
    await expect(
      visitor.locator('[data-live-section="announcement"] [data-live-announcement]', { hasText: title }),
    ).toBeVisible();
    await visitor.goto('/');
    await expect(visitor.locator('[data-home-announcements]')).toHaveAttribute('aria-busy', 'false');
    await expect(visitor.locator('[data-home-announcements] [data-live-announcement]', { hasText: title })).toHaveCount(0);

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#an-unpublish').click();
    await expect(page.locator('#announcement-admin-status')).toContainText('Unpublished', { timeout: 15_000 });
    await expect(page.locator('#an-current-status')).toContainText('Draft');
    await expectPublicMissing(visitor, id);

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#an-archive').click();
    await expect(page.locator('#announcement-admin-status')).toContainText('Archived', { timeout: 15_000 });
    await expect(page.locator('#an-current-status')).toContainText('Archived');
    await expect(page.locator('#an-archive')).toBeHidden();
    await expectPublicMissing(visitor, id);

    await expect(page.locator('#announcement-audit-list li')).toHaveCount(5, { timeout: 15_000 });

    await visitor.context().close();
  });

  test('event publishers cannot open announcement administration', async ({ page }) => {
    await signInWithRole(page, `publisher-ann-${Date.now()}@example.com`, 'Publisher', 'event-publisher');
    await page.goto('/admin/announcements/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();
    await expect(page.locator('#announcement-form')).toBeHidden();
  });

  test('drafts, scheduled, and expired announcements stay off public pages', async ({ page, browser }) => {
    const stamp = Date.now();
    await signInWithRole(page, `admin-window-${stamp}@example.com`, 'Admin Window', 'administrator');

    const base = {
      body: 'Details for members.',
      category: 'announcement',
      origin: 'independent',
      pinned: true,
      expiresAt: null,
      sourceUrl: null,
      sourceType: null,
      verificationStatus: 'verified',
      verifiedDate: '2026-12-01',
    };
    const ids = await page.evaluate(
      async ({ input, stamp: s, hour }) => {
        const api = window.__1907TestAuth;
        const uid = api?.getAuthSession().user?.uid;
        if (!api?.createAnnouncement || !uid) throw new Error('announcement create hook missing');
        const make = async (title: string, status: 'draft' | 'published', publishAt: string | null) =>
          (
            await api.createAnnouncement(
              { ...input, title, summary: `${title} summary.`, status, publishAt } as Parameters<
                typeof api.createAnnouncement
              >[0],
              uid,
            )
          ).value.id;
        return {
          live: await make(`Live notice ${s}`, 'published', new Date(Date.now() - 60_000).toISOString()),
          scheduled: await make(`Scheduled notice ${s}`, 'published', new Date(Date.now() + hour).toISOString()),
          draft: await make(`Draft notice ${s}`, 'draft', null),
        };
      },
      { input: base, stamp, hour: HOUR },
    );
    const expiredId = `expired-${stamp}`;
    await seedExpiredAnnouncement(expiredId, `Expired notice ${stamp}`);

    const visitor = await anonymousPage(browser);
    await openPublicDetail(visitor, ids.live);
    await expect(visitor.locator('[data-ann-title]')).toHaveText(`Live notice ${stamp}`, { timeout: 15_000 });
    await expectPublicMissing(visitor, ids.scheduled);
    await expectPublicMissing(visitor, ids.draft);
    await expectPublicMissing(visitor, expiredId);

    await visitor.goto('/updates/');
    const liveCards = visitor.locator('[data-live-section="announcement"] [data-live-announcement]');
    await expect(liveCards.filter({ hasText: `Live notice ${stamp}` })).toBeVisible({ timeout: 15_000 });
    await expect(liveCards.filter({ hasText: `Scheduled notice ${stamp}` })).toHaveCount(0);
    await expect(liveCards.filter({ hasText: `Draft notice ${stamp}` })).toHaveCount(0);
    await expect(liveCards.filter({ hasText: `Expired notice ${stamp}` })).toHaveCount(0);

    await visitor.goto('/');
    const pinned = visitor.locator('[data-home-announcements] [data-live-announcement]');
    await expect(pinned.filter({ hasText: `Live notice ${stamp}` })).toBeVisible({ timeout: 15_000 });
    await expect(pinned.filter({ hasText: `Scheduled notice ${stamp}` })).toHaveCount(0);
    await expect(pinned.filter({ hasText: `Expired notice ${stamp}` })).toHaveCount(0);

    // Managers still see every state, labeled by visibility.
    await openAdminAnnouncements(page);
    await page.selectOption('#an-filter-status', 'scheduled');
    await expect(page.locator(`[data-announcement-id="${ids.scheduled}"]`)).toBeVisible();
    await expect(page.locator(`[data-announcement-id="${ids.live}"]`)).toHaveCount(0);
    await page.selectOption('#an-filter-status', 'expired');
    await expect(page.locator(`[data-announcement-id="${expiredId}"]`)).toBeVisible();
    await page.selectOption('#an-filter-status', 'draft');
    await expect(page.locator(`[data-announcement-id="${ids.draft}"]`)).toBeVisible();

    await openPublicDetail(page, ids.scheduled);
    await expect(page.locator('[data-ann-not-public]')).toContainText('Not public (Scheduled)', { timeout: 15_000 });

    await visitor.context().close();
  });

  test('rejects a stale concurrent edit without clearing unsaved form values', async ({ page }) => {
    const stamp = Date.now();
    const title = `Stale race notice ${stamp}`;
    const localEdit = `Stale race notice ${stamp} (local unsaved)`;
    await signInWithRole(page, `admin-stale-${stamp}@example.com`, 'Admin Stale', 'administrator');
    await openAdminAnnouncements(page);

    await page.fill('#an-title', title);
    await page.fill('#an-summary', 'Concurrent update protection.');
    await page.fill('#an-body', 'Body text.');
    await page.locator('#an-save').click();
    await expect(page.locator('#announcement-admin-status')).toContainText('Saved draft', { timeout: 15_000 });

    const id = await page.inputValue('#an-id');
    expect(id).toBeTruthy();
    await page.fill('#an-title', localEdit);

    await page.evaluate(async (announcementId) => {
      const api = window.__1907TestAuth;
      const uid = api?.getAuthSession().user?.uid;
      if (!api?.getAnnouncement || !api.updateAnnouncement || !uid) {
        throw new Error('announcement update hooks missing');
      }
      const current = await api.getAnnouncement(announcementId);
      if (!current) throw new Error('announcement missing before concurrent write');
      const updatedAt = current.updatedAt as { toMillis?: () => number } | number | null;
      const updatedAtMs =
        updatedAt && typeof updatedAt === 'object' && typeof updatedAt.toMillis === 'function'
          ? updatedAt.toMillis()
          : Number(updatedAt);
      await api.updateAnnouncement(
        announcementId,
        {
          title: `${current.title} (other admin)`,
          summary: current.summary,
          body: current.body,
          category: current.category,
          origin: current.origin,
          status: current.status,
          pinned: current.pinned,
          publishAt: null,
          expiresAt: null,
          sourceUrl: current.sourceUrl ?? null,
          sourceType: current.sourceType ?? null,
          verificationStatus: current.verificationStatus,
          verifiedDate: current.verifiedDate ?? null,
        },
        uid,
        updatedAtMs,
      );
    }, id);

    await page.locator('#an-save').click();
    await expect(page.locator('#announcement-admin-status')).toContainText(
      'changed since you opened it',
      { timeout: 15_000 },
    );
    await expect(page.locator('#an-title')).toHaveValue(localEdit);

    const stored = await page.evaluate(async (announcementId) => {
      const api = window.__1907TestAuth;
      if (!api?.getAnnouncement) throw new Error('getAnnouncement hook missing');
      return api.getAnnouncement(announcementId);
    }, id);
    expect(stored?.title).toBe(`${title} (other admin)`);
  });

  test('keeps the committed draft when the post-commit list refresh fails', async ({ page }) => {
    const stamp = Date.now();
    const title = `Refresh failure notice ${stamp}`;
    await signInWithRole(page, `admin-refresh-${stamp}@example.com`, 'Admin Refresh', 'administrator');
    await openAdminAnnouncements(page);

    await page.evaluate(() => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      api.listManagedAnnouncementsPage = async () => {
        throw new Error('forced announcement list refresh failure');
      };
    });

    await page.fill('#an-title', title);
    await page.fill('#an-summary', 'Confirms a committed save is not repeated.');
    await page.fill('#an-body', 'Body text.');
    await page.locator('#an-save').click();

    const status = page.locator('#announcement-admin-status');
    await expect(status).toContainText('Saved draft', { timeout: 15_000 });
    await expect(status).toContainText('could not refresh');
    await expect(status).toContainText('Do not save again');
    const id = await page.inputValue('#an-id');
    expect(id).toBeTruthy();
    await expect(page.locator('#an-save')).toHaveText('Save draft');

    const stored = await page.evaluate(async (announcementId) => {
      const api = window.__1907TestAuth;
      if (!api?.getAnnouncement) throw new Error('getAnnouncement hook missing');
      return api.getAnnouncement(announcementId);
    }, id);
    expect(stored?.title).toBe(title);
    expect(stored?.status).toBe('draft');
  });
});
