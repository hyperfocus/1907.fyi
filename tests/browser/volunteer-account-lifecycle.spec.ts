import { expect, test, type Browser, type Page } from '@playwright/test';
import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

/**
 * Volunteer registration belongs to one account at a time, with fictional emulator data only. Reads,
 * sign-ups and cancellations are held after their server response (emulator-only delay points) while
 * the member signs out, switches account or loses authorization, then released. Nothing from the
 * earlier account may appear, notify or block the newer one, and a failed read is never shown as
 * “not signed up”.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';

type DelayPoint =
  | 'volunteer-load'
  | 'volunteer-register'
  | 'volunteer-cancel'
  | 'volunteer-mine'
  | 'volunteer-mine-cancel'
  | 'my1907-commitments'
  | 'my1907-cancel';

let app: FirebaseApp;
let auth: Auth;

function documentUrl(docPath: string): string {
  const [host, port] = FIRESTORE_HOST.split(':');
  return `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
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

async function getDocument(docPath: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(documentUrl(docPath), { headers: { Authorization: 'Bearer owner' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Failed to get ${docPath}: ${response.status}`);
  const payload = (await response.json()) as { fields?: Record<string, unknown> };
  return Object.fromEntries(Object.entries(payload.fields ?? {}).map(([key, value]) => [key, decode(value)]));
}

async function setRole(uid: string, role: string) {
  const response = await fetch(`${documentUrl(`users/${uid}`)}?updateMask.fieldPaths=role&updateMask.fieldPaths=updatedAt`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { role: { stringValue: role }, updatedAt: { timestampValue: new Date().toISOString() } } }),
  });
  if (!response.ok) throw new Error(`Failed to set role: ${response.status}`);
}

async function signInAs(page: Page, email: string, displayName: string) {
  await page.goto('/account/');
  await page.waitForFunction(() => Boolean(window.__1907TestAuth));
  await page.waitForFunction(() => {
    const status = window.__1907AuthSession?.status;
    return status === 'ready' || status === 'error';
  });
  await signInHere(page, email, displayName);
  await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();
}

async function signInHere(page: Page, email: string, displayName: string) {
  await page.evaluate(
    async ({ em, name }) => {
      await window.__1907TestAuth!.signInWithEmulatorGoogle(em, name);
    },
    { em: email, name: displayName },
  );
  await page.waitForFunction(() => window.__1907AuthSession?.status === 'ready' && window.__1907AuthSession.signedIn);
}

async function signOut(page: Page) {
  await page.evaluate(async () => {
    await window.__1907TestAuth!.signOutCurrentUser();
  });
}

async function uidFor(email: string, displayName: string): Promise<string> {
  const credential = GoogleAuthProvider.credential(
    JSON.stringify({ sub: email.replace(/[^a-zA-Z0-9]/g, '_'), email, email_verified: true, name: displayName }),
  );
  return (await signInWithCredential(auth, credential)).user.uid;
}

/** Breaks the signed-in account's profile, so the same account loses authorization. */
async function loseAuthorization(page: Page, uid: string) {
  await setRole(uid, 'not-a-role');
  await page.waitForFunction(() => window.__1907AuthSession?.status === 'error', undefined, { timeout: 15_000 });
}

async function restoreAuthorization(page: Page, uid: string) {
  await setRole(uid, 'member');
  await page.evaluate(async () => {
    await window.__1907TestAuth!.refreshAuthProfile();
  });
  await page.waitForFunction(() => window.__1907AuthSession?.status === 'ready', undefined, { timeout: 15_000 });
}

async function hold(page: Page, point: DelayPoint) {
  await page.waitForFunction(() => typeof window.__1907InterestDelay?.release === 'function');
  await page.evaluate((name) => {
    window.__1907InterestDelay!.hold[name] = true;
  }, point);
}

/** Holds (or fails) the first matching operation after the next navigation. */
async function holdOnLoad(page: Page, point: DelayPoint, options: { fail?: boolean } = {}) {
  await page.addInitScript(
    ({ name, fail }) => {
      (window as unknown as { __1907InterestDelay: unknown }).__1907InterestDelay = fail
        ? { hold: {}, fail: { [name]: true }, waiting: {} }
        : { hold: { [name]: true }, waiting: {} };
    },
    { name: point, fail: Boolean(options.fail) },
  );
}

async function waitHeld(page: Page, point: DelayPoint, count = 1) {
  await page.waitForFunction(
    ({ name, expected }) => (window.__1907InterestDelay?.waiting[name] ?? 0) >= expected,
    { name: point, expected: count },
    { timeout: 15_000 },
  );
}

/** New operations pass straight through; ones already held stay held until released. */
async function stopHolding(page: Page, point: DelayPoint) {
  await page.evaluate((name) => {
    window.__1907InterestDelay!.hold[name] = false;
  }, point);
}

async function release(page: Page, point: DelayPoint) {
  await page.evaluate((name) => window.__1907InterestDelay!.release(name), point);
}

/** Records every notice added from now on, including ones that have already faded. */
async function recordToasts(page: Page) {
  await page.evaluate(() => {
    const store = window as unknown as { __1907Toasts: string[]; __1907ToastObserver?: MutationObserver };
    store.__1907Toasts = [];
    store.__1907ToastObserver?.disconnect();
    store.__1907ToastObserver = new MutationObserver((changes) => {
      for (const change of changes) {
        for (const node of change.addedNodes) {
          if (node instanceof HTMLElement && node.classList.contains('app-toast')) {
            store.__1907Toasts.push(`${node.className}: ${node.textContent ?? ''}`);
          }
        }
      }
    });
    store.__1907ToastObserver.observe(document.body, { childList: true, subtree: true });
  });
}

/** Released work finishes in microtasks; one timer turn later, anything it would show is on the page. */
async function recordedToasts(page: Page): Promise<string[]> {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
  return page.evaluate(() => (window as unknown as { __1907Toasts?: string[] }).__1907Toasts ?? []);
}

type RoleInput = { name: string; capacity: number };

/** An organizer in its own browser context creates an open opportunity with these roles. */
async function createOpportunity(browser: Browser, stamp: number, title: string, roles: RoleInput[]): Promise<string> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const email = `lifecycle-organizer-${stamp}@example.com`;
  await signInAs(page, email, 'Lifecycle Organizer');
  await setRole(await uidFor(email, 'Lifecycle Organizer'), 'volunteer-organizer');
  await page.evaluate(async () => {
    await window.__1907TestAuth!.refreshAuthProfile();
  });
  await page.waitForFunction(() => window.__1907AuthSession?.role === 'volunteer-organizer', undefined, { timeout: 15_000 });
  const id = await page.evaluate(
    async ({ name, list }) => {
      const api = window.__1907TestAuth!;
      const created = await api.createVolunteerOpportunity!(
        {
          title: name,
          description: 'Fictional example used to test account changes.',
          kind: 'preparation',
          origin: 'independent',
          startDate: '2027-10-01',
          endDate: null,
          timeKnown: false,
          startTime: null,
          endTime: null,
          location: null,
          timezone: 'America/New_York',
          skills: null,
          volunteersRequested: list.reduce((sum, role) => sum + role.capacity, 0),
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
          roles: list,
        },
        api.getAuthSession().user!.uid,
      );
      return created.id;
    },
    { name: title, list: roles },
  );
  await context.close();
  return id;
}

/** Signs the current account up directly, so a page opened later has a registration to show. */
async function registerHere(page: Page, opportunityId: string, roleId: string) {
  await page.evaluate(
    async ({ id, role }) => {
      const api = window.__1907TestAuth!;
      await api.registerForOpportunity!(id, api.getAuthSession().user!.uid, 'Fictional Member', role);
    },
    { id: opportunityId, role: roleId },
  );
}

const opportunityHref = (id: string) => `/volunteer/opportunity/?id=${encodeURIComponent(id)}`;

test.describe('volunteer registration across account changes', () => {
  test.beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error('Browser tests require Auth and Firestore emulator hosts.');
    }
    expect(process.env.PUBLIC_FIREBASE_PROJECT_ID).toBe(BROWSER_EMULATOR_PROJECT_ID);
    for (const existing of getApps()) void deleteApp(existing);
    app = initializeApp({ apiKey: 'demo-browser-test-api-key', projectId: PROJECT_ID, appId: '1:1234567890:web:lifecycle' });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    await deleteApp(app);
  });

  test.beforeEach(({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());
  });

  test('a registration read still pending at sign-out or an account switch shows nothing for the earlier account', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const id = await createOpportunity(browser, stamp, `Pending read ${stamp}`, [
      { name: 'Cook', capacity: 2 },
      { name: 'Server', capacity: 2 },
    ]);
    const firstEmail = `lifecycle-read-a-${stamp}@example.com`;
    const secondEmail = `lifecycle-read-b-${stamp}@example.com`;
    const message = page.locator('[data-opp-reg-message]');
    await signInAs(page, firstEmail, 'Fictional Read A');
    await registerHere(page, id, 'cook');

    // Sign-out while account A's registration read is held.
    await holdOnLoad(page, 'volunteer-load');
    await page.goto(opportunityHref(id));
    await waitHeld(page, 'volunteer-load');
    await expect(message).toHaveText('Checking your registration…');
    await expect(page.locator('[data-opp-cancel-registration]')).toBeHidden();
    await signOut(page);
    await expect(message).toHaveText('Sign in with Google to volunteer. You can browse without signing in.');
    await release(page, 'volunteer-load');
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await expect(message).toHaveText('Sign in with Google to volunteer. You can browse without signing in.');
    await expect(page.locator('[data-opp-cancel-registration]')).toBeHidden();

    // Account switch while account A's read is held: B sees only B's state, and can sign up.
    await hold(page, 'volunteer-load');
    await signInHere(page, firstEmail, 'Fictional Read A');
    await waitHeld(page, 'volunteer-load');
    await expect(message).toHaveText('Checking your registration…');
    await signOut(page);
    await stopHolding(page, 'volunteer-load');
    await signInHere(page, secondEmail, 'Fictional Read B');
    await expect(message).toHaveText('You are not signed up yet. Choose a role, then select Volunteer.');
    await release(page, 'volunteer-load');
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await expect(message).toHaveText('You are not signed up yet. Choose a role, then select Volunteer.');
    await expect(page.locator('[data-opp-cancel-registration]')).toBeHidden();
    await page.locator('[data-opp-role-option="server"]').check();
    await page.locator('[data-opp-volunteer]').click();
    await expect(message).toHaveText("You're signed up as Server for this opportunity.", { timeout: 15_000 });
    const secondUid = await uidFor(secondEmail, 'Fictional Read B');
    expect(await getDocument(`volunteerOpportunities/${id}/registrations/${secondUid}`)).toMatchObject({
      status: 'confirmed',
      roleId: 'server',
    });
  });

  test('a failed registration read is never shown as “not signed up”', async ({ page, browser }) => {
    const stamp = Date.now();
    const id = await createOpportunity(browser, stamp, `Failed read ${stamp}`, [{ name: 'Grill cook', capacity: 2 }]);
    await signInAs(page, `lifecycle-failed-${stamp}@example.com`, 'Fictional Failed Read');
    await registerHere(page, id, 'grill-cook');
    await holdOnLoad(page, 'volunteer-load', { fail: true });
    await page.goto(opportunityHref(id));
    const message = page.locator('[data-opp-reg-message]');
    await expect(message).toContainText('Your registration could not be checked', { timeout: 15_000 });
    await expect(message).toHaveClass(/text-red-800/);
    await expect(message).not.toContainText('not signed up');
    await expect(page.locator('[data-opp-volunteer]')).toBeHidden();
    await expect(page.locator('[data-opp-cancel-registration]')).toBeHidden();
  });

  test('account B signs up while account A’s sign-up is still held; A’s result neither shows nor blocks', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const id = await createOpportunity(browser, stamp, `Pending sign-up ${stamp}`, [
      { name: 'Cook', capacity: 2 },
      { name: 'Server', capacity: 2 },
    ]);
    const firstEmail = `lifecycle-signup-a-${stamp}@example.com`;
    const secondEmail = `lifecycle-signup-b-${stamp}@example.com`;
    const message = page.locator('[data-opp-reg-message]');
    const volunteer = page.locator('[data-opp-volunteer]');
    await signInAs(page, firstEmail, 'Fictional Sign-up A');
    const firstUid = await uidFor(firstEmail, 'Fictional Sign-up A');
    await page.goto(opportunityHref(id));
    await expect(message).toHaveText('You are not signed up yet. Choose a role, then select Volunteer.', { timeout: 15_000 });

    await hold(page, 'volunteer-register');
    await page.locator('[data-opp-role-option="cook"]').check();
    await volunteer.click();
    await waitHeld(page, 'volunteer-register');
    await expect(volunteer).toBeDisabled();
    await expect(volunteer).toHaveText('Signing you up…');

    await signOut(page);
    await expect(message).toHaveText('Sign in with Google to volunteer. You can browse without signing in.');
    await signInHere(page, secondEmail, 'Fictional Sign-up B');
    const secondUid = await uidFor(secondEmail, 'Fictional Sign-up B');
    await expect(message).toHaveText('You are not signed up yet. Choose a role, then select Volunteer.', { timeout: 15_000 });
    await expect(volunteer).toBeEnabled();
    await expect(volunteer).toHaveText('Volunteer');
    await expect(page.locator('[data-opp-role-option="cook"]')).not.toBeChecked();

    // Account A's response stays held while account B signs up.
    await stopHolding(page, 'volunteer-register');
    await recordToasts(page);
    await page.locator('[data-opp-role-option="server"]').check();
    await volunteer.click();
    await expect(message).toHaveText("You're signed up as Server for this opportunity.", { timeout: 15_000 });
    expect(await page.evaluate(() => window.__1907InterestDelay!.waiting['volunteer-register'])).toBe(1);

    await release(page, 'volunteer-register');
    const toasts = await recordedToasts(page);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain("You're signed up as Server");
    await expect(message).toHaveText("You're signed up as Server for this opportunity.");
    await expect(page.locator('[data-opp-cancel-registration]')).toBeEnabled();

    expect(await getDocument(`volunteerOpportunities/${id}/registrations/${firstUid}`)).toMatchObject({ roleId: 'cook' });
    expect(await getDocument(`volunteerOpportunities/${id}/registrations/${secondUid}`)).toMatchObject({ roleId: 'server' });
  });

  test('losing authorization while a cancellation is held clears the page; recovery reloads the real state', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const id = await createOpportunity(browser, stamp, `Pending cancel ${stamp}`, [{ name: 'Grill cook', capacity: 2 }]);
    const email = `lifecycle-cancel-${stamp}@example.com`;
    const message = page.locator('[data-opp-reg-message]');
    await signInAs(page, email, 'Fictional Cancel');
    const uid = await uidFor(email, 'Fictional Cancel');
    await registerHere(page, id, 'grill-cook');
    await page.goto(opportunityHref(id));
    await expect(message).toHaveText("You're signed up as Grill cook for this opportunity.", { timeout: 15_000 });

    await hold(page, 'volunteer-cancel');
    await page.locator('[data-opp-cancel-registration]').click();
    await waitHeld(page, 'volunteer-cancel');
    await loseAuthorization(page, uid);
    await expect(message).toHaveClass(/text-red-800/);
    await expect(message).not.toContainText('signed up');
    await expect(page.locator('[data-opp-cancel-registration]')).toBeHidden();
    await expect(page.locator('[data-opp-volunteer]')).toBeHidden();

    await recordToasts(page);
    await release(page, 'volunteer-cancel');
    expect(await recordedToasts(page)).toEqual([]);
    await expect(message).not.toContainText('cancelled');
    await expect(page.locator('[data-opp-volunteer]')).toBeHidden();

    await restoreAuthorization(page, uid);
    await expect(message).toHaveText('You cancelled your earlier registration. You can sign up again.', { timeout: 15_000 });
    await expect(page.locator('[data-opp-volunteer]')).toBeEnabled();
    expect(await getDocument(`volunteerOpportunities/${id}/registrations/${uid}`)).toMatchObject({ status: 'cancelled' });
  });

  test('a single named role is signed up by its reviewed id, and a replaced role is refused', async ({ page, browser }) => {
    const stamp = Date.now();
    const id = await createOpportunity(browser, stamp, `Replaced role ${stamp}`, [{ name: 'Grill cook', capacity: 2 }]);
    const email = `lifecycle-role-${stamp}@example.com`;
    const message = page.locator('[data-opp-reg-message]');
    await signInAs(page, email, 'Fictional Role');
    const uid = await uidFor(email, 'Fictional Role');
    await page.goto(opportunityHref(id));
    await expect(message).toHaveText('You are not signed up yet.', { timeout: 15_000 });
    await expect(page.locator('[data-opp-roles] [data-role="grill-cook"]')).toContainText('Grill cook');

    // The organizer replaces the only role after the member opened the page.
    const organizer = await browser.newContext();
    const organizerPage = await organizer.newPage();
    await signInAs(organizerPage, `lifecycle-organizer-${stamp}@example.com`, 'Lifecycle Organizer');
    await organizerPage.waitForFunction(() => window.__1907AuthSession?.role === 'volunteer-organizer', undefined, {
      timeout: 15_000,
    });
    await organizerPage.evaluate(async (opportunityId) => {
      const api = window.__1907TestAuth!;
      const existing = await api.getVolunteerOpportunity!(opportunityId);
      await api.updateVolunteerOpportunity!(
        opportunityId,
        { ...existing!, roles: [{ name: 'Dishwasher', capacity: 2 }] } as never,
        api.getAuthSession().user!.uid,
      );
    }, id);
    await organizer.close();
    const stored = await getDocument(`volunteerOpportunities/${id}`);
    expect(Object.keys(stored?.roles as Record<string, unknown>)).toEqual(['dishwasher']);

    await recordToasts(page);
    await page.locator('[data-opp-volunteer]').click();
    await expect(message).toHaveText('That role is no longer offered. Reload the page and choose another.', {
      timeout: 15_000,
    });
    const toasts = await recordedToasts(page);
    expect(toasts.some((toast) => toast.includes('app-toast-success'))).toBe(false);
    expect(await getDocument(`volunteerOpportunities/${id}/registrations/${uid}`)).toBeNull();
    expect((await getDocument(`volunteerOpportunities/${id}`))?.confirmedCount).toBe(0);
  });

  test('my commitments: account changes during a pending list read and a pending cancellation', async ({ page, browser }) => {
    const stamp = Date.now();
    const title = `Commitments ${stamp}`;
    const id = await createOpportunity(browser, stamp, title, [
      { name: 'Cook', capacity: 2 },
      { name: 'Server', capacity: 2 },
    ]);
    const firstEmail = `lifecycle-mine-a-${stamp}@example.com`;
    const secondEmail = `lifecycle-mine-b-${stamp}@example.com`;
    const status = page.locator('[data-mine-status]');
    const item = page.locator(`[data-mine-item="${id}"]`);
    await signInAs(page, secondEmail, 'Fictional Mine B');
    await registerHere(page, id, 'server');
    await signOut(page);
    await signInHere(page, firstEmail, 'Fictional Mine A');
    await registerHere(page, id, 'cook');

    // A's list read is held while A signs out and B signs in; B's list loads and A's never appears.
    await holdOnLoad(page, 'volunteer-mine');
    await page.goto('/volunteer/mine/');
    await waitHeld(page, 'volunteer-mine');
    await signOut(page);
    await expect(status).toHaveText('You are signed out.');
    await stopHolding(page, 'volunteer-mine');
    await signInHere(page, secondEmail, 'Fictional Mine B');
    await expect(item.locator('[data-mine-role]')).toHaveText('Role: Server', { timeout: 15_000 });
    await release(page, 'volunteer-mine');
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await expect(item).toHaveCount(1);
    await expect(item.locator('[data-mine-role]')).toHaveText('Role: Server');

    // B's cancellation is held while B switches to A; A can cancel at once and B's result stays silent.
    await hold(page, 'volunteer-mine-cancel');
    await page.locator(`[data-mine-cancel="${id}"]`).click();
    await waitHeld(page, 'volunteer-mine-cancel');
    await signOut(page);
    await expect(item).toHaveCount(0);
    await signInHere(page, firstEmail, 'Fictional Mine A');
    await expect(item.locator('[data-mine-role]')).toHaveText('Role: Cook', { timeout: 15_000 });
    await stopHolding(page, 'volunteer-mine-cancel');
    await recordToasts(page);
    await page.locator(`[data-mine-cancel="${id}"]`).click();
    await expect(page.locator('[data-mine-list="cancelled"]')).toContainText(title, { timeout: 15_000 });
    await release(page, 'volunteer-mine-cancel');
    const toasts = await recordedToasts(page);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('Your registration was cancelled.');
    await expect(page.locator('[data-mine-list="upcoming"]')).not.toContainText(title);

    const firstUid = await uidFor(firstEmail, 'Fictional Mine A');
    const secondUid = await uidFor(secondEmail, 'Fictional Mine B');
    expect(await getDocument(`volunteerOpportunities/${id}/registrations/${firstUid}`)).toMatchObject({ status: 'cancelled' });
    expect(await getDocument(`volunteerOpportunities/${id}/registrations/${secondUid}`)).toMatchObject({ status: 'cancelled' });
  });

  test('my 1907: losing authorization or switching account during a pending commitments read or cancellation', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const title = `Dashboard ${stamp}`;
    const id = await createOpportunity(browser, stamp, title, [{ name: 'Grill cook', capacity: 3 }]);
    const firstEmail = `lifecycle-dash-a-${stamp}@example.com`;
    const secondEmail = `lifecycle-dash-b-${stamp}@example.com`;
    const commitments = page.locator('[data-my1907-commitments-list]');
    await signInAs(page, firstEmail, 'Fictional Dash A');
    const firstUid = await uidFor(firstEmail, 'Fictional Dash A');
    await registerHere(page, id, 'grill-cook');

    // The commitments read is held while the account loses authorization: nothing is shown, then or after.
    await holdOnLoad(page, 'my1907-commitments');
    await page.goto('/account/');
    await waitHeld(page, 'my1907-commitments');
    await loseAuthorization(page, firstUid);
    await stopHolding(page, 'my1907-commitments');
    await release(page, 'my1907-commitments');
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await expect(commitments).not.toContainText(title);
    await restoreAuthorization(page, firstUid);
    await expect(commitments).toContainText(title, { timeout: 15_000 });
    await expect(commitments).toContainText('Role: Grill cook');

    // A's cancellation is held while A switches to B; B's dashboard loads and A's result stays silent.
    await hold(page, 'my1907-cancel');
    await commitments.getByRole('button', { name: 'Cancel registration' }).click();
    await waitHeld(page, 'my1907-cancel');
    await signOut(page);
    await expect(commitments).not.toContainText(title);
    await signInHere(page, secondEmail, 'Fictional Dash B');
    await expect(page.locator('[data-my1907-commitments-empty]')).toBeVisible({ timeout: 15_000 });
    await recordToasts(page);
    await release(page, 'my1907-cancel');
    expect(await recordedToasts(page)).toEqual([]);
    await expect(commitments).not.toContainText(title);

    // B is not blocked by A's earlier operation. The reload holds the first read again (init script).
    await registerHere(page, id, 'grill-cook');
    await page.reload();
    await waitHeld(page, 'my1907-commitments');
    await release(page, 'my1907-commitments');
    await expect(commitments).toContainText(title, { timeout: 15_000 });
    await recordToasts(page);
    await commitments.getByRole('button', { name: 'Cancel registration' }).click();
    await expect(commitments).not.toContainText(title, { timeout: 15_000 });
    const toasts = await recordedToasts(page);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('Registration cancelled.');
    expect(await getDocument(`volunteerOpportunities/${id}/registrations/${firstUid}`)).toMatchObject({ status: 'cancelled' });
  });
});
