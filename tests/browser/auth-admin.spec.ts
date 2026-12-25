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

async function deleteDocViaEmulator(collectionName: string, docId: string) {
  const [host, port] = FIRESTORE_HOST.split(':');
  const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${collectionName}/${docId}`;
  const response = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer owner' },
  });
  if (!response.ok && response.status !== 404) {
    const text = await response.text();
    throw new Error(`Emulator delete failed (${response.status}): ${text}`);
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

  test('publisher calendar lifecycle: draft privacy, publish, month nav, occurrence detail, cancel, archive, revoke', async ({
    page,
  }) => {
    const email = `cal-publisher-${Date.now()}@example.com`;
    await signInAs(page, email, 'Calendar Publisher');
    await waitForRole(page, 'member');
    const userCred = await emulatorSignIn(email, 'Calendar Publisher');
    const uid = userCred.user.uid;
    await setRoleViaEmulator(uid, 'event-publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });

    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();
    await expect(page.locator('[data-admin-calendar]')).toBeVisible();
    await page.locator('#ev-new').click();
    await page.locator('#ev-title').fill('Emulator lodge social');
    await page.locator('#ev-description').fill('Recurring social for browser calendar coverage.');
    await page.locator('#ev-category').selectOption('social');
    await page.locator('#ev-origin').selectOption('independent');
    await page.locator('#ev-startDate').fill('2027-02-02');
    await page.locator('#ev-repeats').selectOption('weekly');
    await page.locator('#ev-repeatUntil').fill('2027-02-16');
    await page.locator('#ev-status').selectOption('draft');
    await page.locator('#ev-verification').selectOption('unverified');
    await page.locator('#ev-save').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Saved', { timeout: 15_000 });

    const events = await getDocs(collection(db, 'calendarEvents'));
    const draft = events.docs.find((row) => row.data().title === 'Emulator lodge social');
    expect(draft).toBeTruthy();
    expect(draft?.data().status).toBe('draft');
    expect(draft?.data().createdByUid).toBeUndefined();
    const eventId = draft!.id;
    const privateSnap = await getDoc(doc(db, 'calendarEventPrivate', eventId));
    expect(privateSnap.exists()).toBe(true);
    expect(privateSnap.data()?.createdByUid).toBe(uid);

    await page.goto('/account/');
    await page.waitForFunction(() => Boolean(window.__1907TestAuth));
    await signOut(page);

    await page.goto(`/calendar/event/?id=${eventId}`);
    await expect(page.locator('[data-live-event-missing]')).toBeVisible({ timeout: 15_000 });

    await signInAs(page, email, 'Calendar Publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });
    await page.goto('/admin/calendar/');
    await expect(page.locator(`[data-event-id="${eventId}"]`)).toBeVisible({ timeout: 15_000 });
    await page.locator(`[data-event-id="${eventId}"]`).click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Editing', { timeout: 15_000 });
    await page.locator('#ev-sourceUrl').fill('https://example.com/social-notice');
    await page.locator('#ev-sourceType').selectOption('independent-editor');
    await page.locator('#ev-verification').selectOption('needs-review');
    await page.locator('#ev-publish').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Published', { timeout: 15_000 });

    await page.goto('/account/');
    await page.waitForFunction(() => Boolean(window.__1907TestAuth));
    await signOut(page);

    await page.goto('/calendar/?view=agenda');
    await expect(page.locator('[data-live-status]')).toContainText(/Showing \d+ lodge events? and/, { timeout: 15_000 });
    await expect(page.getByRole('link', { name: 'Emulator lodge social' }).first()).toBeVisible();

    await page.goto('/calendar/?view=month');
    // Wait for live merge to finish before month nav; static-only panels omit February 2027.
    await expect(page.locator('[data-calendar][data-calendar-ready="true"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-live-status]')).toContainText(/Showing \d+ lodge events? and/);
    await expect(page.locator('[data-month-panel][data-month-key="2027-02"]')).toBeAttached();
    await expect(page.locator('[data-month-next]')).toBeEnabled();

    // Step by key so a mid-navigation rebuild cannot leave the suite asserting the wrong month.
    for (let step = 0; step < 24; step += 1) {
      if (await page.locator('[data-month-panel][data-month-key="2027-02"]:not([hidden])').count()) break;
      await page.locator('[data-month-next]').click();
    }
    await expect(page.locator('[data-month-panel][data-month-key="2027-02"]:not([hidden])')).toBeVisible();
    await expect(page.locator('[data-month-label]')).toContainText('February');
    await expect(page.locator('[data-month-panel][data-month-key="2027-02"]:not([hidden]) a[data-date="2027-02-02"]')).toBeVisible();

    // Federal holidays are computed annotations: labelled on the date, listed for reference, never events.
    const february = page.locator('[data-month-panel][data-month-key="2027-02"]:not([hidden])');
    const holiday = february.locator('[data-day-cell="2027-02-15"] .holiday-label');
    await expect(holiday).toHaveText('Federal holiday: Washington’s Birthday');
    await expect(february.locator('[data-day-cell="2027-02-15"] [data-calendar-item]')).toHaveCount(0);
    await expect(february.locator('[data-month-holidays]')).toContainText('Monday, February 15, 2027: Washington’s Birthday');
    await expect(page.locator('[data-holiday-note]')).toContainText('not lodge events');
    await expect(page.locator('[data-category-filter][value="other"]')).toBeChecked();

    await page.goto(`/calendar/event/?id=${eventId}&date=2027-02-09`);
    await expect(page.locator('[data-live-event-ready]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-live-event-title]')).toHaveText('Emulator lodge social');
    await expect(page.locator('[data-live-event-when]')).toContainText('February 9');

    await signInAs(page, email, 'Calendar Publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });
    await page.goto('/admin/calendar/');
    await page.locator(`[data-event-id="${eventId}"]`).click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Editing', { timeout: 15_000 });
    await page.locator('#ev-cancelNotice').fill('Cancelled for emulator coverage testing.');
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#ev-cancel').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Cancelled', { timeout: 15_000 });

    await page.goto('/account/');
    await signOut(page);
    await page.goto(`/calendar/event/?id=${eventId}&date=2027-02-02`);
    await expect(page.locator('[data-live-event-ready]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-live-event-cancelled]')).toBeVisible();

    await signInAs(page, email, 'Calendar Publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });
    await page.goto('/admin/calendar/');
    await page.locator(`[data-event-id="${eventId}"]`).click();
    await page.locator('#ev-archive').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Archived', { timeout: 15_000 });

    await page.goto('/account/');
    await signOut(page);
    await page.goto(`/calendar/event/?id=${eventId}`);
    await expect(page.locator('[data-live-event-missing]')).toBeVisible({ timeout: 15_000 });

    await signInAs(page, email, 'Calendar Publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });
    await setRoleViaEmulator(uid, 'member');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'member', null, {
      timeout: 15_000,
    });
    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();
  });

  test('calendar form UX: invalid feedback, successful save, duplicate submit guard, mobile targets', async ({
    page,
  }) => {
    const email = `ux-publisher-${Date.now()}@example.com`;
    await signInAs(page, email, 'UX Publisher');
    await waitForRole(page, 'member');
    const userCred = await emulatorSignIn(email, 'UX Publisher');
    await setRoleViaEmulator(userCred.user.uid, 'event-publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();
    await expect(page.locator('[data-admin-calendar]')).toBeVisible();
    await page.locator('#ev-new').click();

    const saveBox = await page.locator('#ev-save').boundingBox();
    expect(saveBox).toBeTruthy();
    expect(saveBox!.height).toBeGreaterThanOrEqual(44);

    await page.locator('#ev-title').fill('Hi');
    await page.locator('#ev-description').fill('Too short');
    await page.locator('#ev-startDate').fill('2027-03-01');
    await page.locator('#ev-save').click();

    await expect(page.locator('#calendar-form-summary')).toBeVisible();
    await expect(page.locator('#calendar-form-summary')).toContainText(/fix/i);
    await expect(page.locator('#ev-title')).toHaveClass(/field-invalid/);
    await expect(page.locator('#ev-title-error')).toBeVisible();
    await expect(page.locator('#ev-title')).toHaveValue('Hi');
    await expect(page.locator('#ev-description')).toHaveValue('Too short');
    await expect(page.locator('#app-notifications .app-toast-error')).toBeVisible();
    // Validation must not auto-focus the first invalid field (summary links still can on click).
    await expect(page.locator('#ev-title')).not.toBeFocused();

    await page.locator('#ev-timeKnown').check();
    await expect(page.locator('#ev-startTime')).toHaveAttribute('aria-required', 'true');
    await page.locator('#ev-timeKnown').uncheck();
    await expect(page.locator('#ev-startTime')).not.toHaveAttribute('aria-required', 'true');

    await page.locator('#ev-origin').selectOption('lodge-official');
    await page.locator('#ev-status').selectOption('draft');
    const easternToday = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    await page.locator('#ev-verification').selectOption('verified');
    await expect(page.locator('#ev-sourceUrl')).toHaveAttribute('aria-required', 'true');
    await expect(page.locator('#ev-verifiedDate')).toHaveValue(easternToday);
    await expect(page.locator('#ev-verifiedDate')).toHaveAttribute('max', easternToday);
    await page.locator('#ev-verification').selectOption('unverified');
    await expect(page.locator('#ev-sourceUrl')).not.toHaveAttribute('aria-required', 'true');
    await expect(page.locator('#ev-verifiedDate')).toHaveValue('');
    // An earlier date the editor chose is kept, not replaced with today.
    await page.locator('#ev-verifiedDate').fill('2026-01-15');
    await page.locator('#ev-verification').selectOption('verified');
    await expect(page.locator('#ev-verifiedDate')).toHaveValue('2026-01-15');
    await page.locator('#ev-verification').selectOption('unverified');
    await expect(page.locator('#ev-verifiedDate')).toHaveValue('2026-01-15');
    await page.locator('#ev-verifiedDate').fill('');

    await page.locator('#ev-title').fill('UX polish lodge social');
    await expect(page.locator('#ev-title')).not.toHaveClass(/field-invalid/);
    await page.locator('#ev-description').fill('Valid description for the UI polish browser coverage.');
    await page.locator('#ev-category').selectOption('social');
    await page.locator('#ev-origin').selectOption('independent');
    await page.locator('#ev-status').selectOption('draft');
    await page.locator('#ev-verification').selectOption('unverified');

    const saveClicks = page.locator('#ev-save');
    await Promise.all([saveClicks.click(), saveClicks.click()]);
    await expect(page.locator('#calendar-admin-status')).toContainText('Saved', { timeout: 15_000 });
    await expect(page.locator('#app-notifications .app-toast-success')).toBeVisible();

    const events = await getDocs(collection(db, 'calendarEvents'));
    const matches = events.docs.filter((row) => row.data().title === 'UX polish lodge social');
    expect(matches).toHaveLength(1);
  });

  test('calendar bulk CSV import/export, bulk publish, and concurrent action lock', async ({ page }) => {
    const email = `bulk-publisher-${Date.now()}@example.com`;
    await signInAs(page, email, 'Bulk Publisher');
    await waitForRole(page, 'member');
    const userCred = await emulatorSignIn(email, 'Bulk Publisher');
    await setRoleViaEmulator(userCred.user.uid, 'event-publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();
    await expect(page.locator('[data-calendar-bulk]')).toBeVisible();

    const templateDownload = page.waitForEvent('download');
    await page.locator('#csv-template').click();
    const template = await templateDownload;
    expect(template.suggestedFilename()).toMatch(/template\.csv$/i);

    const csv = [
      'eventId,title,description,category,origin,startDate,endDate,timeKnown,startTime,endTime,location,repeats,repeatUntil,weekday,ordinalWeek,exceptionDates,sourceUrl,sourceType,verificationStatus,verifiedDate',
      ',Bulk CSV social alpha,Imported through browser bulk CSV coverage row.,social,independent,2027-09-01,,false,,,,none,,,,,,independent-editor,unverified,',
      ',Bulk CSV social beta,Second imported through browser bulk CSV coverage.,social,independent,2027-09-02,,false,,,,none,,,,,,independent-editor,verified,',
    ].join('\n');

    await page.locator('#csv-import-file').setInputFiles({
      name: 'bulk-import.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv, 'utf8'),
    });
    await expect(page.locator('#csv-import-preview')).toBeVisible();
    await expect(page.locator('#csv-import-table')).toContainText('Bulk CSV social alpha');
    await expect(page.locator('#csv-import-table')).toContainText(/unverified|verified/i);

    await page.locator('#csv-import-confirm').click();
    await expect(page.locator('#bulk-status')).toContainText(/succeeded/i, { timeout: 20_000 });

    const afterImport = await getDocs(collection(db, 'calendarEvents'));
    const imported = afterImport.docs.filter((row) => String(row.data().title).startsWith('Bulk CSV social'));
    expect(imported.length).toBe(2);
    expect(imported.every((row) => row.data().status === 'draft')).toBe(true);
    expect(imported.every((row) => row.data().verificationStatus === 'unverified')).toBe(true);

    const exportDownload = page.waitForEvent('download');
    await page.locator('#csv-export').click();
    const exported = await exportDownload;
    expect(exported.suggestedFilename()).toMatch(/export\.csv$/i);

    for (const row of imported) {
      await page.locator(`[data-bulk-id="${row.id}"]`).check();
    }
    await page.locator('#bulk-publish').click();
    await expect(page.locator('#bulk-status')).toContainText(/Bulk publish/i, { timeout: 20_000 });

    const published = await getDocs(collection(db, 'calendarEvents'));
    const publishedImported = published.docs.filter((row) =>
      String(row.data().title).startsWith('Bulk CSV social'),
    );
    expect(publishedImported.every((row) => row.data().status === 'published')).toBe(true);

    await page.locator('#ev-new').click();
    await page.locator('#ev-title').fill('Concurrent lock event title');
    await page.locator('#ev-description').fill('Used to ensure save and publish cannot race.');
    await page.locator('#ev-category').selectOption('social');
    await page.locator('#ev-origin').selectOption('independent');
    await page.locator('#ev-startDate').fill('2027-09-10');
    await page.locator('#ev-status').selectOption('draft');
    await page.locator('#ev-verification').selectOption('unverified');

    // Hold Save in flight, attempt Publish against the shared lock, then release.
    await page.evaluate(() => {
      const target = window as Window & {
        __1907TestHoldAdminMutation?: Promise<void>;
        __1907TestReleaseAdminMutation?: () => void;
      };
      target.__1907TestHoldAdminMutation = new Promise<void>((resolve) => {
        target.__1907TestReleaseAdminMutation = resolve;
      });
    });
    const saveFinished = page.locator('#ev-save').click();
    await expect(page.locator('#ev-save')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#ev-publish')).toBeDisabled();
    await page.locator('#ev-publish').click({ force: true });
    await page.evaluate(() => {
      const target = window as Window & {
        __1907TestHoldAdminMutation?: Promise<void>;
        __1907TestReleaseAdminMutation?: () => void;
      };
      target.__1907TestReleaseAdminMutation?.();
      delete target.__1907TestHoldAdminMutation;
      delete target.__1907TestReleaseAdminMutation;
    });
    await saveFinished;
    await expect(page.locator('#calendar-admin-status')).toContainText('Saved', { timeout: 15_000 });
    await expect(page.locator('#ev-save')).toHaveAttribute('aria-busy', 'false');

    const concurrent = await getDocs(collection(db, 'calendarEvents'));
    const concurrentMatches = concurrent.docs.filter(
      (row) => row.data().title === 'Concurrent lock event title',
    );
    expect(concurrentMatches).toHaveLength(1);
    expect(concurrentMatches[0]?.data().status).toBe('draft');
    const concurrentId = concurrentMatches[0]!.id;

    // Failed event switch keeps the current selection and dirty form values.
    await page.locator(`[data-event-id="${concurrentId}"]`).click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Editing', { timeout: 15_000 });
    await page.locator('#ev-title').fill('Concurrent lock event title (dirty)');
    await deleteDocViaEmulator('calendarEvents', concurrentId);
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator(`[data-event-id="${concurrentId}"]`).click();
    await expect(page.locator('#calendar-admin-status')).toContainText(/not found|unchanged/i, {
      timeout: 15_000,
    });
    await expect(page.locator('#ev-title')).toHaveValue('Concurrent lock event title (dirty)');
  });

  test('stale editor blocks Save/Publish until the selected event is reloaded', async ({ page }) => {
    const email = `stale-publisher-${Date.now()}@example.com`;
    await signInAs(page, email, 'Stale Publisher');
    await waitForRole(page, 'member');
    const userCred = await emulatorSignIn(email, 'Stale Publisher');
    await setRoleViaEmulator(userCred.user.uid, 'event-publisher');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });

    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();
    await page.locator('#ev-new').click();
    await page.locator('#ev-title').fill('Stale editor guard event');
    await page.locator('#ev-description').fill('Coverage for declined bulk reload protection.');
    await page.locator('#ev-category').selectOption('social');
    await page.locator('#ev-origin').selectOption('independent');
    await page.locator('#ev-startDate').fill('2027-10-01');
    await page.locator('#ev-status').selectOption('draft');
    await page.locator('#ev-verification').selectOption('unverified');
    await page.locator('#ev-save').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Saved', { timeout: 15_000 });

    const events = await getDocs(collection(db, 'calendarEvents'));
    const saved = events.docs.find((row) => row.data().title === 'Stale editor guard event');
    expect(saved).toBeTruthy();
    const eventId = saved!.id;

    await page.locator('#ev-title').fill('Stale editor guard event (local edit)');
    await page.locator(`[data-bulk-id="${eventId}"]`).check();
    const bulkDialogs = (dialog: { message: () => string; accept: () => Promise<void>; dismiss: () => Promise<void> }) => {
      const message = dialog.message();
      if (/Continue archive/i.test(message)) void dialog.accept();
      else if (/Reload the editor/i.test(message)) void dialog.dismiss();
      else void dialog.dismiss();
    };
    page.on('dialog', bulkDialogs);
    await page.locator('#bulk-archive').click();
    await expect(page.locator('#bulk-status')).toContainText(/Bulk archive/i, { timeout: 20_000 });
    await expect(page.locator('#calendar-admin-status')).toContainText(/Save and Publish stay blocked/i, {
      timeout: 15_000,
    });
    page.off('dialog', bulkDialogs);
    await expect(page.locator('#ev-title')).toHaveValue('Stale editor guard event (local edit)');

    await page.locator('#ev-save').click();
    await expect(page.locator('#calendar-admin-status')).toContainText(/Save and Publish stay blocked/i);
    await page.locator('#ev-publish').click();
    await expect(page.locator('#calendar-admin-status')).toContainText(/Save and Publish stay blocked/i);

    const afterBlocked = await getDoc(doc(db, 'calendarEvents', eventId));
    expect(afterBlocked.data()?.status).toBe('archived');
    expect(afterBlocked.data()?.title).toBe('Stale editor guard event');

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator(`[data-event-id="${eventId}"]`).click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Editing', { timeout: 15_000 });
    await expect(page.locator('#ev-title')).toHaveValue('Stale editor guard event');
    await expect(page.locator('#ev-status')).toHaveValue('archived');
  });

  test('authentication recovery after persistence failure', async ({ page }) => {
    await page.goto('/account/');
    await page.waitForFunction(() => Boolean(window.__1907TestAuth));
    // __1907TestAuth is installed at module load. Wait for the first bootstrap to
    // reach a terminal status so arming the one-shot persistence failure cannot be
    // consumed (or overwritten) by still-running initial startup work.
    await page.waitForFunction(() => {
      const status = window.__1907AuthSession?.status;
      return status === 'ready' || status === 'error';
    });

    await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      api.armAuthPersistenceFailureForTests();
      await api.retryAuthInitialization();
    });

    await page.waitForFunction(
      () =>
        window.__1907AuthSession?.status === 'error' &&
        Boolean(window.__1907AuthSession?.error?.includes('Simulated Auth persistence failure')),
      null,
      { timeout: 15_000 },
    );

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

  test('a member stays signed in when leaving pages while authentication is still starting', async ({ page }) => {
    test.setTimeout(120_000);
    await signInAs(page, `quick-nav-${Date.now()}@example.com`, 'Quick Navigator');
    await waitForRole(page, 'member');

    // Each delay leaves the committee page at a different point of authentication startup.
    for (let delay = 0; delay <= 280; delay += 7) {
      await page.goto('/get-involved/committees/activities/', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(delay);
      await page.goto('/volunteer/', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => {
        const session = window.__1907AuthSession;
        return Boolean(session?.configured) && (session?.status === 'ready' || session?.status === 'error');
      });
      expect(await page.evaluate(() => window.__1907AuthSession?.signedIn), `left after ${delay} ms`).toBe(true);
    }
  });

  test('install banner dismiss and appinstalled lifecycle', async ({ page }) => {
    await page.addInitScript(() => {
      try {
        localStorage.removeItem('1907-install-banner-dismissed');
      } catch {
        // ignore
      }
      Object.defineProperty(window.navigator, 'userAgent', {
        configurable: true,
        get: () => 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
      });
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

    // Desktop, iPhone and other pages never get the automatic banner, even if a prompt event is dispatched.
    await page.goto('/calendar/');
    await expect(page.locator('#install-banner')).toHaveCount(0);
    await page.goto('/install/');
    await expect(page.getByRole('heading', { name: 'iPhone and iPad' })).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'Tap Add to Home Screen, then Add.' })).toBeVisible();
  });

  test('install banner stays hidden on desktop and iPhone', async ({ page }) => {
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
    await expect(page.locator('#install-banner')).toBeHidden();

    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, 'userAgent', {
        configurable: true,
        get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      });
    });
    await page.goto('/');
    await expect(page.locator('#install-banner')).toBeHidden();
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
