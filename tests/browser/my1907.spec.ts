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
  serverTimestamp,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';
import { SAVED_ITEM_PAGE_SIZE } from '../../src/lib/saved/types';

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
    await expect(page.locator('[data-my1907-actions] a[href="/get-involved/committees/"]')).toBeVisible();
    await expect(page.locator('[data-my1907-actions] a[href="/admin/"]')).toHaveCount(0);
    await expect(page.locator('[data-my1907-role-tools]')).toBeHidden();

    // Quick access sits right under the greeting, before commitments and committees.
    const order = await page.evaluate(() =>
      ['#my1907-greeting', '[data-my1907-actions]', '#my1907-commitments-title', '#my1907-events-title'].map(
        (selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1,
      ),
    );
    expect(order.every((top) => top >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    await expect(page.locator('[data-volunteer-hours-action]')).toHaveCount(0);

    const cred = await emulatorSignIn('my1907-member@example.com', 'Alex Member');
    await setRoleViaEmulator(cred.user.uid, 'event-publisher');
    await waitForRole(page, 'event-publisher');
    await expect(page.locator('[data-my1907-role-actions] a[href="/admin/calendar/"]')).toBeVisible();
    await expect(page.locator('[data-my1907-role-tools]')).toBeVisible();

    await setRoleViaEmulator(cred.user.uid, 'volunteer-organizer');
    await waitForRole(page, 'volunteer-organizer');
    await expect(page.locator('[data-my1907-role-actions] a[href="/admin/volunteers/"]')).toBeVisible();
    await expect(page.locator('[data-my1907-role-actions] a[href="/volunteer/dashboard/"]')).toBeVisible();
    await expect(page.locator('[data-my1907-member-actions] a[href="/volunteer/dashboard/"]')).toHaveCount(0);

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

  test('full bookmark refresh keeps existing saved rows and supports pagination', async ({ page }) => {
    const email = `my1907-pages-${Date.now()}@example.com`;
    await signInAs(page, email, 'Page Turner');
    await waitForRole(page, 'member');
    const cred = await emulatorSignIn(email, 'Page Turner');
    const uid = cred.user.uid;

    for (let i = 0; i < SAVED_ITEM_PAGE_SIZE + 1; i += 1) {
      const sourceId = `seed${String(i).padStart(3, '0')}`;
      await setDoc(doc(db, `users/${uid}/savedItems/article_${sourceId}`), {
        type: 'article',
        sourceId,
        savedAt: serverTimestamp(),
        occurrenceId: null,
      });
    }

    await page.goto('/about/privacy/');
    const save = page.locator('[data-save-control][data-save-source="privacy"]');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');
    await save.click();
    await expect(save).toHaveAttribute('aria-pressed', 'true');

    await page.goto('/account/');
    await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();
    await expect(page.locator('[data-my1907-saved-list] li')).toHaveCount(SAVED_ITEM_PAGE_SIZE);
    await expect(page.locator('[data-my1907-saved-more]')).toBeVisible();

    // Full refresh must re-resolve already-known ids instead of skipping them.
    await page.evaluate(() => {
      const uid = window.__1907TestAuth?.getAuthSession()?.user?.uid;
      document.dispatchEvent(new CustomEvent('1907:saved-items-changed', { detail: { uid } }));
    });
    // A full refresh resets the saved cursor while it loads. Wait for it to finish (status clears)
    // before using Load more, so the test does not click into an in-flight refresh.
    await expect(page.locator('[data-my1907-saved-status]')).toHaveText('');
    await expect(page.locator('[data-my1907-saved-list] li')).toHaveCount(SAVED_ITEM_PAGE_SIZE);
    await expect(page.locator('[data-my1907-saved-list] li[data-saved-id="article_privacy"]')).toBeVisible();

    await page.locator('[data-my1907-saved-more]').click();
    await expect(page.locator('[data-my1907-saved-list] li')).toHaveCount(SAVED_ITEM_PAGE_SIZE + 2);
  });

  test('removing a calendar bookmark clears the upcoming event saved indicator', async ({ page }) => {
    const email = `my1907-cal-${Date.now()}@example.com`;
    await signInAs(page, email, 'Cal Saver');
    await waitForRole(page, 'member');
    const cred = await emulatorSignIn(email, 'Cal Saver');
    await setRoleViaEmulator(cred.user.uid, 'event-publisher');
    await waitForRole(page, 'event-publisher');

    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();
    await page.locator('#ev-new').click();
    await page.locator('#ev-title').fill('My1907 bookmark social');
    await page.locator('#ev-description').fill('Recurring series for occurrence bookmarks.');
    await page.locator('#ev-category').selectOption('social');
    await page.locator('#ev-origin').selectOption('independent');
    await page.locator('#ev-startDate').fill('2027-04-06');
    await page.locator('#ev-repeats').selectOption('weekly');
    await page.locator('#ev-repeatUntil').fill('2027-04-20');
    await page.locator('#ev-timeKnown').check();
    await page.locator('#ev-startTime').fill('18:30');
    await page.locator('#ev-endTime').fill('20:00');
    await page.locator('#ev-status').selectOption('draft');
    await page.locator('#ev-verification').selectOption('unverified');
    await page.locator('#ev-save').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Saved', { timeout: 15_000 });

    const events = await getDocs(collection(db, 'calendarEvents'));
    const draft = events.docs.find((row) => row.data().title === 'My1907 bookmark social');
    expect(draft).toBeTruthy();
    const eventId = draft!.id;

    await page.locator(`[data-event-id="${eventId}"]`).click();
    await page.locator('#ev-sourceUrl').fill('https://example.com/my1907-social');
    await page.locator('#ev-sourceType').selectOption('independent-editor');
    await page.locator('#ev-verification').selectOption('needs-review');
    await page.locator('#ev-publish').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Published', { timeout: 15_000 });

    await page.goto(`/calendar/event/?id=${eventId}&date=2027-04-06`);
    const firstSave = page.locator('[data-save-control]');
    await expect(firstSave).toHaveAttribute('aria-label', 'Save for later');
    await firstSave.click();
    await expect(firstSave).toHaveAttribute('aria-pressed', 'true');

    await page.goto(`/calendar/event/?id=${eventId}&date=2027-04-13`);
    const nextSave = page.locator('[data-save-control]');
    await expect(nextSave).toHaveAttribute('aria-label', 'Save for later');
    await expect(nextSave).toHaveAttribute('aria-pressed', 'false');

    await page.goto('/account/');
    await expect(
      page.locator(
        `#main [data-my1907-events-list] li[data-event-id="${eventId}"][data-occurrence-date="2027-04-06"]`,
      ),
    ).toHaveAttribute('data-event-saved', 'true');
    await expect(
      page.locator(
        `#main [data-my1907-events-list] li[data-event-id="${eventId}"][data-occurrence-date="2027-04-13"]`,
      ),
    ).not.toHaveAttribute('data-event-saved', 'true');

    const savedRow = page.locator(`[data-my1907-saved-list] li[data-saved-id="calendar_${eventId}_2027-04-06"]`);
    await expect(savedRow).toBeVisible();
    await savedRow.locator('[data-my1907-saved-remove]').click();
    await expect(savedRow).toHaveCount(0);
    await expect(
      page.locator(`#main [data-my1907-events-list] li[data-event-id="${eventId}"][data-occurrence-date="2027-04-06"][data-event-saved="true"]`),
    ).toHaveCount(0);
  });

  test('exception dates make a saved occurrence unavailable but removable', async ({ page }) => {
    const email = `my1907-exception-${Date.now()}@example.com`;
    await signInAs(page, email, 'Exception Case');
    await waitForRole(page, 'member');
    const cred = await emulatorSignIn(email, 'Exception Case');
    await setRoleViaEmulator(cred.user.uid, 'event-publisher');
    await waitForRole(page, 'event-publisher');

    await page.goto('/admin/calendar/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible();
    await page.locator('#ev-new').click();
    await page.locator('#ev-title').fill('My1907 exception series');
    await page.locator('#ev-description').fill('Series with an exception date.');
    await page.locator('#ev-category').selectOption('social');
    await page.locator('#ev-origin').selectOption('independent');
    await page.locator('#ev-startDate').fill('2027-05-04');
    await page.locator('#ev-repeats').selectOption('weekly');
    await page.locator('#ev-repeatUntil').fill('2027-05-18');
    await page.locator('#ev-status').selectOption('draft');
    await page.locator('#ev-verification').selectOption('unverified');
    await page.locator('#ev-save').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Saved', { timeout: 15_000 });

    const events = await getDocs(collection(db, 'calendarEvents'));
    const draft = events.docs.find((row) => row.data().title === 'My1907 exception series');
    const eventId = draft!.id;
    await page.locator(`[data-event-id="${eventId}"]`).click();
    await page.locator('#ev-sourceUrl').fill('https://example.com/my1907-exception');
    await page.locator('#ev-sourceType').selectOption('independent-editor');
    await page.locator('#ev-verification').selectOption('needs-review');
    await page.locator('#ev-publish').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Published', { timeout: 15_000 });

    await page.goto(`/calendar/event/?id=${eventId}&date=2027-05-11`);
    const save = page.locator('[data-save-control]');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');
    await save.click();
    await expect(save).toHaveAttribute('aria-pressed', 'true');

    await page.goto('/admin/calendar/');
    await page.locator(`[data-event-id="${eventId}"]`).click();
    await page.locator('#ev-exceptions').fill('2027-05-11');
    await page.locator('#ev-save').click();
    await expect(page.locator('#calendar-admin-status')).toContainText('Saved', { timeout: 15_000 });

    await page.goto('/account/');
    const row = page.locator(`[data-my1907-saved-list] li[data-saved-id="calendar_${eventId}_2027-05-11"]`);
    await expect(row).toContainText(/no longer on the schedule|Unavailable|exception/i);
    await row.locator('[data-my1907-saved-remove]').click();
    await expect(row).toHaveCount(0);
  });

  test('ignores delayed bookmark reads after account switching', async ({ page }) => {
    await signInAs(page, 'my1907-race-a@example.com', 'Race Alpha');
    await waitForRole(page, 'member');
    await page.goto('/about/privacy/');
    const save = page.locator('[data-save-control]');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');

    await page.evaluate(() => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      let release: (value: boolean) => void = () => undefined;
      const gate = new Promise<boolean>((resolve) => {
        release = resolve;
      });
      let calls = 0;
      api.isItemSaved = async () => {
        calls += 1;
        // First call is the delayed read for account A; later calls belong to account B.
        if (calls === 1) return gate;
        return false;
      };
      (window as unknown as { __1907ReleaseSavedRead?: (value: boolean) => void }).__1907ReleaseSavedRead =
        release;
      document.dispatchEvent(new CustomEvent('1907:saved-controls-refresh'));
    });

    await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.signOutCurrentUser();
      await api.signInWithEmulatorGoogle('my1907-race-b@example.com', 'Race Beta');
      // Drop the delayed-read hook so only the stale in-flight call can resolve.
      delete api.isItemSaved;
    });
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'member');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');
    await expect(save).toHaveAttribute('aria-pressed', 'false');

    await page.evaluate(() => {
      (window as unknown as { __1907ReleaseSavedRead?: (value: boolean) => void }).__1907ReleaseSavedRead?.(
        true,
      );
    });
    await expect.poll(async () => save.getAttribute('aria-pressed')).toBe('false');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');
  });

  test('partial events failure leaves other dashboard sections usable', async ({ page }) => {
    await signInAs(page, 'my1907-partial@example.com', 'Partial Load');
    await waitForRole(page, 'member');
    await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();
    await expect(page.locator('#my1907-commitments-title')).toBeVisible();
    // The boot events load shares the auth generation with the reload below. If it were still in flight, it
    // could finish last and clear the outage message. Wait until it has painted a list or the empty state.
    await page.waitForFunction(() => {
      const status = document.querySelector('[data-my1907-events-status]');
      const list = document.querySelector('[data-my1907-events-list]');
      const empty = document.querySelector<HTMLElement>('[data-my1907-events-empty]');
      return status?.textContent === '' && ((list?.children.length ?? 0) > 0 || empty?.hidden === false);
    });

    await page.evaluate(() => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      api.listPublicCalendarEvents = async () => {
        throw new Error('Simulated events outage');
      };
      const uid = api.getAuthSession()?.user?.uid;
      document.dispatchEvent(new CustomEvent('1907:saved-items-changed', { detail: { uid } }));
    });

    await expect(page.locator('[data-my1907-events-status]')).toContainText(/Could not load events/i);
    await expect(page.locator('#my1907-commitments-title')).toBeVisible();
    await expect(page.locator('#my1907-saved-title')).toBeVisible();
    await expect(page.locator('[data-my1907-actions] a[href="/calendar/"]')).toBeVisible();
  });

  test('account switch during a pending bookmark write leaves the new account control usable', async ({
    page,
  }) => {
    await signInAs(page, 'my1907-write-a@example.com', 'Write Alpha');
    await waitForRole(page, 'member');
    await page.goto('/about/privacy/');
    const save = page.locator('[data-save-control][data-save-source="privacy"]');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');

    await page.evaluate(() => {
      const api = window.__1907TestAuth as
        | (NonNullable<Window['__1907TestAuth']> & {
            saveItem?: (input: {
              uid: string;
              type: string;
              sourceId: string;
              occurrenceId?: string | null;
            }) => Promise<unknown>;
          })
        | undefined;
      if (!api) throw new Error('__1907TestAuth missing');
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      api.saveItem = async () => {
        await gate;
        return {
          id: 'article_privacy',
          type: 'article',
          sourceId: 'privacy',
          savedAt: null,
          occurrenceId: null,
        };
      };
      (window as unknown as { __1907ReleaseSavedWrite?: () => void }).__1907ReleaseSavedWrite = release;
    });

    await save.click();
    await expect.poll(async () => save.isDisabled()).toBe(true);

    await page.evaluate(async () => {
      const api = window.__1907TestAuth as
        | (NonNullable<Window['__1907TestAuth']> & { saveItem?: unknown })
        | undefined;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.signOutCurrentUser();
      await api.signInWithEmulatorGoogle('my1907-write-b@example.com', 'Write Beta');
      delete api.saveItem;
    });
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'member');

    await expect(save).toBeEnabled();
    await expect(save).toHaveAttribute('aria-pressed', 'false');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');

    await page.evaluate(() => {
      (window as unknown as { __1907ReleaseSavedWrite?: () => void }).__1907ReleaseSavedWrite?.();
    });

    await expect(save).toBeEnabled();
    await save.click();
    await expect(save).toHaveAttribute('aria-pressed', 'true');
  });

  test('delayed bookmark read after a successful write keeps the saved state', async ({ page }) => {
    await signInAs(page, 'my1907-stale-read@example.com', 'Stale Reader');
    await waitForRole(page, 'member');
    await page.goto('/about/privacy/');
    const save = page.locator('[data-save-control][data-save-source="privacy"]');
    await expect(save).toHaveAttribute('aria-label', 'Save for later');

    await page.evaluate(() => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      let release: (value: boolean) => void = () => undefined;
      const gate = new Promise<boolean>((resolve) => {
        release = resolve;
      });
      let calls = 0;
      api.isItemSaved = async () => {
        calls += 1;
        if (calls === 1) return gate;
        return true;
      };
      (window as unknown as { __1907ReleaseSavedRead?: (value: boolean) => void }).__1907ReleaseSavedRead =
        release;
      document.dispatchEvent(new CustomEvent('1907:saved-controls-refresh'));
    });

    await save.click();
    await expect(save).toHaveAttribute('aria-pressed', 'true');

    await page.evaluate(() => {
      (window as unknown as { __1907ReleaseSavedRead?: (value: boolean) => void }).__1907ReleaseSavedRead?.(
        false,
      );
    });

    await expect.poll(async () => save.getAttribute('aria-pressed')).toBe('true');
    await expect(save).toHaveAttribute('aria-label', 'Remove from saved items');
  });
});
