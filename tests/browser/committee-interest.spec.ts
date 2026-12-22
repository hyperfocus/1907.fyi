import { expect, test, type Page } from '@playwright/test';
import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import fs from 'node:fs';
import path from 'node:path';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

/**
 * Milestone 1A acceptance, with fictional emulator data only: the Membership Committee (standing) and
 * the fictional Kitchen Committee (local) accept interest; Communications is closed; Activities has
 * no public display.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const ARTIFACTS = path.resolve('tmp/1a-screenshots');
const SEEDED_DISPLAYS = ['membership', 'communications', 'local-kitchen', 'local-garden'];

let app: FirebaseApp;
let auth: Auth;

function requireEmulators() {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('Browser tests require Auth and Firestore emulator hosts.');
  }
  expect(process.env.PUBLIC_FIREBASE_PROJECT_ID).toBe(BROWSER_EMULATOR_PROJECT_ID);
  expect(process.env.PUBLIC_ORGANIZATION_OPERATIONS).toBe('true');
}

function documentUrl(docPath: string): string {
  const [host, port] = FIRESTORE_HOST.split(':');
  return `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
}

function encode(value: unknown): Record<string, unknown> {
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return { integerValue: String(value) };
  if (value === null) return { nullValue: null };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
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
  if ('arrayValue' in record) return ((record.arrayValue as { values?: unknown[] }).values ?? []).map(decode);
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

async function deleteDocument(docPath: string) {
  const response = await fetch(documentUrl(docPath), { method: 'DELETE', headers: { Authorization: 'Bearer owner' } });
  if (!response.ok && response.status !== 404) throw new Error(`Failed to delete ${docPath}: ${response.status}`);
}

async function getDocument(docPath: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(documentUrl(docPath), { headers: { Authorization: 'Bearer owner' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Failed to get ${docPath}: ${response.status}`);
  const payload = (await response.json()) as { fields?: Record<string, unknown> };
  return Object.fromEntries(Object.entries(payload.fields ?? {}).map(([key, value]) => [key, decode(value)]));
}

async function listInterests(): Promise<Record<string, unknown>[]> {
  const response = await fetch(documentUrl('organizationInterests?pageSize=300'), { headers: { Authorization: 'Bearer owner' } });
  if (response.status === 404) return [];
  const payload = (await response.json()) as { documents?: { name?: string; fields?: Record<string, unknown> }[] };
  return (payload.documents ?? []).map((doc) => ({
    id: doc.name?.split('/').pop() ?? '',
    ...Object.fromEntries(Object.entries(doc.fields ?? {}).map(([key, value]) => [key, decode(value)])),
  }));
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

async function setRole(uid: string, role: string) {
  const response = await fetch(`${documentUrl(`users/${uid}`)}?updateMask.fieldPaths=role&updateMask.fieldPaths=updatedAt`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { role: { stringValue: role }, updatedAt: { timestampValue: new Date().toISOString() } } }),
  });
  if (!response.ok) throw new Error(`Failed to set role: ${response.status}`);
}

async function signInWithRole(page: Page, email: string, displayName: string, role: string) {
  await signInAs(page, email, displayName);
  const uid = await uidFor(email, displayName);
  await setRole(uid, role);
  await page.evaluate(async () => {
    await window.__1907TestAuth?.refreshAuthProfile();
  });
  await page.waitForFunction((expected) => window.__1907AuthSession?.role === expected, role, { timeout: 15_000 });
  return uid;
}

function display(groupId: string, overrides: Record<string, unknown> = {}) {
  return {
    groupId,
    classification: 'standing-committee',
    name: null,
    localSummary: null,
    recognition: 'established-by-general-laws',
    operatingStatus: 'active',
    recruitment: { status: 'open', modes: ['serve', 'help-occasionally'], opensOn: null, closesOn: null },
    approvedVersion: 3,
    visibleUntil: '2030-12-31',
    updatedAt: { timestampValue: new Date().toISOString() },
    ...overrides,
  };
}

async function seedFictionalGroups() {
  await patchDocument('organizationSettings/control', { enabled: true });
  await patchDocument(
    'organizationPublicGroups/membership',
    display('membership', { localSummary: 'Fictional emulator note: the committee meets after the first regular meeting.' }),
  );
  await patchDocument(
    'organizationPublicGroups/communications',
    display('communications', { recruitment: { status: 'closed', modes: ['serve'], opensOn: null, closesOn: null } }),
  );
  await patchDocument(
    'organizationPublicGroups/local-kitchen',
    display('local-kitchen', {
      classification: 'local-committee',
      name: 'Kitchen Committee',
      recognition: 'recognized',
      localSummary: 'Fictional example: helps plan and staff the lodge kitchen.',
      recruitment: { status: 'open', modes: ['help-occasionally'], opensOn: null, closesOn: null },
    }),
  );
  await deleteDocument('organizationPublicGroups/activities');
}

type DelayPoint = 'member-load' | 'submit' | 'submit-recheck' | 'withdraw' | 'my-committees' | 'admin-review';

/** Holds an interest operation after its server response and before the page handles it. */
async function hold(page: Page, point: DelayPoint) {
  await page.waitForFunction(() => typeof window.__1907InterestDelay?.release === 'function');
  await page.evaluate((name) => {
    window.__1907InterestDelay!.hold[name] = true;
  }, point);
}

/** Holds the first matching operation after the next navigation. */
async function holdOnLoad(page: Page, point: DelayPoint) {
  await page.addInitScript((name) => {
    (window as unknown as { __1907InterestDelay: unknown }).__1907InterestDelay = { hold: { [name]: true }, waiting: {} };
  }, point);
}

async function waitHeld(page: Page, point: DelayPoint, count = 1) {
  await page.waitForFunction(
    ({ name, expected }) => (window.__1907InterestDelay?.waiting[name] ?? 0) >= expected,
    { name: point, expected: count },
    { timeout: 15_000 },
  );
}

async function release(page: Page, point: DelayPoint) {
  await page.evaluate((name) => window.__1907InterestDelay!.release(name), point);
}

/** Releases only the oldest held operation; later ones stay held. */
async function releaseOne(page: Page, point: DelayPoint) {
  await page.evaluate((name) => window.__1907InterestDelay!.releaseOne(name), point);
}

/** New operations pass straight through; ones already held stay held until released. */
async function stopHolding(page: Page, point: DelayPoint) {
  await page.evaluate((name) => {
    window.__1907InterestDelay!.hold[name] = false;
  }, point);
}

/** Makes the operation reject once it is released, standing in for a failed server read. */
async function failAt(page: Page, point: DelayPoint, fail = true) {
  await page.waitForFunction(() => typeof window.__1907InterestDelay?.release === 'function');
  await page.evaluate(
    ({ name, value }) => {
      const gate = window.__1907InterestDelay!;
      gate.fail = { ...(gate.fail ?? {}), [name]: value };
    },
    { name: point, value: fail },
  );
}

async function kitchenRecords(uids: string[]) {
  return (await listInterests()).filter((row) => uids.includes(String(row.uid)) && row.groupId === 'local-kitchen');
}

async function signInHere(page: Page, email: string, displayName: string) {
  await page.evaluate(
    async ({ em, name }) => {
      await window.__1907TestAuth!.signInWithEmulatorGoogle(em, name);
    },
    { em: email, name: displayName },
  );
}

async function seedInterest(uid: string, groupId: string, overrides: Record<string, unknown> = {}) {
  const at = { timestampValue: new Date().toISOString() };
  await patchDocument(`organizationInterests/${uid}__${groupId}`, {
    uid,
    groupId,
    mode: 'serve',
    status: 'submitted',
    version: 1,
    createdAt: at,
    updatedAt: at,
    submittedAt: at,
    withdrawnAt: null,
    ...overrides,
  });
}

const kitchen = {
  classification: 'local-committee',
  name: 'Kitchen Committee',
  recognition: 'recognized',
  localSummary: 'Fictional example: helps plan and staff the lodge kitchen.',
  recruitment: { status: 'open', modes: ['help-occasionally'], opensOn: null, closesOn: null },
};

async function expectNoSuccessToast(page: Page) {
  await expect(page.locator('#app-notifications .app-toast-success')).toHaveCount(0);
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

async function reachKitchenReview(page: Page) {
  await page.goto('/get-involved/committees/interest/?group=local-kitchen');
  const flow = page.locator('[data-interest-flow]');
  await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
  await flow.getByLabel(/Help occasionally/).check();
  await flow.getByRole('button', { name: 'Review' }).click();
  await expect(flow.locator('[data-interest-step="review"]')).toBeVisible();
  return flow;
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe('committee sign-ups (1A)', () => {
  test.beforeAll(async () => {
    requireEmulators();
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    for (const existing of getApps()) await deleteApp(existing);
    app = initializeApp({ apiKey: 'demo', projectId: PROJECT_ID, appId: '1:demo:web:committee-interest' });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    // Displays seeded here have no group record behind them; other specs create these groups.
    for (const id of SEEDED_DISPLAYS) await deleteDocument(`organizationPublicGroups/${id}`);
    if (app) await deleteApp(app);
  });

  test.beforeEach(async ({ page }) => {
    await seedFictionalGroups();
    page.on('dialog', (dialog) => void dialog.accept());
  });

  test('anonymous visitors browse committees and see which accept interest', async ({ page }) => {
    await page.goto('/get-involved/committees/');
    await expect(page.locator('[data-committee-card="membership"] [data-accepting-interest]')).toBeVisible();
    await expect(page.locator('[data-committee-card="communications"] [data-accepting-interest]')).toHaveCount(0);
    const local = page.locator('[data-local-groups]');
    await expect(local).toBeVisible();
    await expect(local.locator('[data-local-group-card="local-kitchen"]')).toContainText('Kitchen Committee');
    await expect(local).toContainText('Recognized by the lodge.');
    await page.screenshot({ path: path.join(ARTIFACTS, 'directory.png'), fullPage: true });

    await page.goto('/get-involved/committees/membership/');
    const box = page.locator('[data-committee-profile-interest]');
    await expect(box).toHaveAttribute('data-interest-state', 'open');
    await expect(box.locator('[data-interest-action]')).toBeVisible();
    await expect(box).toContainText('Participate regularly or Help occasionally');
    await expect(page.locator('[data-committee-local-summary]')).toContainText('Fictional emulator note');

    await page.goto('/get-involved/committees/communications/');
    await expect(page.locator('[data-committee-profile-interest] [data-interest-status]')).toContainText('closed');
    await expect(page.locator('[data-committee-profile-interest] [data-interest-action]')).toBeHidden();

    await page.goto('/get-involved/committees/activities/');
    await expect(page.locator('[data-committee-profile-interest] [data-interest-status]')).toContainText('not taking expressions of interest');
    await expect(page.locator('[data-committee-local-summary]')).toBeHidden();

    await page.goto('/get-involved/committees/group/?id=local-kitchen');
    await expect(page.locator('[data-local-group-name]')).toHaveText('Kitchen Committee');
    await expect(page.locator('[data-local-group-page] [data-interest-action]')).toBeVisible();
    await page.goto('/get-involved/committees/group/?id=local-missing');
    await expect(page.locator('[data-local-group-missing]')).toBeVisible();

    await page.goto('/get-involved/committees/interest/?group=membership');
    await expect(page.locator('[data-interest-step="signin"]')).toBeVisible();
  });

  test('a member submits, sees, withdraws and resubmits; an administrator reviews; others see nothing', async ({ page }) => {
    const stamp = Date.now();
    const memberEmail = `interest-member-${stamp}@example.com`;
    await signInAs(page, memberEmail, 'Fictional Member');
    const memberUid = await uidFor(memberEmail, 'Fictional Member');

    await page.goto('/get-involved/committees/membership/');
    await page.locator('[data-committee-profile-interest] [data-interest-action]').click();
    await expect(page).toHaveURL(/\/get-involved\/committees\/interest\/\?group=membership/);
    const flow = page.locator('[data-interest-flow]');
    await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
    await expect(flow.locator('h1')).toContainText('Membership Committee');
    await flow.getByRole('button', { name: 'Review' }).click();
    await expect(flow.locator('[data-interest-choose-error]')).toBeVisible();
    await flow.getByLabel(/Participate regularly/).check();
    await flow.getByRole('button', { name: 'Review' }).click();
    const review = flow.locator('[data-interest-step="review"]');
    await expect(review).toBeVisible();
    await expect(review).toContainText('not an official committee appointment');
    await expect(review).toContainText('Moose membership');
    await expect(review).toContainText('not a confirmed volunteer commitment');
    await expect(review).toContainText('website permissions');
    await expect(review).toContainText('Website administrators can see');
    await expect(review.locator('[data-interest-review-account]')).toContainText(memberEmail);
    await page.screenshot({ path: path.join(ARTIFACTS, 'review.png'), fullPage: true });
    await review.locator('[data-interest-submit]').dblclick();
    await expect(flow.locator('[data-interest-step="done"]')).toBeVisible();
    await expect(flow.locator('[data-interest-done-summary]')).toHaveText(
      'Membership Committee: Participate regularly. Not shared with coordinators. Only website administrators can see it.',
    );

    let mine = (await listInterests()).filter((row) => row.uid === memberUid);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: `${memberUid}__membership`, mode: 'serve', status: 'submitted', version: 1 });

    await page.goto('/get-involved/committees/interest/?group=membership');
    await expect(flow.locator('[data-interest-step="already"]')).toBeVisible();

    await page.goto('/account/');
    const row = page.locator('[data-my-committee="membership"]');
    await expect(row).toContainText('Membership Committee');
    await expect(row).toContainText('Participate regularly · Interest submitted');
    await expect(row.locator('a')).toHaveAttribute('href', '/get-involved/committees/membership/');
    await page.screenshot({ path: path.join(ARTIFACTS, 'my-committees.png'), fullPage: true });

    await patchDocument('organizationPublicGroups/membership', display('membership', {
      recruitment: { status: 'closed', modes: ['serve', 'help-occasionally'], opensOn: null, closesOn: null },
    }));
    await row.locator('[data-withdraw-interest]').click();
    await expect(row).toHaveAttribute('data-interest-status', 'withdrawn');
    await expect(row).toContainText('Withdrawn');
    await expect(row.locator('text=Express interest again')).toHaveCount(0);

    await patchDocument('organizationPublicGroups/membership', display('membership'));
    await page.reload();
    await row.getByRole('link', { name: 'Express interest again' }).click();
    await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
    await expect(page.locator('[data-interest-message]')).toContainText('withdrew an earlier request');
    await flow.getByLabel(/Help occasionally/).check();
    await flow.getByRole('button', { name: 'Review' }).click();
    await flow.locator('[data-interest-submit]').click();
    await expect(flow.locator('[data-interest-step="done"]')).toBeVisible();
    mine = (await listInterests()).filter((row) => row.uid === memberUid);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ mode: 'help-occasionally', status: 'submitted', version: 3 });

    await page.goto('/account/');
    await expect(page.locator('[data-my-committee="membership"]')).toContainText('Help occasionally · Interest submitted');
    await signOut(page);
    await expect(page.locator('[data-my-committees-list] li')).toHaveCount(0);

    const otherEmail = `interest-other-${stamp}@example.com`;
    await signInAs(page, otherEmail, 'Fictional Other');
    await expect(page.locator('[data-my-committees-empty]')).toBeVisible();
    await expect(page.locator('[data-my-committees-list] li')).toHaveCount(0);
    await page.goto('/admin/organization/interest/');
    await expect(page.locator('[data-interest-review]')).toBeHidden();
    await expect(page.locator('[data-interest-rows] tr')).toHaveCount(0);
    await signOut(page);

    await signInWithRole(page, `interest-admin-${stamp}@example.com`, 'Fictional Admin', 'administrator');
    await page.goto('/admin/organization/interest/');
    await expect(page.locator('[data-interest-review]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-interest-group] option[value="membership"]')).toHaveCount(1);
    await page.locator('[data-interest-group]').selectOption('membership');
    const adminRow = page.locator(`[data-interest-row="${memberUid}"]`);
    await expect(adminRow).toContainText('Fictional Member');
    await expect(adminRow).toContainText(memberEmail);
    await expect(adminRow).toContainText('Help occasionally');
    await expect(adminRow).toContainText('Interest submitted');
    await page.screenshot({ path: path.join(ARTIFACTS, 'admin-review.png'), fullPage: true });
    await signOut(page);
    await expect(page.locator('[data-interest-rows] tr')).toHaveCount(0);
  });

  test('closed, unlisted and unknown groups refuse, and the disabled control blocks submission', async ({ page }) => {
    await page.goto('/get-involved/committees/interest/?group=communications');
    await expect(page.locator('[data-interest-step="unavailable"]')).toContainText('closed');
    await page.goto('/get-involved/committees/interest/?group=activities');
    await expect(page.locator('[data-interest-step="unavailable"]')).toContainText('not taking expressions of interest');
    await page.goto('/get-involved/committees/interest/?group=lodge-officers');
    await expect(page.locator('[data-interest-step="unavailable"]')).toContainText('not listed');
    await patchDocument('organizationPublicGroups/local-kitchen', display('local-kitchen', {
      classification: 'local-committee', name: 'Kitchen Committee', recognition: 'recognized', operatingStatus: 'paused',
      recruitment: { status: 'paused', modes: ['help-occasionally'], opensOn: null, closesOn: null },
    }));
    await page.goto('/get-involved/committees/interest/?group=local-kitchen');
    await expect(page.locator('[data-interest-step="unavailable"]')).toContainText('paused');
    await seedFictionalGroups();

    const email = `interest-disabled-${Date.now()}@example.com`;
    await signInAs(page, email, 'Fictional Disabled');
    const uid = await uidFor(email, 'Fictional Disabled');
    await page.goto('/get-involved/committees/interest/?group=local-kitchen');
    const flow = page.locator('[data-interest-flow]');
    await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
    await expect(flow.getByLabel(/Participate regularly/)).toHaveCount(0);
    await flow.getByLabel(/Help occasionally/).check();
    await flow.getByRole('button', { name: 'Review' }).click();
    await patchDocument('organizationSettings/control', { enabled: false });
    await flow.locator('[data-interest-submit]').click();
    await expect(page.locator('[data-interest-message]')).not.toHaveText('', { timeout: 15_000 });
    await expect(flow.locator('[data-interest-step="review"]')).toBeVisible();
    expect(await getDocument(`organizationInterests/${uid}__local-kitchen`)).toBeNull();
    await patchDocument('organizationSettings/control', { enabled: true });
  });

  test('the workflow fits a phone screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/get-involved/committees/membership/');
    const action = page.locator('[data-committee-profile-interest] [data-interest-action]');
    await expect(action).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const box = await action.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

    const email = `interest-mobile-${Date.now()}@example.com`;
    await signInAs(page, email, 'Fictional Mobile');
    await page.goto('/get-involved/committees/interest/?group=local-kitchen');
    const flow = page.locator('[data-interest-flow]');
    await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await flow.getByLabel(/Help occasionally/).check();
    await flow.getByRole('button', { name: 'Review' }).click();
    await expect(flow.locator('[data-interest-submit]')).toBeFocused();
    await expectNoHorizontalOverflow(page);
    await page.keyboard.press('Enter');
    await expect(flow.locator('[data-interest-step="done"]')).toBeVisible();
    await expect(flow.locator('[data-interest-step="done"]')).toBeFocused();
    await page.screenshot({ path: path.join(ARTIFACTS, 'mobile-done.png'), fullPage: true });
    await page.goto('/account/');
    await expect(page.locator('[data-my-committee="local-kitchen"]')).toContainText('Kitchen Committee');
    await expectNoHorizontalOverflow(page);
  });

  test('expired and withdrawn displays stay off public pages and direct reads', async ({ page }) => {
    await patchDocument('organizationPublicGroups/local-kitchen', display('local-kitchen', { ...kitchen, visibleUntil: '2020-01-01' }));
    await patchDocument(
      'organizationPublicGroups/membership',
      display('membership', { localSummary: 'Fictional expired note.', visibleUntil: '2020-01-01' }),
    );
    await patchDocument(
      'organizationPublicGroups/local-garden',
      display('local-garden', { ...kitchen, name: 'Garden Committee', localSummary: 'Fictional example: tends the lodge garden.' }),
    );

    // Anonymous REST reads go through the rules: expired displays are refused, current ones are not.
    expect((await fetch(documentUrl('organizationPublicGroups/local-kitchen'))).status).toBe(403);
    expect((await fetch(documentUrl('organizationPublicGroups/membership'))).status).toBe(403);
    expect((await fetch(documentUrl('organizationPublicGroups/local-garden'))).status).toBe(200);

    await page.goto('/get-involved/committees/');
    await expect(page.locator('[data-local-group-card="local-garden"]')).toBeVisible();
    await expect(page.locator('[data-local-group-card="local-kitchen"]')).toHaveCount(0);
    await expect(page.locator('[data-committee-card="membership"] [data-accepting-interest]')).toHaveCount(0);
    // The directory article's static note about a proposed Kitchen Committee is editorial, not a group display.
    await expect(page.locator('[data-local-groups]')).not.toContainText('Kitchen Committee');
    await expect(page.locator('main a[href*="local-kitchen"]')).toHaveCount(0);

    await page.goto('/get-involved/committees/membership/');
    await expect(page.locator('[data-committee-profile-interest] [data-interest-status]')).toContainText('not taking expressions of interest');
    await expect(page.locator('[data-committee-local-summary]')).toBeHidden();
    await expect(page.locator('main')).not.toContainText('Fictional expired note');
    await expect(page.locator('h1')).toContainText('Membership Committee');

    await page.goto('/get-involved/committees/group/?id=local-kitchen');
    await expect(page.locator('[data-local-group-missing]')).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Kitchen Committee');
    await page.goto('/get-involved/committees/interest/?group=local-kitchen');
    await expect(page.locator('[data-interest-step="unavailable"]')).toContainText('not taking expressions of interest');
    await expect(page.locator('main')).not.toContainText('Kitchen Committee');

    // Withdrawn publication: the page reads the server again instead of reusing what it saw.
    await page.goto('/get-involved/committees/group/?id=local-garden');
    await expect(page.locator('[data-local-group-name]')).toHaveText('Garden Committee');
    await deleteDocument('organizationPublicGroups/local-garden');
    await page.reload();
    await expect(page.locator('[data-local-group-missing]')).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Garden Committee');
  });

  test('recruitment closing during submission returns the member to an explanation', async ({ page }) => {
    const email = `interest-closing-${Date.now()}@example.com`;
    await signInAs(page, email, 'Fictional Closing');
    const uid = await uidFor(email, 'Fictional Closing');
    const flow = await reachKitchenReview(page);
    await patchDocument('organizationPublicGroups/local-kitchen', display('local-kitchen', {
      ...kitchen,
      recruitment: { status: 'closed', modes: ['help-occasionally'], opensOn: null, closesOn: null },
    }));
    await flow.locator('[data-interest-submit]').click();
    await expect(flow.locator('[data-interest-step="unavailable"]')).toContainText('closed');
    await expect(flow.locator('[data-interest-step="review"]')).toBeHidden();
    await expectNoSuccessToast(page);
    expect(await getDocument(`organizationInterests/${uid}__local-kitchen`)).toBeNull();
  });

  test('an account switch during submission cannot confirm for, or block, the new account', async ({ page }) => {
    const stamp = Date.now();
    const firstEmail = `interest-switch-a-${stamp}@example.com`;
    const secondEmail = `interest-switch-b-${stamp}@example.com`;
    await signInAs(page, firstEmail, 'Fictional First');
    const firstUid = await uidFor(firstEmail, 'Fictional First');
    const flow = await reachKitchenReview(page);
    await expect(flow.locator('[data-interest-review-account]')).toContainText(firstEmail);

    await hold(page, 'submit');
    await flow.locator('[data-interest-submit]').click();
    await waitHeld(page, 'submit');
    await signOut(page);
    await expect(flow.locator('[data-interest-step="signin"]')).toBeVisible();
    await expect(flow.locator('[data-interest-review-account]')).toHaveText('');

    await signInHere(page, secondEmail, 'Fictional Second');
    const secondUid = await uidFor(secondEmail, 'Fictional Second');
    await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
    await recordToasts(page);
    await release(page, 'submit');
    expect(await recordedToasts(page)).toEqual([]);
    await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
    await expect(flow.locator('[data-interest-step="done"]')).toBeHidden();

    expect(await getDocument(`organizationInterests/${firstUid}__local-kitchen`)).toMatchObject({ status: 'submitted', version: 1 });
    expect(await getDocument(`organizationInterests/${secondUid}__local-kitchen`)).toBeNull();

    await flow.getByLabel(/Help occasionally/).check();
    await flow.getByRole('button', { name: 'Review' }).click();
    await expect(flow.locator('[data-interest-review-account]')).toContainText(secondEmail);
    await flow.locator('[data-interest-submit]').click();
    await expect(flow.locator('[data-interest-step="done"]')).toBeVisible();
    expect(await getDocument(`organizationInterests/${secondUid}__local-kitchen`)).toMatchObject({ status: 'submitted', version: 1 });
  });

  test('account B submits while account A’s response is still held, and Back cannot interfere', async ({ page }) => {
    const stamp = Date.now();
    const firstEmail = `interest-overlap-a-${stamp}@example.com`;
    const secondEmail = `interest-overlap-b-${stamp}@example.com`;
    await signInAs(page, firstEmail, 'Fictional Overlap A');
    const firstUid = await uidFor(firstEmail, 'Fictional Overlap A');
    const flow = await reachKitchenReview(page);
    const submit = flow.locator('[data-interest-submit]');
    const back = flow.locator('[data-interest-edit]');

    await hold(page, 'submit');
    await submit.click();
    await waitHeld(page, 'submit');
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveText('Submitting…');
    await expect(back).toBeDisabled();
    // Even a forced activation of Back cannot change the selection mid-submission.
    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>('[data-interest-edit]')!;
      button.disabled = false;
      button.click();
      button.disabled = true;
    });
    await expect(flow).toHaveAttribute('data-interest-current', 'review');

    await signOut(page);
    await expect(flow.locator('[data-interest-step="signin"]')).toBeVisible();
    await signInHere(page, secondEmail, 'Fictional Overlap B');
    const secondUid = await uidFor(secondEmail, 'Fictional Overlap B');
    await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
    await flow.getByLabel(/Help occasionally/).check();
    await flow.getByRole('button', { name: 'Review' }).click();
    await expect(flow.locator('[data-interest-review-account]')).toContainText(secondEmail);
    await expect(submit).toBeEnabled();
    await expect(submit).toHaveText('Submit interest');
    await expect(back).toBeEnabled();

    // Account A's response stays held while account B submits.
    await stopHolding(page, 'submit');
    await recordToasts(page);
    await submit.click();
    await expect(flow).toHaveAttribute('data-interest-current', 'done');
    await expect(flow.locator('[data-interest-done-summary]')).toContainText('Kitchen Committee');
    expect(await page.evaluate(() => window.__1907InterestDelay!.waiting.submit)).toBe(1);

    await release(page, 'submit');
    const toasts = await recordedToasts(page);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('Your interest was submitted.');
    await expect(flow).toHaveAttribute('data-interest-current', 'done');
    await expect(page.locator('[data-interest-message]')).toHaveText('');

    const records = await kitchenRecords([firstUid, secondUid]);
    expect(records).toHaveLength(2);
    expect(records.find((row) => row.uid === firstUid)).toMatchObject({ id: `${firstUid}__local-kitchen`, status: 'submitted', version: 1 });
    expect(records.find((row) => row.uid === secondUid)).toMatchObject({ id: `${secondUid}__local-kitchen`, status: 'submitted', version: 1 });
  });

  test('releasing account A’s held response cannot release account B’s busy state or lock', async ({ page }) => {
    const stamp = Date.now();
    const firstEmail = `interest-lock-a-${stamp}@example.com`;
    const secondEmail = `interest-lock-b-${stamp}@example.com`;
    await signInAs(page, firstEmail, 'Fictional Lock A');
    const firstUid = await uidFor(firstEmail, 'Fictional Lock A');
    const flow = await reachKitchenReview(page);
    const submit = flow.locator('[data-interest-submit]');
    const back = flow.locator('[data-interest-edit]');

    await hold(page, 'submit');
    await submit.click();
    await waitHeld(page, 'submit');
    await signOut(page);
    await signInHere(page, secondEmail, 'Fictional Lock B');
    const secondUid = await uidFor(secondEmail, 'Fictional Lock B');
    await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
    await flow.getByLabel(/Help occasionally/).check();
    await flow.getByRole('button', { name: 'Review' }).click();
    await expect(flow.locator('[data-interest-review-account]')).toContainText(secondEmail);

    await submit.click();
    await waitHeld(page, 'submit', 2);
    await expect(submit).toBeDisabled();
    await expect(back).toBeDisabled();

    // Account A's response finishes first; account B's submission must stay busy and locked.
    await recordToasts(page);
    await releaseOne(page, 'submit');
    await page.waitForFunction(() => window.__1907InterestDelay!.waiting.submit === 1);
    expect(await recordedToasts(page)).toEqual([]);
    await expect(flow).toHaveAttribute('data-interest-current', 'review');
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveText('Submitting…');
    await expect(submit).toHaveAttribute('aria-busy', 'true');
    await expect(back).toBeDisabled();
    await expect(page.locator('[data-interest-message]')).not.toHaveClass(/text-red-800/);

    await releaseOne(page, 'submit');
    await expect(flow).toHaveAttribute('data-interest-current', 'done');
    const toasts = await recordedToasts(page);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('Your interest was submitted.');
    await release(page, 'submit');

    const records = await kitchenRecords([firstUid, secondUid]);
    expect(records).toHaveLength(2);
    expect(records.find((row) => row.uid === firstUid)).toMatchObject({ status: 'submitted', version: 1 });
    expect(records.find((row) => row.uid === secondUid)).toMatchObject({ status: 'submitted', version: 1 });
  });

  test('a failed recruitment recheck after sign-out or an account switch shows no stale error', async ({ page }) => {
    const stamp = Date.now();
    const firstEmail = `interest-recheck-a-${stamp}@example.com`;
    const secondEmail = `interest-recheck-b-${stamp}@example.com`;
    const message = page.locator('[data-interest-message]');
    await signInAs(page, firstEmail, 'Fictional Recheck A');
    const firstUid = await uidFor(firstEmail, 'Fictional Recheck A');
    const secondUid = await uidFor(secondEmail, 'Fictional Recheck B');
    const flow = await reachKitchenReview(page);

    /** Submission is refused by the rules, then the recheck is held and made to fail. */
    const refuseAndHoldRecheck = async () => {
      await hold(page, 'submit-recheck');
      await failAt(page, 'submit-recheck');
      await patchDocument('organizationSettings/control', { enabled: false });
      try {
        await flow.locator('[data-interest-submit]').click();
        await waitHeld(page, 'submit-recheck');
      } finally {
        await patchDocument('organizationSettings/control', { enabled: true });
      }
    };

    try {
      // Sign-out while the failed recheck is pending.
      await refuseAndHoldRecheck();
      await signOut(page);
      await expect(flow.locator('[data-interest-step="signin"]')).toBeVisible();
      await recordToasts(page);
      await release(page, 'submit-recheck');
      expect(await recordedToasts(page)).toEqual([]);
      await expect(flow.locator('[data-interest-step="signin"]')).toBeVisible();
      await expect(message).toHaveText('Sign in to express interest. You can browse committees without signing in.');
      await expect(message).not.toHaveClass(/text-red-800/);

      // Account switch while the failed recheck is pending.
      await signInHere(page, firstEmail, 'Fictional Recheck A');
      await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
      await flow.getByLabel(/Help occasionally/).check();
      await flow.getByRole('button', { name: 'Review' }).click();
      await refuseAndHoldRecheck();
      await signOut(page);
      await signInHere(page, secondEmail, 'Fictional Recheck B');
      await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
      await recordToasts(page);
      await release(page, 'submit-recheck');
      expect(await recordedToasts(page)).toEqual([]);
      await expect(flow).toHaveAttribute('data-interest-current', 'choose');
      await expect(message).toHaveText('');
      await expect(message).not.toHaveClass(/text-red-800/);

      // For the account that is still signed in, the same failure is explained.
      await flow.getByLabel(/Help occasionally/).check();
      await flow.getByRole('button', { name: 'Review' }).click();
      await refuseAndHoldRecheck();
      await release(page, 'submit-recheck');
      await expect(message).toHaveClass(/text-red-800/);
      await expect(message).not.toHaveText('');
      await expect(flow).toHaveAttribute('data-interest-current', 'review');
      const toasts = await recordedToasts(page);
      expect(toasts).toHaveLength(1);
      expect(toasts[0]).toContain('app-toast-error');
    } finally {
      await failAt(page, 'submit-recheck', false);
      await patchDocument('organizationSettings/control', { enabled: true });
    }

    expect(await kitchenRecords([firstUid, secondUid])).toEqual([]);
  });

  test('signing out while a request check is pending leaves nothing private on screen', async ({ page }) => {
    const email = `interest-pending-${Date.now()}@example.com`;
    await signInAs(page, email, 'Fictional Pending');
    const uid = await uidFor(email, 'Fictional Pending');
    await seedInterest(uid, 'local-kitchen', { mode: 'help-occasionally' });
    await holdOnLoad(page, 'member-load');
    await page.goto('/get-involved/committees/interest/?group=local-kitchen');
    const flow = page.locator('[data-interest-flow]');
    await waitHeld(page, 'member-load');
    await signOut(page);
    await expect(flow.locator('[data-interest-step="signin"]')).toBeVisible();
    await release(page, 'member-load');
    await expect(flow.locator('[data-interest-step="signin"]')).toBeVisible();
    await expect(flow.locator('[data-interest-step="already"]')).toBeHidden();
    await expect(flow.locator('[data-interest-step="choose"]')).toBeHidden();
  });

  test('a same-account profile failure clears the flow, and recovery reloads it', async ({ page }) => {
    const email = `interest-recover-${Date.now()}@example.com`;
    await signInAs(page, email, 'Fictional Recover');
    const uid = await uidFor(email, 'Fictional Recover');
    const flow = await reachKitchenReview(page);

    await setRole(uid, 'not-a-role');
    await expect(flow.locator('[data-interest-step="unavailable"]')).toBeVisible({ timeout: 15_000 });
    await expect(flow.locator('[data-interest-step="review"]')).toBeHidden();
    await expect(flow.locator('[data-interest-review-account]')).toHaveText('');

    await setRole(uid, 'member');
    await page.evaluate(async () => {
      await window.__1907TestAuth!.refreshAuthProfile();
    });
    await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible({ timeout: 15_000 });
    await flow.getByLabel(/Help occasionally/).check();
    await flow.getByRole('button', { name: 'Review' }).click();
    await flow.locator('[data-interest-submit]').click();
    await expect(flow.locator('[data-interest-step="done"]')).toBeVisible();
    expect(await getDocument(`organizationInterests/${uid}__local-kitchen`)).toMatchObject({ status: 'submitted', version: 1 });
  });

  test('overlapping submissions from two tabs leave one record', async ({ page, context }) => {
    const email = `interest-concurrent-${Date.now()}@example.com`;
    await signInAs(page, email, 'Fictional Concurrent');
    const uid = await uidFor(email, 'Fictional Concurrent');
    const recordPath = `organizationInterests/${uid}__local-kitchen`;

    // Keep this browser test independent of simultaneous Chromium input and emulator transaction
    // lock timing. Both tabs review the same absent record before either submits. Actual contending
    // transactions are tested separately in tests/rules/organization-interest.test.ts.
    const firstFlow = await test.step('first tab reviews', () => reachKitchenReview(page));
    const second = await context.newPage();
    const secondFlow = await test.step('second tab reviews the same absent record', async () => {
      const flow = await reachKitchenReview(second);
      expect(await getDocument(recordPath)).toBeNull();
      return flow;
    });

    await test.step('first tab commits but its response remains pending', async () => {
      await page.bringToFront();
      await hold(page, 'submit');
      await firstFlow.locator('[data-interest-submit]').click();
      await waitHeld(page, 'submit');
      await expect(firstFlow).toHaveAttribute('data-interest-current', 'review');
      await expect(firstFlow.locator('[data-interest-submit]')).toBeDisabled();
      expect(await getDocument(recordPath)).toMatchObject({ status: 'submitted', version: 1 });
    });

    await test.step('second tab submits its stale review while the first is busy', async () => {
      await second.bringToFront();
      await secondFlow.locator('[data-interest-submit]').click();
      await expect(secondFlow).toHaveAttribute('data-interest-current', 'already');
      await expect(secondFlow.locator('[data-interest-submit]')).toBeEnabled();
    });

    await test.step('first tab confirms and exactly one record remains', async () => {
      await page.bringToFront();
      await release(page, 'submit');
      await expect(firstFlow).toHaveAttribute('data-interest-current', 'done');
      await expect(firstFlow.locator('[data-interest-submit]')).toBeEnabled();
      const mine = (await listInterests()).filter((row) => row.uid === uid);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ id: `${uid}__local-kitchen`, status: 'submitted', version: 1 });
    });
    await second.close();
  });

  test('my committees: withdrawal after publication ends, and account changes mid-request', async ({ page }) => {
    const stamp = Date.now();
    const firstEmail = `interest-mine-a-${stamp}@example.com`;
    const secondEmail = `interest-mine-b-${stamp}@example.com`;
    await signInAs(page, firstEmail, 'Fictional Mine');
    const firstUid = await uidFor(firstEmail, 'Fictional Mine');
    await seedInterest(firstUid, 'local-kitchen', { mode: 'help-occasionally' });
    await seedInterest(firstUid, 'membership');
    await patchDocument('organizationPublicGroups/local-kitchen', display('local-kitchen', { ...kitchen, visibleUntil: '2020-01-01' }));
    await deleteDocument('organizationPublicGroups/membership');

    await page.goto('/account/');
    const kitchenRow = page.locator('[data-my-committee="local-kitchen"]');
    await expect(kitchenRow).toContainText('A group no longer listed on this site');
    await expect(page.locator('[data-my-committees]')).not.toContainText('Kitchen Committee');
    await kitchenRow.locator('[data-withdraw-interest]').click();
    await expect(kitchenRow).toHaveAttribute('data-interest-status', 'withdrawn');
    expect(await getDocument(`organizationInterests/${firstUid}__local-kitchen`)).toMatchObject({ status: 'withdrawn', version: 2 });

    // Account switch while a withdrawal is in flight: no notice for the old account, nothing left behind.
    const membershipRow = page.locator('[data-my-committee="membership"]');
    await expect(membershipRow).toContainText('Membership Committee');
    await hold(page, 'withdraw');
    await membershipRow.locator('[data-withdraw-interest]').click();
    await waitHeld(page, 'withdraw');
    await signOut(page);
    await expect(page.locator('[data-my-committees-list] li')).toHaveCount(0);
    await signInHere(page, secondEmail, 'Fictional Mine Two');
    await expect(page.locator('[data-my-committees-empty]')).toBeVisible();
    await recordToasts(page);
    await release(page, 'withdraw');
    expect(await recordedToasts(page)).toEqual([]);
    await expect(page.locator('[data-my-committees-list] li')).toHaveCount(0);
    await expect(page.locator('[data-my-committees-empty]')).toBeVisible();
    expect(await getDocument(`organizationInterests/${firstUid}__membership`)).toMatchObject({ status: 'withdrawn', version: 2 });
    await signOut(page);

    // Sign-out while the list is loading: the late result is dropped.
    await signInAs(page, firstEmail, 'Fictional Mine');
    await holdOnLoad(page, 'my-committees');
    await page.goto('/account/');
    await waitHeld(page, 'my-committees');
    await signOut(page);
    await release(page, 'my-committees');
    await expect(page.locator('[data-my-committees-list] li')).toHaveCount(0);
    await expect(page.locator('[data-my-committees-status]')).toHaveText('');
  });

  test('my committees: account B withdraws while account A’s withdrawal is still held', async ({ page }) => {
    const stamp = Date.now();
    const firstEmail = `interest-withdraw-a-${stamp}@example.com`;
    const secondEmail = `interest-withdraw-b-${stamp}@example.com`;
    const firstUid = await uidFor(firstEmail, 'Fictional Withdraw A');
    const secondUid = await uidFor(secondEmail, 'Fictional Withdraw B');
    await seedInterest(firstUid, 'local-kitchen', { mode: 'help-occasionally' });
    await seedInterest(secondUid, 'local-kitchen', { mode: 'help-occasionally' });

    await signInAs(page, firstEmail, 'Fictional Withdraw A');
    const row = page.locator('[data-my-committee="local-kitchen"]');
    await expect(row).toHaveAttribute('data-interest-status', 'submitted');
    await hold(page, 'withdraw');
    await row.locator('[data-withdraw-interest]').click();
    await waitHeld(page, 'withdraw');
    await expect(row.locator('[data-withdraw-interest]')).toBeDisabled();

    await signOut(page);
    await expect(page.locator('[data-my-committees-list] li')).toHaveCount(0);
    await signInHere(page, secondEmail, 'Fictional Withdraw B');
    await expect(row).toHaveAttribute('data-interest-status', 'submitted');
    const secondButton = row.locator('[data-withdraw-interest]');
    await expect(secondButton).toBeEnabled();
    await expect(secondButton).toHaveText('Withdraw');

    await stopHolding(page, 'withdraw');
    await recordToasts(page);
    await secondButton.click();
    await expect(row).toHaveAttribute('data-interest-status', 'withdrawn');
    expect(await page.evaluate(() => window.__1907InterestDelay!.waiting.withdraw)).toBe(1);

    await release(page, 'withdraw');
    const toasts = await recordedToasts(page);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('Your interest was withdrawn.');
    await expect(page.locator('[data-my-committees-list] li')).toHaveCount(1);
    await expect(row).toHaveAttribute('data-interest-status', 'withdrawn');
    await expect(page.locator('[data-my-committees-status]')).toHaveText('');

    const records = await kitchenRecords([firstUid, secondUid]);
    expect(records).toHaveLength(2);
    expect(records.find((item) => item.uid === firstUid)).toMatchObject({ status: 'withdrawn', version: 2 });
    expect(records.find((item) => item.uid === secondUid)).toMatchObject({ status: 'withdrawn', version: 2 });
  });

  test('administrator review survives permission refresh, drops stale reads, pages and purges on revocation', async ({ page }) => {
    const stamp = Date.now();
    const memberUid = `fictional-member-${stamp}`;
    const seededGroup = 'heart-of-the-community';
    await seedInterest(memberUid, seededGroup);
    const pagedGroup = 'ritual';
    const paged = Array.from({ length: 101 }, (_, index) => `fictional-paged-${stamp}-${String(index).padStart(3, '0')}`);
    for (let start = 0; start < paged.length; start += 25) {
      await Promise.all(paged.slice(start, start + 25).map((uid) => seedInterest(uid, pagedGroup)));
    }

    try {
      const adminEmail = `interest-admin-review-${stamp}@example.com`;
      const adminUid = await signInWithRole(page, adminEmail, 'Fictional Reviewer', 'administrator');
      await page.goto('/admin/organization/interest/');
      const review = page.locator('[data-interest-review]');
      const select = page.locator('[data-interest-group]');
      const rows = page.locator('[data-interest-rows] tr');
      const reviewStatus = page.locator('[data-interest-review-status]');
      await expect(review).toBeVisible({ timeout: 15_000 });

      // A permission check that starts during a read hides the review; unchanged access resumes the read.
      await page.waitForFunction(() => Boolean(window.__1907OrganizationAccessDelay));
      await hold(page, 'admin-review');
      await select.selectOption(seededGroup);
      await waitHeld(page, 'admin-review');
      await page.evaluate(() => {
        window.__1907OrganizationAccessDelay!.holdChecks = true;
        window.__1907OrganizationRevalidate!();
      });
      await expect(review).toBeHidden();
      await release(page, 'admin-review');
      await expect(rows).toHaveCount(0);
      await page.evaluate(() => window.__1907OrganizationAccessDelay!.releaseChecks());
      await expect(review).toBeVisible();
      await expect(page.locator(`[data-interest-row="${memberUid}"]`)).toBeVisible();
      await expect(reviewStatus).toHaveText('1 request shown.');

      // Changing the group during an outstanding read shows only the newer group's rows.
      await hold(page, 'admin-review');
      await select.selectOption('communications');
      await waitHeld(page, 'admin-review');
      await select.selectOption(seededGroup);
      await waitHeld(page, 'admin-review', 2);
      await select.selectOption('communications');
      await waitHeld(page, 'admin-review', 3);
      await release(page, 'admin-review');
      await expect(reviewStatus).toHaveText('No expressions of interest for this group.');
      await expect(rows).toHaveCount(0);

      // More than one page: the first page says more are available, and the rest can be loaded.
      await select.selectOption(pagedGroup);
      await expect(reviewStatus).toHaveText('100 requests shown. More are available.');
      await expect(rows).toHaveCount(100);
      await page.locator('[data-interest-more]').click();
      await expect(reviewStatus).toHaveText('101 requests shown.');
      await expect(rows).toHaveCount(101);
      await expect(page.locator('[data-interest-more]')).toBeHidden();

      // Revocation during an outstanding read purges everything, and the late result is dropped.
      await select.selectOption(seededGroup);
      await expect(page.locator(`[data-interest-row="${memberUid}"]`)).toBeVisible();
      await hold(page, 'admin-review');
      await select.selectOption(pagedGroup);
      await waitHeld(page, 'admin-review');
      await setRole(adminUid, 'member');
      await page.evaluate(async () => {
        await window.__1907TestAuth!.refreshAuthProfile();
      });
      await expect(rows).toHaveCount(0);
      await expect(review).toBeHidden();
      await page.waitForFunction(() => window.__1907AuthSession?.role === 'member');
      await release(page, 'admin-review');
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
      await expect(rows).toHaveCount(0);
      await expect(review).toBeHidden();
      await expect(page.locator('#organization-admin-status')).not.toHaveText('Interest review ready.');
      await expect(page.locator('main')).not.toContainText('fictional-paged');
    } finally {
      await deleteDocument(`organizationInterests/${memberUid}__${seededGroup}`);
      for (let start = 0; start < paged.length; start += 25) {
        await Promise.all(paged.slice(start, start + 25).map((uid) => deleteDocument(`organizationInterests/${uid}__${pagedGroup}`)));
      }
    }
  });
});
