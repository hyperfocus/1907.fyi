import { expect, test, type Page } from '@playwright/test';
import { initializeApp, getApps, deleteApp, type FirebaseApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  signInWithCredential,
  type Auth,
} from 'firebase/auth';
import { connectFirestoreEmulator, doc, getDoc, getFirestore, type Firestore } from 'firebase/firestore';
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

test.describe('volunteer opportunities and registration', () => {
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

  test('organizer publishes; concurrent final-seat registration admits exactly one member', async ({
    page,
    browser,
  }) => {
    void db;
    const stamp = Date.now();
    const organizerEmail = `organizer-${stamp}@example.com`;
    const memberEmail = `member-${stamp}@example.com`;
    const member2Email = `member2-${stamp}@example.com`;

    await signInAs(page, organizerEmail, 'Organizer One');
    const organizerCred = await emulatorSignIn(organizerEmail, 'Organizer One');
    await setRoleViaEmulator(organizerCred.user.uid, 'volunteer-organizer');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'volunteer-organizer', null, {
      timeout: 15_000,
    });

    const opportunityId = await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      const uid = api?.getAuthSession().user?.uid;
      if (!api?.createVolunteerOpportunity || !uid) throw new Error('volunteer create hook missing');
      const created = await api.createVolunteerOpportunity(
        {
          title: 'Final seat kitchen help',
          description: 'Need one member to finish table setup before dinner.',
          kind: 'preparation',
          origin: 'independent',
          startDate: '2027-06-01',
          endDate: null,
          timeKnown: true,
          startTime: '16:00',
          endTime: '18:00',
          location: 'Social Quarters',
          timezone: 'America/New_York',
          skills: null,
          volunteersRequested: 1,
          status: 'open',
          cancellationNotice: null,
          contactVisibility: 'none',
          contactLabel: null,
          demonstration: false,
          sourceUrl: null,
          sourceType: null,
          verificationStatus: 'unverified',
          verifiedDate: null,
          relatedCalendarEventId: null,
        },
        uid,
      );
      return created.id;
    });

    await page.goto(`/volunteer/opportunity/?id=${encodeURIComponent(opportunityId)}`);
    await expect(page.locator('[data-opp-title]')).toContainText('Final seat kitchen help', {
      timeout: 15_000,
    });

    const memberPage = await browser.newPage();
    await signInAs(memberPage, memberEmail, 'Member One');
    const member2Page = await browser.newPage();
    await signInAs(member2Page, member2Email, 'Member Two');

    const results = await Promise.allSettled([
      memberPage.evaluate(async (id) => {
        const api = window.__1907TestAuth;
        const uid = api?.getAuthSession().user?.uid;
        if (!api?.registerForOpportunity || !uid) throw new Error('register hook missing');
        return api.registerForOpportunity(id, uid, 'Member One', 'general');
      }, opportunityId),
      member2Page.evaluate(async (id) => {
        const api = window.__1907TestAuth;
        const uid = api?.getAuthSession().user?.uid;
        if (!api?.registerForOpportunity || !uid) throw new Error('register hook missing');
        return api.registerForOpportunity(id, uid, 'Member Two', 'general');
      }, opportunityId),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const opportunity = await page.evaluate(async (id) => {
      const api = window.__1907TestAuth;
      if (!api?.getVolunteerOpportunity) throw new Error('get hook missing');
      return api.getVolunteerOpportunity(id);
    }, opportunityId);

    expect(opportunity?.confirmedCount).toBe(1);
    expect(opportunity?.status).toBe('filled');

    const roster = await page.evaluate(async (id) => {
      const api = window.__1907TestAuth;
      if (!api?.listOpportunityRegistrations) throw new Error('roster hook missing');
      return api.listOpportunityRegistrations(id);
    }, opportunityId);
    expect(roster.filter((row) => row.status === 'confirmed')).toHaveLength(1);

    await memberPage.close();
    await member2Page.close();
  });

  test('event publishers cannot open volunteer administration', async ({ page }) => {
    const email = `publisher-vol-${Date.now()}@example.com`;
    await signInAs(page, email, 'Publisher');
    const cred = await emulatorSignIn(email, 'Publisher');
    await setRoleViaEmulator(cred.user.uid, 'event-publisher');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'event-publisher', null, {
      timeout: 15_000,
    });
    await page.goto('/admin/volunteers/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible();
    await page.goto('/volunteer/dashboard/');
    await expect(page.locator('[data-dash-denied]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-dash-denied] a[href="/volunteer/mine/"]')).toBeVisible();
    await expect(page.locator('[data-dash-rows] tr')).toHaveCount(0);
  });

  test('a member with no sign-ups sees next steps instead of empty lists', async ({ page }) => {
    await signInAs(page, `mine-empty-${Date.now()}@example.com`, 'Empty Member');
    await page.goto('/volunteer/mine/');
    const none = page.locator('[data-mine-none]');
    await expect(none).toBeVisible({ timeout: 15_000 });
    await expect(none.getByRole('link', { name: 'Find volunteer opportunities' })).toHaveAttribute('href', '/volunteer/');
    await expect(none.getByRole('link', { name: 'Browse committees' })).toHaveAttribute('href', '/get-involved/committees/');
    await expect(page.locator('[data-mine-section]').first()).toBeHidden();
    await expect(page.locator('[data-mine-back]')).toHaveAttribute('href', '/volunteer/');
    await expect(page.locator('[data-volunteer-hours-action]')).toHaveCount(0);
  });

  test('member confirm dialog decline writes nothing; accept registers, cancels, and re-registers', async ({
    page,
  }) => {
    const stamp = Date.now();
    const organizerEmail = `organizer-flow-${stamp}@example.com`;
    const memberEmail = `member-flow-${stamp}@example.com`;

    await signInAs(page, organizerEmail, 'Organizer Flow');
    const organizerCred = await emulatorSignIn(organizerEmail, 'Organizer Flow');
    await setRoleViaEmulator(organizerCred.user.uid, 'volunteer-organizer');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'volunteer-organizer', null, {
      timeout: 15_000,
    });

    const opportunityId = await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      const uid = api?.getAuthSession().user?.uid;
      if (!api?.createVolunteerOpportunity || !uid) throw new Error('volunteer create hook missing');
      const created = await api.createVolunteerOpportunity(
        {
          title: 'Confirm dialog kitchen help',
          description: 'Need members for table setup before dinner.',
          kind: 'preparation',
          origin: 'independent',
          startDate: '2027-07-01',
          endDate: null,
          timeKnown: true,
          startTime: '16:00',
          endTime: '18:00',
          location: 'Social Quarters',
          timezone: 'America/New_York',
          skills: null,
          volunteersRequested: 2,
          status: 'open',
          cancellationNotice: null,
          contactVisibility: 'none',
          contactLabel: null,
          demonstration: false,
          sourceUrl: null,
          sourceType: null,
          verificationStatus: 'unverified',
          verifiedDate: null,
          relatedCalendarEventId: null,
        },
        uid,
      );
      return created.id;
    });

    await page.evaluate(async () => {
      await window.__1907TestAuth?.signOutCurrentUser();
    });
    await signInAs(page, memberEmail, 'Member Flow');
    await page.goto(`/volunteer/opportunity/?id=${encodeURIComponent(opportunityId)}`);
    await expect(page.locator('[data-opp-title]')).toContainText('Confirm dialog kitchen help', {
      timeout: 15_000,
    });

    page.once('dialog', (dialog) => dialog.dismiss());
    await page.locator('[data-opp-volunteer]').click();
    await expect(page.locator('[data-opp-volunteer]')).toBeVisible();
    const declined = await page.evaluate(async (id) => {
      const api = window.__1907TestAuth;
      const uid = api?.getAuthSession().user?.uid;
      if (!api?.getMyRegistration || !uid) throw new Error('registration hook missing');
      return api.getMyRegistration(id, uid);
    }, opportunityId);
    expect(declined).toBeNull();

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('[data-opp-volunteer]').click();
    await expect(page.locator('[data-opp-reg-message]')).toContainText("You're signed up", {
      timeout: 15_000,
    });

    await page.goto('/volunteer/mine/');
    await expect(page.locator('[data-mine-item]')).toContainText('Confirm dialog kitchen help', {
      timeout: 15_000,
    });

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('[data-mine-cancel]').click();
    await expect(page.locator('[data-mine-list="cancelled"] [data-mine-item]')).toContainText(
      'Confirm dialog kitchen help',
      { timeout: 15_000 },
    );
    await expect(page.locator('[data-mine-list="cancelled"]')).toContainText('You cancelled this registration.');

    await page.goto(`/volunteer/opportunity/?id=${encodeURIComponent(opportunityId)}`);
    await expect(page.locator('[data-opp-volunteer]')).toBeVisible({ timeout: 15_000 });
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('[data-opp-volunteer]').click();
    await expect(page.locator('[data-opp-reg-message]')).toContainText("You're signed up", {
      timeout: 15_000,
    });
  });

  test('keeps committed registration UI when post-commit refresh read fails', async ({ page }) => {
    const stamp = Date.now();
    const organizerEmail = `organizer-refresh-${stamp}@example.com`;
    const memberEmail = `member-refresh-${stamp}@example.com`;

    await signInAs(page, organizerEmail, 'Organizer Refresh');
    const organizerCred = await emulatorSignIn(organizerEmail, 'Organizer Refresh');
    await setRoleViaEmulator(organizerCred.user.uid, 'volunteer-organizer');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'volunteer-organizer', null, {
      timeout: 15_000,
    });

    const opportunityId = await page.evaluate(async () => {
      const api = window.__1907TestAuth;
      const uid = api?.getAuthSession().user?.uid;
      if (!api?.createVolunteerOpportunity || !uid) throw new Error('volunteer create hook missing');
      const created = await api.createVolunteerOpportunity(
        {
          title: 'Refresh failure kitchen help',
          description: 'Confirm committed UI survives a failed registration re-read.',
          kind: 'preparation',
          origin: 'independent',
          startDate: '2027-08-01',
          endDate: null,
          timeKnown: true,
          startTime: '16:00',
          endTime: '18:00',
          location: 'Social Quarters',
          timezone: 'America/New_York',
          skills: null,
          volunteersRequested: 2,
          status: 'open',
          cancellationNotice: null,
          contactVisibility: 'none',
          contactLabel: null,
          demonstration: false,
          sourceUrl: null,
          sourceType: null,
          verificationStatus: 'unverified',
          verifiedDate: null,
          relatedCalendarEventId: null,
        },
        uid,
      );
      return created.id;
    });

    await page.evaluate(async () => {
      await window.__1907TestAuth?.signOutCurrentUser();
    });
    await signInAs(page, memberEmail, 'Member Refresh');
    await page.goto(`/volunteer/opportunity/?id=${encodeURIComponent(opportunityId)}`);
    await expect(page.locator('[data-opp-title]')).toContainText('Refresh failure kitchen help', {
      timeout: 15_000,
    });
    await expect(page.locator('[data-opp-volunteer]')).toBeVisible({ timeout: 15_000 });

    await page.evaluate(() => {
      const api = window.__1907TestAuth;
      if (!api?.getMyRegistration) throw new Error('getMyRegistration hook missing');
      api.getMyRegistration = async () => {
        throw new Error('forced registration refresh failure');
      };
    });

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('[data-opp-volunteer]').click();
    await expect(page.locator('[data-opp-reg-message]')).toContainText("You're signed up", {
      timeout: 15_000,
    });
    await expect(page.locator('[data-opp-reg-message]')).toContainText('could not refresh');
    await expect(page.locator('[data-opp-reg-message]')).toContainText('Do not volunteer again');
    await expect(page.locator('[data-opp-cancel-registration]')).toBeVisible();
    await expect(page.locator('[data-opp-volunteer]')).toBeHidden();

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('[data-opp-cancel-registration]').click();
    await expect(page.locator('[data-opp-reg-message]')).toContainText('cancelled', {
      timeout: 15_000,
    });
    await expect(page.locator('[data-opp-reg-message]')).toContainText('could not refresh');
    await expect(page.locator('[data-opp-reg-message]')).toContainText('Do not cancel again');

    const memberUid = await page.evaluate(() => window.__1907TestAuth?.getAuthSession().user?.uid ?? null);
    expect(memberUid).toBeTruthy();
    const stored = await getDoc(doc(db, 'volunteerOpportunities', opportunityId, 'registrations', memberUid!));
    expect(stored.data()?.status).toBe('cancelled');
  });
});
