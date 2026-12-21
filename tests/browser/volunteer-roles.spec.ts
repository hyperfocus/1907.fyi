import { expect, test, type Browser, type Page } from '@playwright/test';
import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

/**
 * Milestone 2A acceptance, with fictional emulator data only: an organizer builds a kitchen
 * opportunity with several roles and a sponsoring committee, members find it from the committee
 * page, sign up for a role, see it in My commitments and cancel, and the organizer sees which roles
 * still need volunteers. Records saved before roles existed keep working.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const SPONSOR = 'activities';

let app: FirebaseApp;
let auth: Auth;

function documentUrl(docPath: string): string {
  const [host, port] = FIRESTORE_HOST.split(':');
  return `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
}

function encode(value: unknown): Record<string, unknown> {
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return { integerValue: String(value) };
  if (value === null) return { nullValue: null };
  if (typeof value === 'object' && value && 'timestampValue' in value) return value as Record<string, unknown>;
  if (typeof value === 'object' && value) {
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, child]) => [key, encode(child)])) } };
  }
  return { stringValue: String(value) };
}

function decode(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if ('stringValue' in record) return record.stringValue;
  if ('integerValue' in record) return Number(record.integerValue);
  if ('booleanValue' in record) return record.booleanValue;
  if ('nullValue' in record) return null;
  if ('timestampValue' in record) return record.timestampValue;
  if ('mapValue' in record) {
    const fields = (record.mapValue as { fields?: Record<string, unknown> }).fields ?? {};
    return Object.fromEntries(Object.entries(fields).map(([key, child]) => [key, decode(child)]));
  }
  return value;
}

async function patchDocument(docPath: string, fields: Record<string, unknown>) {
  const response = await fetch(documentUrl(docPath), {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encode(value)])) }),
  });
  if (!response.ok) throw new Error(`Failed to patch ${docPath}: ${response.status} ${await response.text()}`);
}

async function getDocument(docPath: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(documentUrl(docPath), { headers: { Authorization: 'Bearer owner' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Failed to get ${docPath}: ${response.status}`);
  const payload = (await response.json()) as { fields?: Record<string, unknown> };
  return Object.fromEntries(Object.entries(payload.fields ?? {}).map(([key, value]) => [key, decode(value)]));
}

async function signInAs(page: Page, email: string, displayName: string) {
  await page.goto('/account/');
  await page.waitForFunction(() => Boolean(window.__1907TestAuth));
  await page.waitForFunction(() => {
    const status = window.__1907AuthSession?.status;
    return status === 'ready' || status === 'error';
  });
  await page.evaluate(
    async ({ em, name }) => {
      await window.__1907TestAuth!.signInWithEmulatorGoogle(em, name);
    },
    { em: email, name: displayName },
  );
  await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();
}

async function uidFor(email: string, displayName: string): Promise<string> {
  const credential = GoogleAuthProvider.credential(
    JSON.stringify({ sub: email.replace(/[^a-zA-Z0-9]/g, '_'), email, email_verified: true, name: displayName }),
  );
  return (await signInWithCredential(auth, credential)).user.uid;
}

async function signInWithRole(page: Page, email: string, displayName: string, role: string) {
  await signInAs(page, email, displayName);
  const uid = await uidFor(email, displayName);
  const response = await fetch(`${documentUrl(`users/${uid}`)}?updateMask.fieldPaths=role&updateMask.fieldPaths=updatedAt`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { role: { stringValue: role }, updatedAt: { timestampValue: new Date().toISOString() } } }),
  });
  if (!response.ok) throw new Error(`Failed to set role: ${response.status}`);
  await page.evaluate(async () => {
    await window.__1907TestAuth?.refreshAuthProfile();
  });
  await page.waitForFunction((expected) => window.__1907AuthSession?.role === expected, role, { timeout: 15_000 });
  return uid;
}

async function memberPage(browser: Browser, email: string, name: string, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  await signInAs(page, email, name);
  return page;
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function openAdmin(page: Page) {
  await page.goto('/admin/volunteers/');
  await expect(page.locator('#volunteer-admin-status')).toContainText('Ready', { timeout: 15_000 });
}

async function selectInAdmin(page: Page, id: string) {
  await page.locator(`[data-opportunity-id="${id}"]`).click();
  await expect(page.locator('#vo-id')).toHaveValue(id, { timeout: 15_000 });
}

test.describe('volunteer roles and committee sponsors (2A)', () => {
  test.beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error('Browser tests require Auth and Firestore emulator hosts.');
    }
    expect(process.env.PUBLIC_FIREBASE_PROJECT_ID).toBe(BROWSER_EMULATOR_PROJECT_ID);
    for (const existing of getApps()) void deleteApp(existing);
    app = initializeApp({ apiKey: 'demo-browser-test-api-key', projectId: PROJECT_ID, appId: '1:1234567890:web:roles' });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    await deleteApp(app);
  });

  test('organizer builds a kitchen opportunity with roles; members sign up by role, cancel, and organizers see staffing', async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const title = `Fish fry kitchen ${stamp}`;
    page.on('dialog', (dialog) => void dialog.accept());
    await signInWithRole(page, `organizer-roles-${stamp}@example.com`, 'Organizer Roles', 'volunteer-organizer');
    await openAdmin(page);

    await page.locator('#vo-title').fill(title);
    await page.locator('#vo-description').fill('Fictional example: cook, prep, serve and clean up for the Friday fish fry.');
    await page.locator('#vo-origin').selectOption('independent');
    await page.locator('#vo-startDate').fill('2027-09-10');
    await page.locator('#vo-location').fill('Lodge kitchen');
    await page.locator('#vo-groupId').selectOption(SPONSOR);
    await page.locator('#vo-serviceScope').selectOption('lodge');
    await page.locator('#vo-tasks').fill('Fry fish, prepare sides, serve plates and clean the kitchen.');
    await page.locator('#vo-dress').fill('Closed-toe shoes.');

    const rows = page.locator('[data-role-row]');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator('[data-role-remove]')).toBeDisabled();
    const roles: Array<[string, string]> = [
      ['Cook', '1'],
      ['Prep', '2'],
      ['Server', '2'],
      ['Cleanup', '1'],
    ];
    for (const [index, [name, capacity]] of roles.entries()) {
      if (index > 0) await page.locator('#vo-add-role').click();
      await rows.nth(index).locator('[data-role-name]').fill(name);
      await rows.nth(index).locator('[data-role-capacity]').fill(capacity);
    }
    await expect(page.locator('#vo-volunteersRequested')).toHaveValue('6');

    await page.locator('#vo-publish').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText(`Published “${title}”`, { timeout: 15_000 });
    const opportunityId = await page.locator('#vo-id').inputValue();
    expect(opportunityId).not.toBe('');

    const staffing = page.locator('#volunteer-staffing [data-staffing]');
    await expect(staffing).toHaveAttribute('data-staffing-needed', '6');
    await expect(staffing).toHaveAttribute('data-staffing-remaining', '6');
    await expect(page.locator('[data-staffing-role]')).toHaveCount(4);
    await expect(page.locator('[data-staffing-role="cook"]')).toHaveAttribute('data-role-state', 'understaffed');

    // Members find it through the sponsoring committee's profile.
    const memberA = await memberPage(browser, `member-a-roles-${stamp}@example.com`, 'Member A');
    await memberA.goto(`/get-involved/committees/${SPONSOR}/`);
    const listed = memberA.locator(`[data-group-volunteer="${opportunityId}"]`);
    await expect(listed).toContainText(title, { timeout: 15_000 });
    await expect(listed.locator('[data-role="cook"]')).toContainText('1 of 1 place left');
    await listed.getByRole('link', { name: title }).click();

    await expect(memberA.locator('[data-opp-title]')).toHaveText(title, { timeout: 15_000 });
    await expect(memberA.locator('[data-opp-sponsor-link]')).toHaveAttribute('href', `/get-involved/committees/${SPONSOR}/`);
    await expect(memberA.locator('[data-opp-scope]')).toHaveText('Lodge work');
    await expect(memberA.locator('[data-opp-detail="tasks"]')).toContainText('Fry fish');
    await expect(memberA.locator('[data-opp-detail="dress"]')).toContainText('Closed-toe shoes.');
    await expect(memberA.locator('[data-opp-roles] [data-role]')).toHaveCount(4);

    await expect(memberA.locator('[data-opp-reg-message]')).toHaveText(
      'You are not signed up yet. Choose a role, then select Volunteer.',
    );
    await expect(memberA.locator('[data-opp-role-choice]')).toBeVisible();
    await memberA.locator('[data-opp-volunteer]').click();
    await expect(memberA.locator('[data-opp-reg-message]')).toHaveText('Choose a role first.');
    await memberA.locator('[data-opp-role-option="cook"]').check();
    await memberA.locator('[data-opp-volunteer]').click();
    await expect(memberA.locator('[data-opp-reg-message]')).toContainText("You're signed up as Cook", { timeout: 15_000 });
    await expect(memberA.locator('[data-opp-roles] [data-role="cook"]')).toContainText('Full');

    await memberA.goto('/volunteer/mine/');
    await expect(memberA.locator(`[data-mine-item="${opportunityId}"] [data-mine-role]`)).toHaveText('Role: Cook', {
      timeout: 15_000,
    });

    // A full role is shown as full and cannot be chosen; other roles stay open.
    const memberB = await memberPage(browser, `member-b-roles-${stamp}@example.com`, 'Member B', { width: 390, height: 844 });
    await memberB.goto(`/volunteer/opportunity/?id=${encodeURIComponent(opportunityId)}`);
    await expect(memberB.locator('[data-opp-role-option="cook"]')).toBeDisabled({ timeout: 15_000 });
    await expect(memberB.locator('[data-opp-role-choice]')).toContainText('Full');
    await expect(memberB.locator('[data-opp-role-option="server"]')).toBeEnabled();
    await expectNoHorizontalOverflow(memberB);

    // The organizer sees which positions still need people, without exposing names publicly.
    await openAdmin(page);
    await selectInAdmin(page, opportunityId);
    await expect(page.locator('[data-staffing-role="cook"]')).toHaveAttribute('data-role-state', 'full');
    await expect(page.locator('[data-staffing-role="server"]')).toHaveAttribute('data-role-state', 'understaffed');
    await expect(page.locator('#volunteer-staffing [data-staffing]')).toHaveAttribute('data-staffing-remaining', '5');
    await expect(page.locator('#volunteer-roster-list')).toContainText('Member A');
    await expect(page.locator('#volunteer-roster-list')).toContainText('Cook');
    const cookRow = page.locator('[data-role-row][data-role-id="cook"]');
    await expect(cookRow.locator('[data-role-remove]')).toBeDisabled();
    await expect(cookRow.locator('[data-role-capacity]')).toHaveAttribute('min', '1');
    await page.goto('/volunteer/dashboard/');
    await expect(page.locator(`[data-dash-row="${opportunityId}"] [data-role="cook"]`)).toContainText('Full', {
      timeout: 15_000,
    });
    await expect(memberB.locator('body')).not.toContainText('Member A');

    // Cancelling releases the place for the next member.
    await memberA.locator(`[data-mine-cancel="${opportunityId}"]`).click();
    await expect(memberA.locator('[data-mine-list="cancelled"]')).toContainText(title, { timeout: 15_000 });
    await memberB.reload();
    await expect(memberB.locator('[data-opp-role-option="cook"]')).toBeEnabled({ timeout: 15_000 });
    await memberB.locator('[data-opp-role-option="cook"]').check();
    await memberB.locator('[data-opp-volunteer]').click();
    await expect(memberB.locator('[data-opp-reg-message]')).toContainText("You're signed up as Cook", { timeout: 15_000 });

    const stored = await getDocument(`volunteerOpportunities/${opportunityId}`);
    expect(stored?.roleConfirmed).toEqual({ cook: 1 });
    expect(stored?.confirmedCount).toBe(1);

    await memberA.context().close();
    await memberB.context().close();
  });

  test('two members racing for the last place in a role: exactly one is admitted', async ({ page, browser }) => {
    const stamp = Date.now();
    await signInWithRole(page, `organizer-race-${stamp}@example.com`, 'Organizer Race', 'volunteer-organizer');
    const opportunityId = await page.evaluate(async () => {
      const api = window.__1907TestAuth!;
      const uid = api.getAuthSession().user!.uid;
      const created = await api.createVolunteerOpportunity!(
        {
          title: 'Race for the grill',
          description: 'Fictional example: one grill cook and two servers.',
          kind: 'preparation',
          origin: 'independent',
          startDate: '2027-09-11',
          endDate: null,
          timeKnown: false,
          startTime: null,
          endTime: null,
          location: null,
          timezone: 'America/New_York',
          skills: null,
          volunteersRequested: 3,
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
          roles: [
            { name: 'Grill', capacity: 1 },
            { name: 'Server', capacity: 2 },
          ],
        },
        uid,
      );
      return created.id;
    });

    const one = await memberPage(browser, `racer-one-${stamp}@example.com`, 'Racer One');
    const two = await memberPage(browser, `racer-two-${stamp}@example.com`, 'Racer Two');
    const register = (target: Page, name: string, roleId: string) =>
      target.evaluate(
        async ({ id, displayName, role }) => {
          const api = window.__1907TestAuth!;
          return api.registerForOpportunity!(id, api.getAuthSession().user!.uid, displayName, role);
        },
        { id: opportunityId, displayName: name, role: roleId },
      );
    const results = await Promise.allSettled([register(one, 'Racer One', 'grill'), register(two, 'Racer Two', 'grill')]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    // Depending on timing the loser sees the role as full or the rules refuse its stale write.
    expect(String(rejected?.reason)).toMatch(/full|FirebaseError/i);

    const loser = results[0]!.status === 'rejected' ? one : two;
    await register(loser, 'Racer', 'server');
    const stored = await getDocument(`volunteerOpportunities/${opportunityId}`);
    expect(stored?.roleConfirmed).toEqual({ grill: 1, server: 1 });
    expect(stored?.confirmedCount).toBe(2);
    expect(stored?.status).toBe('open');

    await one.context().close();
    await two.context().close();
  });

  test('an opportunity saved before roles existed keeps working, and an organizer save keeps its volunteers', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const id = `legacy-${stamp}`;
    const at = { timestampValue: new Date().toISOString() };
    await patchDocument(`volunteerOpportunities/${id}`, {
      title: 'Legacy hall setup',
      description: 'Fictional example saved before roles existed.',
      kind: 'preparation',
      origin: 'independent',
      startDate: '2027-09-12',
      endDate: null,
      timeKnown: false,
      startTime: null,
      endTime: null,
      location: null,
      timezone: 'America/New_York',
      skills: null,
      volunteersRequested: 2,
      confirmedCount: 0,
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
      registrationClosesAt: { timestampValue: '2027-09-13T04:00:00Z' },
      hasRegistrationHistory: false,
      createdAt: at,
      updatedAt: at,
    });
    await patchDocument(`volunteerOpportunityPrivate/${id}`, {
      opportunityId: id,
      createdByUid: 'seed-organizer',
      updatedByUid: 'seed-organizer',
      lastAuditId: id,
      organizerContactLabel: null,
      createdAt: at,
      updatedAt: at,
    });

    const member = await memberPage(browser, `legacy-member-${stamp}@example.com`, 'Legacy Member');
    await member.goto(`/volunteer/opportunity/?id=${encodeURIComponent(id)}`);
    await expect(member.locator('[data-opp-volunteer]')).toBeVisible({ timeout: 15_000 });
    await expect(member.locator('[data-opp-role-choice]')).toBeHidden();
    await member.locator('[data-opp-volunteer]').click();
    await expect(member.locator('[data-opp-reg-message]')).toHaveText("You're signed up for this opportunity.", {
      timeout: 15_000,
    });
    const memberUid = await uidFor(`legacy-member-${stamp}@example.com`, 'Legacy Member');
    expect((await getDocument(`volunteerOpportunities/${id}/registrations/${memberUid}`))?.roleId).toBeNull();
    expect((await getDocument(`volunteerOpportunities/${id}`))?.roles).toBeUndefined();

    page.on('dialog', (dialog) => void dialog.accept());
    await signInWithRole(page, `legacy-organizer-${stamp}@example.com`, 'Legacy Organizer', 'volunteer-organizer');
    await openAdmin(page);
    await selectInAdmin(page, id);
    await expect(page.locator('[data-role-row]')).toHaveCount(1);
    await expect(page.locator('[data-role-row] [data-role-name]')).toHaveValue('General volunteer');
    await page.locator('[data-role-row] [data-role-capacity]').fill('3');
    await page.locator('#vo-save').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText('Saved changes', { timeout: 15_000 });
    const converted = await getDocument(`volunteerOpportunities/${id}`);
    expect(converted?.roles).toMatchObject({ general: { name: 'General volunteer', capacity: 3 } });
    expect(converted?.roleConfirmed).toEqual({ general: 1 });
    expect(converted?.confirmedCount).toBe(1);

    await member.goto('/volunteer/mine/');
    await member.locator(`[data-mine-cancel="${id}"]`).click();
    await expect(member.locator('[data-mine-list="cancelled"]')).toContainText('Legacy hall setup', { timeout: 15_000 });
    const released = await getDocument(`volunteerOpportunities/${id}`);
    expect(released?.roleConfirmed).toEqual({});
    expect(released?.confirmedCount).toBe(0);
    await member.context().close();
  });

  test('a committee coordinator gets no volunteer management', async ({ page }) => {
    const stamp = Date.now();
    const email = `coordinator-roles-${stamp}@example.com`;
    await signInAs(page, email, 'Coordinator');
    const uid = await uidFor(email, 'Coordinator');
    await patchDocument(`organizationGrants/${uid}__${SPONSOR}`, {
      uid,
      groupId: SPONSOR,
      capabilities: ['review-interest'],
      status: 'active',
      expiresAt: { timestampValue: new Date(Date.now() + 30 * 86_400_000).toISOString() },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_seed_grant',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await page.goto('/admin/volunteers/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 15_000 });
    await page.goto('/volunteer/dashboard/');
    await expect(page.locator('[data-dash-denied]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-dash-ready]')).toBeHidden();
  });
});
