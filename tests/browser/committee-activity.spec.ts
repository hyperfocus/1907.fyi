import { expect, test, type Browser, type Page } from '@playwright/test';
import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

/**
 * Milestone 1A (C7), with fictional emulator data only: an event publisher relates a calendar event
 * and an administrator relates an announcement to a standing committee through the existing editors;
 * visitors then find both on that committee's page. A committee with nothing posted shows one empty
 * state with links to the full calendar, announcements and volunteer board.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const RELATED = 'government-relations';
const UNRELATED = 'loss-prevention';

let app: FirebaseApp;
let auth: Auth;

function requireEmulators() {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('Browser tests require Auth and Firestore emulator hosts.');
  }
  expect(process.env.PUBLIC_FIREBASE_PROJECT_ID).toBe(BROWSER_EMULATOR_PROJECT_ID);
}

async function signInWithRole(page: Page, email: string, displayName: string, role: string) {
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

  const credential = GoogleAuthProvider.credential(
    JSON.stringify({ sub: email.replace(/[^a-zA-Z0-9]/g, '_'), email, email_verified: true, name: displayName }),
  );
  const cred = await signInWithCredential(auth, credential);
  const [host, port] = FIRESTORE_HOST.split(':');
  const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${cred.user.uid}?updateMask.fieldPaths=role&updateMask.fieldPaths=updatedAt`;
  const response = await fetch(url, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: { role: { stringValue: role }, updatedAt: { timestampValue: new Date().toISOString() } },
    }),
  });
  if (!response.ok) throw new Error(`Emulator role update failed (${response.status}): ${await response.text()}`);
  await page.evaluate(async () => {
    await window.__1907TestAuth?.refreshAuthProfile();
  });
  await page.waitForFunction((expected) => window.__1907AuthSession?.role === expected, role, { timeout: 15_000 });
}

async function visitorPage(browser: Browser, width: number) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  return context.newPage();
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

function isoDaysFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

test.describe('committee related activity', () => {
  test.beforeAll(() => {
    requireEmulators();
    for (const existing of getApps()) void deleteApp(existing);
    app = initializeApp({
      apiKey: 'demo-browser-test-api-key',
      projectId: PROJECT_ID,
      appId: '1:1234567890:web:browser-emulator',
    });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    if (app) await deleteApp(app);
  });

  test('published events and live announcements related through the editors appear on the committee page', async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const eventTitle = `Legislative briefing ${stamp}`;
    const announcementTitle = `Letter-writing table ${stamp}`;
    const eventDate = isoDaysFromNow(21);

    await signInWithRole(page, `committee-activity-pub-${stamp}@example.com`, 'Activity Publisher', 'event-publisher');
    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-calendar]')).toBeVisible({ timeout: 15_000 });
    const eventGroup = page.locator('#ev-groupId');
    await expect(eventGroup.locator(`option[value="${RELATED}"]`)).toHaveText('Government Relations');
    await page.locator('#ev-new').click();
    await page.locator('#ev-title').fill(eventTitle);
    await page.locator('#ev-description').fill('Fictional committee briefing for browser coverage.');
    await page.locator('#ev-category').selectOption('social');
    await page.locator('#ev-origin').selectOption('independent');
    await page.locator('#ev-startDate').fill(eventDate);
    await eventGroup.selectOption(RELATED);
    await page.locator('#ev-sourceUrl').fill('https://example.com/briefing-notice');
    await page.locator('#ev-sourceType').selectOption('independent-editor');
    await page.locator('#ev-verification').selectOption('needs-review');
    await page.locator('#ev-save').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Saved', { timeout: 15_000 });
    await page.locator('#ev-publish').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Published', { timeout: 15_000 });
    await expect(eventGroup).toHaveValue(RELATED);

    // Announcements stay administrator-only; the same picker is offered there.
    await signInWithRole(page, `committee-activity-admin-${stamp}@example.com`, 'Activity Admin', 'administrator');
    await page.goto('/admin/announcements/');
    await expect(page.locator('#announcement-admin-status')).toContainText('Ready', { timeout: 15_000 });
    await page.fill('#an-title', announcementTitle);
    await page.fill('#an-summary', 'A fictional letter-writing table after the meeting.');
    await page.fill('#an-body', 'Paper and envelopes provided.');
    await page.selectOption('#an-groupId', RELATED);
    await page.selectOption('#an-verification', 'verified');
    await page.fill('#an-verifiedDate', '2026-12-01');
    await page.locator('#an-save').click();
    await expect(page.locator('#announcement-admin-status')).toContainText('Saved draft', { timeout: 15_000 });
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#an-publish').click();
    await expect(page.locator('#announcement-admin-status')).toContainText('Published', { timeout: 15_000 });

    for (const width of [390, 1280]) {
      const visitor = await visitorPage(browser, width);
      // Public announcement queries hide rows for a few seconds after publishing to absorb clock skew.
      await expect(async () => {
        await visitor.goto(`/get-involved/committees/${RELATED}/`);
        await expect(visitor.locator('[data-group-announcement]', { hasText: announcementTitle })).toBeVisible({
          timeout: 5_000,
        });
      }).toPass({ timeout: 30_000 });
      const activity = visitor.locator(`[data-group-activity="${RELATED}"]`);
      const event = activity.locator('[data-group-event]', { hasText: eventTitle });
      await expect(event).toBeVisible();
      await expect(event.getByRole('link', { name: eventTitle })).toHaveAttribute('href', new RegExp(`date=${eventDate}`));
      await expect(activity.locator('[data-group-activity-status]')).toContainText('upcoming event date');
      await expect(activity.locator('[data-group-volunteers]')).toBeHidden();
      await expect(visitor.getByText('not linked on this site yet')).toHaveCount(0);
      await expectNoHorizontalOverflow(visitor);

      await event.getByRole('link', { name: eventTitle }).click();
      await expect(visitor.locator('[data-live-event-title]')).toHaveText(eventTitle, { timeout: 15_000 });
      await expect(visitor.locator('[data-live-event-group-link]')).toHaveAttribute('href', `/get-involved/committees/${RELATED}/`);
      await expect(visitor.locator('[data-live-event-group-link]')).toHaveText('Government Relations');

      await visitor.goBack();
      await visitor.locator('[data-group-announcement]', { hasText: announcementTitle }).getByRole('link').click();
      await expect(visitor.locator('[data-ann-title]')).toHaveText(announcementTitle, { timeout: 15_000 });
      await expect(visitor.locator('[data-ann-group-link]')).toHaveAttribute('href', `/get-involved/committees/${RELATED}/`);
      await visitor.context().close();
    }

    const other = await visitorPage(browser, 1280);
    await other.goto(`/get-involved/committees/${UNRELATED}/`);
    await expect(other.locator('[data-group-activity-status]')).toContainText(/Nothing from this group/, { timeout: 15_000 });
    await expect(other.getByText(eventTitle)).toHaveCount(0);
    await other.context().close();
  });

  test('a committee with nothing posted shows one empty state with useful links on mobile and desktop', async ({ browser }) => {
    for (const width of [320, 390, 1280]) {
      const visitor = await visitorPage(browser, width);
      await visitor.goto(`/get-involved/committees/${UNRELATED}/`);
      const activity = visitor.locator(`[data-group-activity="${UNRELATED}"]`);
      await expect(activity.getByRole('heading', { name: 'Events, announcements and volunteering' })).toBeVisible();
      await expect(activity.locator('[data-group-activity-status]')).toHaveText(
        'Nothing from this group is on the calendar, in announcements or on the volunteer board right now.',
        { timeout: 15_000 },
      );
      for (const section of ['[data-group-events]', '[data-group-announcements]', '[data-group-volunteers]']) {
        await expect(activity.locator(section)).toBeHidden();
      }
      await expect(activity.getByRole('link', { name: 'Calendar' })).toHaveAttribute('href', '/calendar/');
      await expect(activity.getByRole('link', { name: 'Announcements' })).toHaveAttribute('href', '/updates/');
      await expect(activity.getByRole('link', { name: 'Volunteer board' })).toHaveAttribute('href', '/volunteer/');
      await expectNoHorizontalOverflow(visitor);
      await visitor.context().close();
    }
  });
});
