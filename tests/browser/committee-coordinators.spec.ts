import { expect, test, type Browser, type Page } from '@playwright/test';
import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import fs from 'node:fs';
import path from 'node:path';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

/**
 * Milestone 1B acceptance, with fictional emulator data only: an administrator designates a website
 * coordinator for the fictional Kitchen Committee, a member shares an expression of interest, the
 * coordinator follows up from the queue, and sharing, withdrawal and revocation each end access.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const ARTIFACTS = path.resolve('tmp/1b-screenshots');
const KITCHEN = 'local-kitchen';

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

async function signInHere(page: Page, email: string, displayName: string) {
  await page.evaluate(
    async ({ em, name }) => {
      await window.__1907TestAuth!.signInWithEmulatorGoogle(em, name);
    },
    { em: email, name: displayName },
  );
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

const now = () => ({ timestampValue: new Date().toISOString() });

/** The fictional Kitchen Committee: a private group record and an approved public display accepting interest. */
async function seedKitchen() {
  await patchDocument('organizationSettings/control', { enabled: true });
  await patchDocument(`organizationGroups/${KITCHEN}`, {
    groupId: KITCHEN,
    classification: 'local-committee',
    name: 'Kitchen Committee',
    localSummary: 'Fictional example: helps plan and staff the lodge kitchen.',
    recognition: 'under-review',
    operatingStatus: 'active',
    recruitment: { status: 'open', modes: ['serve', 'help-occasionally'], opensOn: null, closesOn: null },
    verificationStatus: 'unverified',
    verifiedDate: null,
    verifiedVersion: null,
    evidenceId: null,
    reviewBy: null,
    publication: 'private',
    approvedVersion: null,
    version: 1,
    lastAuditId: 'oa_seed_kitchen',
    createdAt: now(),
    updatedAt: now(),
  });
  await patchDocument(`organizationPublicGroups/${KITCHEN}`, {
    groupId: KITCHEN,
    classification: 'local-committee',
    name: 'Kitchen Committee',
    localSummary: 'Fictional example: helps plan and staff the lodge kitchen.',
    recognition: 'recognized',
    operatingStatus: 'active',
    recruitment: { status: 'open', modes: ['serve', 'help-occasionally'], opensOn: null, closesOn: null },
    approvedVersion: 3,
    visibleUntil: '2030-12-31',
    updatedAt: now(),
  });
}

function interestFields(uid: string, groupId: string, shared: { name: string; email: string } | null, at = new Date()) {
  const stamp = { timestampValue: at.toISOString() };
  return {
    uid,
    groupId,
    mode: 'serve',
    status: 'submitted',
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
    submittedAt: stamp,
    withdrawnAt: null,
    coordinatorSharing: shared !== null,
    contactName: shared?.name ?? null,
    contactEmail: shared?.email ?? null,
  };
}

async function seedGrant(uid: string, groupId: string, capabilities: string[], expiresAt = new Date(Date.now() + 30 * 86_400_000)) {
  await patchDocument(`organizationGrants/${uid}__${groupId}`, {
    uid,
    groupId,
    capabilities,
    status: 'active',
    expiresAt: { timestampValue: expiresAt.toISOString() },
    revokedAt: null,
    version: 1,
    lastAuditId: 'oa_seed_grant',
    createdAt: now(),
    updatedAt: now(),
  });
}

async function hold(page: Page, point: string) {
  await page.waitForFunction(() => typeof window.__1907InterestDelay?.release === 'function');
  await page.evaluate((name) => {
    (window.__1907InterestDelay!.hold as Record<string, boolean>)[name] = true;
  }, point);
}

async function waitHeld(page: Page, point: string, count = 1) {
  await page.waitForFunction(
    ({ name, expected }) => ((window.__1907InterestDelay?.waiting as Record<string, number> | undefined)?.[name] ?? 0) >= expected,
    { name: point, expected: count },
    { timeout: 15_000 },
  );
}

async function release(page: Page, point: string) {
  await page.evaluate((name) => window.__1907InterestDelay!.release(name as never), point);
}

async function releaseOne(page: Page, point: string) {
  await page.evaluate((name) => window.__1907InterestDelay!.releaseOne(name as never), point);
}

async function failAt(page: Page, point: string, fail = true) {
  await page.waitForFunction(() => typeof window.__1907InterestDelay?.release === 'function');
  await page.evaluate(
    ({ name, value }) => {
      const gate = window.__1907InterestDelay!;
      gate.fail = { ...(gate.fail ?? {}), [name]: value };
    },
    { name: point, value: fail },
  );
}

/** Starts an access check and keeps it pending until `releaseChecks`. */
async function holdAccessCheck(page: Page) {
  await page.waitForFunction(() => Boolean(window.__1907OrganizationAccessDelay) && typeof window.__1907OrganizationRevalidate === 'function');
  await page.evaluate(() => {
    window.__1907OrganizationAccessDelay!.holdChecks = true;
    window.__1907OrganizationRevalidate!();
  });
}

async function releaseAccessCheck(page: Page) {
  await page.evaluate(() => window.__1907OrganizationAccessDelay!.releaseChecks());
}

/** A registered website account, as its first sign-in would create it. */
async function seedUser(uid: string, email: string, displayName: string, role = 'member') {
  await patchDocument(`users/${uid}`, { uid, email, displayName, photoURL: null, role, createdAt: now(), updatedAt: now() });
}

async function revalidate(page: Page) {
  await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
  await page.evaluate(() => window.__1907OrganizationRevalidate!());
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function newPage(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  return page;
}

const viewports = [
  { name: 'desktop', viewport: { width: 1280, height: 900 } },
  { name: 'mobile', viewport: { width: 390, height: 844 } },
];

test.describe('committee coordinator work queue (1B)', () => {
  test.beforeAll(async () => {
    requireEmulators();
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    for (const existing of getApps()) await deleteApp(existing);
    app = initializeApp({ apiKey: 'demo', projectId: PROJECT_ID, appId: '1:demo:web:committee-coordinators' });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    // Other specs assert on the group list; leave no Kitchen record or display behind.
    await deleteDocument(`organizationGroups/${KITCHEN}`);
    await deleteDocument(`organizationPublicGroups/${KITCHEN}`);
    if (app) await deleteApp(app);
  });

  test.beforeEach(async () => {
    await seedKitchen();
  });

  for (const { name, viewport } of viewports) {
    test(`acceptance on ${name}: designate, share, follow up, withdraw consent and revoke`, async ({ browser }) => {
      test.setTimeout(180_000);
      const stamp = `${name}-${Date.now()}`;
      const coordEmail = `coordinator-${stamp}@example.com`;
      const memberEmail = `kitchen-member-${stamp}@example.com`;
      const quietUid = `fictional-unshared-${stamp}`;
      const legacyUid = `fictional-legacy-${stamp}`;
      const adminPage = await newPage(browser, viewport);
      const memberPage = await newPage(browser, viewport);
      const coordPage = await newPage(browser, viewport);
      let coordUid = '';

      try {
        // The coordinator has an ordinary registered account first.
        await signInAs(coordPage, coordEmail, 'Fictional Coordinator');
        coordUid = await uidFor(coordEmail, 'Fictional Coordinator');
        await signOut(coordPage);

        // Requests the coordinator must never see: one not shared, one from before sharing existed.
        await patchDocument(`organizationInterests/${quietUid}__${KITCHEN}`, interestFields(quietUid, KITCHEN, null));
        const legacy = interestFields(legacyUid, KITCHEN, null) as Record<string, unknown>;
        delete legacy.coordinatorSharing;
        delete legacy.contactName;
        delete legacy.contactEmail;
        await patchDocument(`organizationInterests/${legacyUid}__${KITCHEN}`, legacy);

        // 1. An administrator designates the coordinator for the Kitchen Committee.
        await signInWithRole(adminPage, `coord-admin-${stamp}@example.com`, 'Fictional Admin', 'administrator');
        await adminPage.goto(`/admin/organization/group/?id=${KITCHEN}`);
        const section = adminPage.locator('[data-coordinator-access]');
        await expect(section).toBeVisible({ timeout: 20_000 });
        await expect(section.locator('[data-coordinator-status]')).toHaveText('No website coordinators for this group.');
        await section.locator('[data-coordinator-email]').fill(coordEmail);
        await section.getByRole('button', { name: 'Find account' }).click();
        await expect(section.locator('[data-coordinator-candidate-text]')).toContainText(coordEmail);
        await section.locator('[data-coordinator-grant]').click();
        const coordRow = section.locator(`[data-coordinator-row="${coordUid}"]`);
        await expect(coordRow).toHaveAttribute('data-coordinator-state', 'active');
        await expect(coordRow).toContainText('Active until');
        await expect(section.locator('[data-coordinator-status]')).toContainText('1 website coordinator record.');
        expect(await getDocument(`organizationGrants/${coordUid}__${KITCHEN}`)).toMatchObject({
          capabilities: ['review-interest'], status: 'active', version: 1,
        });
        expect(await getDocument(`users/${coordUid}`)).toMatchObject({ role: 'member' });
        await expectNoHorizontalOverflow(adminPage);
        await section.screenshot({ path: path.join(ARTIFACTS, `${name}-admin-coordinators.png`) });

        // 2. A member expresses interest and opts in to sharing, after reading who will see it.
        await signInAs(memberPage, memberEmail, 'Fictional Kitchen Member');
        const memberUid = await uidFor(memberEmail, 'Fictional Kitchen Member');
        await memberPage.goto(`/get-involved/committees/interest/?group=${KITCHEN}`);
        const flow = memberPage.locator('[data-interest-flow]');
        await expect(flow.locator('[data-interest-step="choose"]')).toBeVisible();
        const share = flow.locator('[data-interest-share]');
        await expect(share).not.toBeChecked();
        await expect(flow.locator('[data-interest-sharing-note]')).toContainText('not a lodge office');
        await flow.getByLabel(/Help occasionally/).check();
        await share.check();
        await flow.getByRole('button', { name: 'Review' }).click();
        const review = flow.locator('[data-interest-step="review"]');
        await expect(review).toContainText('coordinators');
        await expect(review.locator('[data-interest-review-sharing]')).toContainText(memberEmail);
        await expectNoHorizontalOverflow(memberPage);
        await review.locator('[data-interest-submit]').click();
        await expect(flow.locator('[data-interest-done-summary]')).toContainText('Shared with this group’s website coordinators.');
        expect(await getDocument(`organizationInterests/${memberUid}__${KITCHEN}`)).toMatchObject({
          mode: 'help-occasionally', status: 'submitted', coordinatorSharing: true,
          contactName: 'Fictional Kitchen Member', contactEmail: memberEmail,
        });

        // 3–4. The coordinator reaches the Kitchen queue from My 1907 and sees the contact and preference.
        await signInAs(coordPage, coordEmail, 'Fictional Coordinator');
        const queueLink = coordPage.locator('[data-my-committees-queue] a');
        await expect(queueLink).toBeVisible({ timeout: 15_000 });
        await queueLink.click();
        await expect(coordPage).toHaveURL(/\/admin\/organization\/interest\/$/);
        const queue = coordPage.locator('[data-interest-review]');
        await expect(queue).toBeVisible({ timeout: 20_000 });
        await expect(coordPage.locator('[data-interest-group] option')).toHaveCount(2);
        await expect(coordPage.locator('[data-interest-group]')).toHaveValue(KITCHEN);
        const memberRow = coordPage.locator(`[data-interest-row="${memberUid}"]`);
        await expect(memberRow).toContainText('Fictional Kitchen Member');
        await expect(memberRow.locator('[data-interest-mode]')).toHaveText('Help occasionally');
        await expect(memberRow.locator('[data-interest-contact]')).toHaveAttribute('href', new RegExp(`^mailto:${memberEmail}\\?subject=`));
        await expect(coordPage.locator('[data-interest-rows] tr')).toHaveCount(1);
        await expect(coordPage.locator('main')).not.toContainText(quietUid);
        await expect(coordPage.locator('main')).not.toContainText(legacyUid);
        await expect(coordPage.locator('[data-interest-admin-link]').first()).toBeHidden();
        await expectNoHorizontalOverflow(coordPage);
        await coordPage.screenshot({ path: path.join(ARTIFACTS, `${name}-coordinator-queue.png`), fullPage: true });

        // 5. Nothing else opens for the coordinator.
        for (const blocked of ['/admin/organization/groups/', `/admin/organization/group/?id=${KITCHEN}`, '/admin/organization/settings/', '/admin/users/']) {
          await coordPage.goto(blocked);
          await expect(coordPage.locator('[data-admin-denied]')).toBeVisible({ timeout: 20_000 });
          await expect(coordPage.locator('main')).not.toContainText(memberEmail);
        }
        await coordPage.goto('/admin/organization/');
        await expect(coordPage.locator('[data-org-interest-link]').first()).toBeVisible({ timeout: 20_000 });
        await expect(coordPage.locator('[data-org-config-link]').first()).toBeHidden();

        // The administrator still reviews every request and sees which are shared.
        await adminPage.goto('/admin/organization/interest/');
        await expect(adminPage.locator('[data-interest-review]')).toBeVisible({ timeout: 20_000 });
        await expect(adminPage.locator(`[data-interest-group] option[value="${KITCHEN}"]`)).toHaveCount(1);
        await adminPage.locator('[data-interest-group]').selectOption(KITCHEN);
        await expect(adminPage.locator(`[data-interest-row="${memberUid}"]`)).toContainText('Yes');
        await expect(adminPage.locator(`[data-interest-row="${quietUid}"]`)).toContainText('No');
        await expect(adminPage.locator(`[data-interest-row="${legacyUid}"]`)).toContainText('No');

        // 6–7. The member stops sharing; the coordinator's refresh no longer returns the request.
        await memberPage.goto('/account/');
        const mine = memberPage.locator(`[data-my-committee="${KITCHEN}"]`);
        await expect(mine.locator('[data-interest-sharing]')).toHaveAttribute('data-interest-sharing', 'shared');
        await mine.locator('[data-unshare-interest]').click();
        await expect(mine.locator('[data-interest-sharing]')).toHaveAttribute('data-interest-sharing', 'not-shared');
        expect(await getDocument(`organizationInterests/${memberUid}__${KITCHEN}`)).toMatchObject({
          status: 'submitted', coordinatorSharing: false, contactName: null, contactEmail: null,
        });
        await coordPage.goto('/admin/organization/interest/');
        await expect(coordPage.locator('[data-interest-review-status]')).toHaveText(
          'No shared expressions of interest for this group right now.', { timeout: 20_000 },
        );
        await expect(coordPage.locator('[data-interest-rows] tr')).toHaveCount(0);

        // Sharing again brings it back; withdrawing removes it and its contact snapshot.
        await mine.locator('[data-share-interest]').click();
        await expect(mine.locator('[data-interest-sharing]')).toHaveAttribute('data-interest-sharing', 'shared');
        await coordPage.locator('[data-interest-refresh]').click();
        await expect(memberRow).toBeVisible();
        await mine.locator('[data-withdraw-interest]').click();
        await expect(mine).toHaveAttribute('data-interest-status', 'withdrawn');
        await coordPage.locator('[data-interest-refresh]').click();
        await expect(coordPage.locator('[data-interest-review-status]')).toHaveText('No shared expressions of interest for this group right now.');
        await expect(coordPage.locator('[data-interest-rows] tr')).toHaveCount(0);
        expect(await getDocument(`organizationInterests/${memberUid}__${KITCHEN}`)).toMatchObject({
          status: 'withdrawn', coordinatorSharing: false, contactName: null, contactEmail: null,
        });

        // 8. The administrator removes coordinator access, renews it explicitly, and removes it again.
        await adminPage.goto(`/admin/organization/group/?id=${KITCHEN}`);
        await expect(coordRow).toHaveAttribute('data-coordinator-state', 'active', { timeout: 20_000 });
        await coordRow.locator('[data-coordinator-remove]').click();
        await expect(coordRow).toHaveAttribute('data-coordinator-state', 'removed');
        await coordRow.locator('[data-coordinator-renew]').click();
        await expect(coordRow).toHaveAttribute('data-coordinator-state', 'active');
        expect(await getDocument(`organizationGrants/${coordUid}__${KITCHEN}`)).toMatchObject({
          capabilities: ['review-interest'], status: 'active', version: 3,
        });
        await coordRow.locator('[data-coordinator-remove]').click();
        await expect(coordRow).toHaveAttribute('data-coordinator-state', 'removed');
        expect(await getDocument(`organizationGrants/${coordUid}__${KITCHEN}`)).toMatchObject({ status: 'revoked', version: 4 });

        // 9. The coordinator loses the queue at the next access check but keeps the ordinary account.
        await revalidate(coordPage);
        await expect(coordPage.locator('[data-interest-review]')).toBeHidden({ timeout: 20_000 });
        await expect(coordPage.locator('[data-interest-rows] tr')).toHaveCount(0);
        await coordPage.goto('/admin/organization/interest/');
        await expect(coordPage.locator('[data-admin-denied], [data-interest-denied]').first()).toBeVisible({ timeout: 20_000 });
        await coordPage.goto('/account/');
        await expect(coordPage.locator('#main [data-account-signed-in]')).toBeVisible();
        await expect(coordPage.locator('[data-my-committees-queue]')).toBeHidden();
        expect(await getDocument(`users/${coordUid}`)).toMatchObject({ role: 'member' });
      } finally {
        for (const uid of [quietUid, legacyUid]) await deleteDocument(`organizationInterests/${uid}__${KITCHEN}`);
        if (coordUid) await deleteDocument(`organizationGrants/${coordUid}__${KITCHEN}`);
        await Promise.all([adminPage, memberPage, coordPage].map((page) => page.context().close()));
      }
    });
  }

  test('an open queue drops withdrawn and unshared requests at the next access check, and late responses cannot restore them', async ({ page }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const email = `coordinator-reconcile-${stamp}@example.com`;
    const first = `fictional-first-${stamp}`;
    const second = `fictional-second-${stamp}`;
    const third = `fictional-third-${stamp}`;
    const contactOf = (uid: string) => ({ name: `Fictional ${uid}`, email: `${uid}@example.com` });
    page.on('dialog', (dialog) => void dialog.accept());
    await signInAs(page, email, 'Fictional Reconciler');
    const uid = await uidFor(email, 'Fictional Reconciler');
    await seedGrant(uid, KITCHEN, ['review-interest']);
    await patchDocument(`organizationInterests/${first}__${KITCHEN}`, interestFields(first, KITCHEN, contactOf(first)));
    await patchDocument(`organizationInterests/${second}__${KITCHEN}`, interestFields(second, KITCHEN, contactOf(second), new Date(Date.now() - 1000)));
    const contacts = page.locator('[data-interest-contact]');
    const reviewStatus = page.locator('[data-interest-review-status]');

    try {
      await signOut(page);
      await signInAs(page, email, 'Fictional Reconciler');
      await page.goto('/admin/organization/interest/');
      await expect(page.locator('[data-interest-rows] tr')).toHaveCount(2, { timeout: 20_000 });
      await expect(contacts).toHaveCount(2);

      // The member stops sharing. The routine access check re-reads the queue; no Refresh is pressed.
      await patchDocument(`organizationInterests/${first}__${KITCHEN}`, {
        ...interestFields(first, KITCHEN, null), version: 2,
      });
      await revalidate(page);
      await expect(page.locator(`[data-interest-row="${first}"]`)).toHaveCount(0, { timeout: 20_000 });
      await expect(page.locator('main')).not.toContainText(`${first}@example.com`);
      await expect(contacts).toHaveCount(1);
      await expect(reviewStatus).toHaveText('1 request shown.');

      // A Refresh response read while the second request was still shared is held; the member then
      // withdraws. The access check clears the rows at once, and the late response is dropped.
      await hold(page, 'admin-review');
      await page.locator('[data-interest-refresh]').click();
      await waitHeld(page, 'admin-review');
      await patchDocument(`organizationInterests/${second}__${KITCHEN}`, {
        ...interestFields(second, KITCHEN, null), status: 'withdrawn', version: 2, withdrawnAt: now(),
      });
      await holdAccessCheck(page);
      await expect(page.locator('[data-interest-review]')).toBeHidden();
      await expect(contacts).toHaveCount(0);
      await releaseAccessCheck(page);
      await waitHeld(page, 'admin-review', 2);
      await releaseOne(page, 'admin-review');
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
      await expect(contacts).toHaveCount(0);
      await expect(page.locator('main')).not.toContainText(`${second}@example.com`);
      await release(page, 'admin-review');
      await expect(reviewStatus).toHaveText('No shared expressions of interest for this group right now.');
      await expect(contacts).toHaveCount(0);

      // A reconciliation that fails removes what it could not confirm.
      await patchDocument(`organizationInterests/${third}__${KITCHEN}`, interestFields(third, KITCHEN, contactOf(third)));
      await page.locator('[data-interest-refresh]').click();
      await expect(page.locator(`[data-interest-row="${third}"]`)).toBeVisible();
      await failAt(page, 'admin-review');
      try {
        await revalidate(page);
        await expect(page.locator(`[data-interest-row="${third}"]`)).toHaveCount(0, { timeout: 20_000 });
        await expect(contacts).toHaveCount(0);
        await expect(reviewStatus).not.toHaveText('');
      } finally {
        await failAt(page, 'admin-review', false);
      }
      await page.locator('[data-interest-refresh]').click();
      await expect(page.locator(`[data-interest-row="${third}"]`)).toBeVisible();
    } finally {
      for (const member of [first, second, third]) await deleteDocument(`organizationInterests/${member}__${KITCHEN}`);
      await deleteDocument(`organizationGrants/${uid}__${KITCHEN}`);
    }
  });

  test('reconciliation keeps every page the coordinator opened', async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = Date.now();
    const email = `coordinator-depth-${stamp}@example.com`;
    const group = 'ritual';
    const members = Array.from({ length: 102 }, (_, index) => `fictional-depth-${stamp}-${String(index).padStart(3, '0')}`);
    await signInAs(page, email, 'Fictional Depth');
    const uid = await uidFor(email, 'Fictional Depth');
    await seedGrant(uid, group, ['review-interest']);
    for (let start = 0; start < members.length; start += 25) {
      await Promise.all(
        members.slice(start, start + 25).map((member, offset) =>
          patchDocument(
            `organizationInterests/${member}__${group}`,
            interestFields(member, group, { name: `Fictional Depth ${start + offset}`, email: `${member}@example.com` }, new Date(Date.now() - (start + offset) * 1000)),
          ),
        ),
      );
    }
    try {
      await signOut(page);
      await signInAs(page, email, 'Fictional Depth');
      await page.goto('/admin/organization/interest/');
      const rows = page.locator('[data-interest-rows] tr');
      await expect(rows).toHaveCount(100, { timeout: 20_000 });
      await page.locator('[data-interest-more]').click();
      await expect(rows).toHaveCount(102);
      // A member on the second page stops sharing; the next access check keeps both pages but drops them.
      const gone = members[101]!;
      await patchDocument(`organizationInterests/${gone}__${group}`, { ...interestFields(gone, group, null), version: 2 });
      await revalidate(page);
      await expect(page.locator(`[data-interest-row="${gone}"]`)).toHaveCount(0, { timeout: 20_000 });
      await expect(rows).toHaveCount(101);
      await expect(page.locator('[data-interest-review-status]')).toHaveText('101 requests shown.');
    } finally {
      for (let start = 0; start < members.length; start += 25) {
        await Promise.all(members.slice(start, start + 25).map((member) => deleteDocument(`organizationInterests/${member}__${group}`)));
      }
      await deleteDocument(`organizationGrants/${uid}__${group}`);
    }
  });

  test('consent revoked while a populated queue is idle stays hidden through a held reconciliation, which pagination cannot interrupt', async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = Date.now();
    const email = `coordinator-idle-${stamp}@example.com`;
    const group = 'activities';
    const members = Array.from({ length: 102 }, (_, index) => `fictional-idle-${stamp}-${String(index).padStart(3, '0')}`);
    const revoked = members[0]!;
    const revokedEmail = `${revoked}@example.com`;
    await signInAs(page, email, 'Fictional Idle Coordinator');
    const uid = await uidFor(email, 'Fictional Idle Coordinator');
    await seedGrant(uid, group, ['review-interest']);
    for (let start = 0; start < members.length; start += 25) {
      await Promise.all(
        members.slice(start, start + 25).map((member, offset) =>
          patchDocument(
            `organizationInterests/${member}__${group}`,
            interestFields(member, group, { name: `Fictional Idle ${start + offset}`, email: `${member}@example.com` }, new Date(Date.now() - (start + offset) * 1000)),
          ),
        ),
      );
    }
    const rows = page.locator('[data-interest-rows] tr');
    const more = page.locator('[data-interest-more]');
    const refresh = page.locator('[data-interest-refresh]');
    const reviewStatus = page.locator('[data-interest-review-status]');
    const heldReads = () => page.evaluate(() => window.__1907InterestDelay?.waiting['admin-review'] ?? 0);
    try {
      await signOut(page);
      await signInAs(page, email, 'Fictional Idle Coordinator');
      await page.goto('/admin/organization/interest/');
      await expect(rows).toHaveCount(100, { timeout: 20_000 });
      await more.click();
      await expect(rows).toHaveCount(102);
      await expect(page.locator(`[data-interest-row="${revoked}"] [data-interest-contact]`)).toHaveText(revokedEmail);

      // The queue sits idle; the member stops sharing. From here on, record whether the email ever shows.
      await patchDocument(`organizationInterests/${revoked}__${group}`, { ...interestFields(revoked, group, null), version: 2 });
      await page.evaluate((needle) => {
        const flags = window as unknown as { __revokedSeen: boolean };
        flags.__revokedSeen = false;
        new MutationObserver(() => {
          if (document.querySelector('main')?.textContent?.includes(needle)) flags.__revokedSeen = true;
        }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      }, revokedEmail);

      // The next access check settles unchanged; its reconciliation response is held.
      await hold(page, 'admin-review');
      await revalidate(page);
      await waitHeld(page, 'admin-review');
      await expect(page.locator('[data-interest-review]')).toBeVisible();
      await expect(rows).toHaveCount(0);
      await expect(page.locator('[data-interest-contact]')).toHaveCount(0);
      await expect(reviewStatus).toHaveText('Checking which requests are current…');
      await expect(page.locator('[data-interest-group]')).toHaveValue(group);

      // Load more and Refresh are unavailable, and forcing their handlers starts no other read.
      await expect(more).toBeHidden();
      await expect(refresh).toBeDisabled();
      await more.dispatchEvent('click');
      await refresh.dispatchEvent('click');
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
      expect(await heldReads()).toBe(1);
      await expect(rows).toHaveCount(0);

      // The confirmed queue returns at the depth that was open, without the revoked request.
      await release(page, 'admin-review');
      await expect(rows).toHaveCount(101);
      await expect(reviewStatus).toHaveText('101 requests shown.');
      await expect(page.locator(`[data-interest-row="${revoked}"]`)).toHaveCount(0);
      await expect(page.locator(`[data-interest-row="${members[101]}"]`)).toBeVisible();
      await expect(refresh).toBeEnabled();

      // A failed reconciliation clears everything and offers a retry at the same depth.
      await failAt(page, 'admin-review');
      try {
        await revalidate(page);
        await expect(reviewStatus).toContainText('Use Refresh to try again.', { timeout: 20_000 });
        await expect(rows).toHaveCount(0);
        await expect(more).toBeHidden();
        await expect(refresh).toBeEnabled();
        await expect(page.locator('[data-interest-group]')).toHaveValue(group);
      } finally {
        await failAt(page, 'admin-review', false);
      }
      await refresh.click();
      await expect(rows).toHaveCount(101);
      await expect(reviewStatus).toHaveText('101 requests shown.');
      expect(await page.evaluate(() => (window as unknown as { __revokedSeen: boolean }).__revokedSeen)).toBe(false);
    } finally {
      for (let start = 0; start < members.length; start += 25) {
        await Promise.all(members.slice(start, start + 25).map((member) => deleteDocument(`organizationInterests/${member}__${group}`)));
      }
      await deleteDocument(`organizationGrants/${uid}__${group}`);
    }
  });

  test('administrator account searches: only the latest fills the candidate, and editing clears it', async ({ page }) => {
    const stamp = Date.now();
    const firstUid = `fictional-search-a-${stamp}`;
    const secondUid = `fictional-search-b-${stamp}`;
    await seedUser(firstUid, `${firstUid}@example.com`, 'Fictional Search A');
    await seedUser(secondUid, `${secondUid}@example.com`, 'Fictional Search B');
    await signInWithRole(page, `coord-search-admin-${stamp}@example.com`, 'Fictional Search Admin', 'administrator');
    await page.goto(`/admin/organization/group/?id=${KITCHEN}`);
    const section = page.locator('[data-coordinator-access]');
    const emailBox = section.locator('[data-coordinator-email]');
    const candidateBox = section.locator('[data-coordinator-candidate]');
    const candidateText = section.locator('[data-coordinator-candidate-text]');
    await expect(section).toBeVisible({ timeout: 20_000 });

    await hold(page, 'coordinator-search');
    await emailBox.fill(`${firstUid}@example.com`);
    await section.getByRole('button', { name: 'Find account' }).click();
    await waitHeld(page, 'coordinator-search');
    await emailBox.fill(`${secondUid}@example.com`);
    await section.getByRole('button', { name: 'Find account' }).click();
    await waitHeld(page, 'coordinator-search', 2);
    await releaseOne(page, 'coordinator-search');
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await expect(candidateBox).toBeHidden();
    await expect(section).not.toContainText('Fictional Search A');
    await releaseOne(page, 'coordinator-search');
    await expect(candidateText).toContainText('Fictional Search B');
    await release(page, 'coordinator-search');

    // Changing the email withdraws the candidate; nothing can be granted to it.
    await emailBox.fill(`${firstUid}@example.com`);
    await expect(candidateBox).toBeHidden();
    await expect(candidateText).toHaveText('');

    // A search interrupted by an access check resumes once access is confirmed unchanged.
    await hold(page, 'coordinator-search');
    await section.getByRole('button', { name: 'Find account' }).click();
    await waitHeld(page, 'coordinator-search');
    await holdAccessCheck(page);
    await expect(section).toBeHidden();
    await release(page, 'coordinator-search');
    await releaseAccessCheck(page);
    await expect(section).toBeVisible();
    await expect(candidateText).toContainText('Fictional Search A');

    // Durations are validated, never replaced by the default.
    await section.locator('[data-coordinator-days]').fill('0');
    await section.locator('[data-coordinator-grant]').click();
    await expect(section.locator('[data-coordinator-status]')).toHaveText('Enter a whole number of days from 1 to 400.');
    await section.locator('[data-coordinator-days]').fill('401');
    await section.locator('[data-coordinator-grant]').click();
    await expect(section.locator('[data-coordinator-status]')).toHaveText('Enter a whole number of days from 1 to 400.');
    expect(await getDocument(`organizationGrants/${firstUid}__${KITCHEN}`)).toBeNull();
    await section.locator('[data-coordinator-days]').fill('30');
    await section.locator('[data-coordinator-grant]').click();
    await expect(section.locator(`[data-coordinator-row="${firstUid}"]`)).toHaveAttribute('data-coordinator-state', 'active');
    const grant = (await getDocument(`organizationGrants/${firstUid}__${KITCHEN}`))!;
    const days = (Date.parse(String(grant.expiresAt)) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
    expect(grant).toMatchObject({ capabilities: ['review-interest'], version: 1 });
    expect(await getDocument(`organizationGrants/${secondUid}__${KITCHEN}`)).toBeNull();
    await deleteDocument(`organizationGrants/${firstUid}__${KITCHEN}`);
  });

  test('an administrator switch during a grant cannot write under either identity; the new administrator decides afresh', async ({ page, browser }) => {
    const stamp = Date.now();
    const targetUid = `fictional-switch-target-${stamp}`;
    await seedUser(targetUid, `${targetUid}@example.com`, 'Fictional Switch Target');
    const secondEmail = `coord-switch-admin-b-${stamp}@example.com`;
    const other = await newPage(browser, { width: 1280, height: 900 });
    const secondAdmin = await signInWithRole(other, secondEmail, 'Fictional Admin B', 'administrator');
    await other.context().close();

    const firstAdmin = await signInWithRole(page, `coord-switch-admin-a-${stamp}@example.com`, 'Fictional Admin A', 'administrator');
    await page.goto(`/admin/organization/group/?id=${KITCHEN}`);
    const section = page.locator('[data-coordinator-access]');
    await expect(section).toBeVisible({ timeout: 20_000 });
    await section.locator('[data-coordinator-email]').fill(`${targetUid}@example.com`);
    await section.getByRole('button', { name: 'Find account' }).click();
    await expect(section.locator('[data-coordinator-candidate-text]')).toContainText('Fictional Switch Target');

    await hold(page, 'coordinator-start');
    await section.locator('[data-coordinator-grant]').click();
    await waitHeld(page, 'coordinator-start');
    await signOut(page);
    await expect(section).toBeHidden();
    await signInHere(page, secondEmail, 'Fictional Admin B');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'administrator', null, { timeout: 15_000 });
    await expect(section).toBeVisible({ timeout: 20_000 });
    await expect(section.locator('[data-coordinator-candidate]')).toBeHidden();
    await release(page, 'coordinator-start');
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(await getDocument(`organizationGrants/${targetUid}__${KITCHEN}`)).toBeNull();
    await expect(section.locator('[data-coordinator-status]')).not.toContainText('granted');
    await expect(section.locator('[data-coordinator-grant]')).toHaveText('Grant coordinator access');

    // The second administrator chooses deliberately; the audit names them.
    await section.locator('[data-coordinator-email]').fill(`${targetUid}@example.com`);
    await section.getByRole('button', { name: 'Find account' }).click();
    await section.locator('[data-coordinator-grant]').click();
    await expect(section.locator(`[data-coordinator-row="${targetUid}"]`)).toHaveAttribute('data-coordinator-state', 'active');
    const grant = (await getDocument(`organizationGrants/${targetUid}__${KITCHEN}`))!;
    expect(grant).toMatchObject({ version: 1, capabilities: ['review-interest'] });
    const audit = await getDocument(`organizationAudits/${String(grant.lastAuditId)}`);
    expect(audit).toMatchObject({ byUid: secondAdmin, targetId: `${targetUid}__${KITCHEN}` });
    expect(audit?.byUid).not.toBe(firstAdmin);
    await deleteDocument(`organizationGrants/${targetUid}__${KITCHEN}`);
  });

  test('access checks during grant, removal and renewal: writes are reconciled, unstarted changes are not made', async ({ page }) => {
    const stamp = Date.now();
    const targetUid = `fictional-recheck-target-${stamp}`;
    await seedUser(targetUid, `${targetUid}@example.com`, 'Fictional Recheck Target');
    const adminUid = await signInWithRole(page, `coord-recheck-admin-${stamp}@example.com`, 'Fictional Recheck Admin', 'administrator');
    await page.goto(`/admin/organization/group/?id=${KITCHEN}`);
    const section = page.locator('[data-coordinator-access]');
    const row = section.locator(`[data-coordinator-row="${targetUid}"]`);
    const grantPath = `organizationGrants/${targetUid}__${KITCHEN}`;
    await expect(section).toBeVisible({ timeout: 20_000 });
    page.on('dialog', (dialog) => void dialog.accept());

    /** Holds the write's result, runs an access check over it, then lets both finish. */
    const writeDuringCheck = async (click: () => Promise<void>) => {
      await hold(page, 'coordinator-write');
      await click();
      await waitHeld(page, 'coordinator-write');
      await holdAccessCheck(page);
      await expect(section).toBeHidden();
      await release(page, 'coordinator-write');
      await releaseAccessCheck(page);
      await expect(section).toBeVisible();
    };

    try {
      await section.locator('[data-coordinator-email]').fill(`${targetUid}@example.com`);
      await section.getByRole('button', { name: 'Find account' }).click();
      await expect(section.locator('[data-coordinator-candidate]')).toBeVisible();
      await writeDuringCheck(() => section.locator('[data-coordinator-grant]').click());
      await expect(row).toHaveAttribute('data-coordinator-state', 'active');
      expect(await getDocument(grantPath)).toMatchObject({ status: 'active', version: 1 });

      await writeDuringCheck(() => row.locator('[data-coordinator-remove]').click());
      await expect(row).toHaveAttribute('data-coordinator-state', 'removed');
      expect(await getDocument(grantPath)).toMatchObject({ status: 'revoked', version: 2 });

      await writeDuringCheck(() => row.locator('[data-coordinator-renew]').click());
      await expect(row).toHaveAttribute('data-coordinator-state', 'active');
      const renewed = (await getDocument(grantPath))!;
      expect(renewed).toMatchObject({ status: 'active', version: 3, capabilities: ['review-interest'] });
      expect(await getDocument(`organizationAudits/${String(renewed.lastAuditId)}`)).toMatchObject({ byUid: adminUid });

      // A removal whose access is being rechecked before it starts is not made at all.
      await hold(page, 'coordinator-start');
      await row.locator('[data-coordinator-remove]').click();
      await waitHeld(page, 'coordinator-start');
      await holdAccessCheck(page);
      await release(page, 'coordinator-start');
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
      await releaseAccessCheck(page);
      await expect(section).toBeVisible();
      await expect(section.locator('[data-coordinator-status]')).toContainText('nothing was changed');
      expect(await getDocument(grantPath)).toMatchObject({ status: 'active', version: 3 });
      await expect(row).toHaveAttribute('data-coordinator-state', 'active');
      await expect(row.locator('[data-coordinator-remove]')).toBeEnabled();
    } finally {
      await deleteDocument(grantPath);
    }
  });

  test('coordinator grants beyond the first page can be listed and managed', async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = Date.now();
    const group = 'local-paging';
    const holders = Array.from({ length: 101 }, (_, index) => `fictional-pager-${stamp}-${String(index).padStart(3, '0')}`);
    for (let start = 0; start < holders.length; start += 25) {
      await Promise.all(holders.slice(start, start + 25).map((uid) => seedGrant(uid, group, ['review-interest'])));
    }
    // Unrelated grants for the same group never take a place in the list.
    await seedGrant(`fictional-pager-${stamp}-config`, group, ['read-group-config']);
    try {
      await signInWithRole(page, `coord-pager-admin-${stamp}@example.com`, 'Fictional Pager Admin', 'administrator');
      await page.goto(`/admin/organization/group/?id=${group}`);
      const section = page.locator('[data-coordinator-access]');
      const rows = section.locator('[data-coordinator-row]');
      await expect(section).toBeVisible({ timeout: 20_000 });
      await expect(rows).toHaveCount(100, { timeout: 20_000 });
      await expect(section.locator('[data-coordinator-status]')).toHaveText('100 website coordinator records shown. More are available.');
      await section.locator('[data-coordinator-more]').click();
      await expect(rows).toHaveCount(101);
      await expect(section.locator('[data-coordinator-more]')).toBeHidden();
      const last = section.locator(`[data-coordinator-row="${holders[100]}"]`);
      page.on('dialog', (dialog) => void dialog.accept());
      await last.locator('[data-coordinator-remove]').click();
      await expect(last).toHaveAttribute('data-coordinator-state', 'removed');
      await expect(rows).toHaveCount(101);
      expect(await getDocument(`organizationGrants/${holders[100]}__${group}`)).toMatchObject({ status: 'revoked', version: 2 });
      await expect(section).not.toContainText(`fictional-pager-${stamp}-config`);
    } finally {
      for (let start = 0; start < holders.length; start += 25) {
        await Promise.all(holders.slice(start, start + 25).map((uid) => deleteDocument(`organizationGrants/${uid}__${group}`)));
      }
      await deleteDocument(`organizationGrants/fictional-pager-${stamp}-config__${group}`);
    }
  });

  test('a stale tab cannot apply sharing to a newer request; the member decides again', async ({ browser }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const email = `stale-sharing-${stamp}@example.com`;
    const tabA = await newPage(browser, { width: 1280, height: 900 });
    try {
      await signInAs(tabA, email, 'Fictional Stale Member');
      const uid = await uidFor(email, 'Fictional Stale Member');
      const tabB = await tabA.context().newPage();
      tabB.on('dialog', (dialog) => void dialog.accept());
      const path_ = `organizationInterests/${uid}__${KITCHEN}`;

      // Tab A reviews a submission with sharing before any request exists.
      await tabA.goto(`/get-involved/committees/interest/?group=${KITCHEN}`);
      const flowA = tabA.locator('[data-interest-flow]');
      await expect(flowA.locator('[data-interest-step="choose"]')).toBeVisible();
      await flowA.getByLabel(/Help occasionally/).check();
      await flowA.locator('[data-interest-share]').check();
      await flowA.getByRole('button', { name: 'Review' }).click();
      await expect(flowA.locator('[data-interest-review-sharing]')).toContainText(email);

      // Tab B submits without sharing, then withdraws.
      await tabB.goto(`/get-involved/committees/interest/?group=${KITCHEN}`);
      const flowB = tabB.locator('[data-interest-flow]');
      await expect(flowB.locator('[data-interest-step="choose"]')).toBeVisible();
      await flowB.getByLabel(/Participate regularly/).check();
      await flowB.getByRole('button', { name: 'Review' }).click();
      await flowB.locator('[data-interest-submit]').click();
      await expect(flowB.locator('[data-interest-step="done"]')).toBeVisible();
      await tabB.goto('/account/');
      await tabB.locator(`[data-my-committee="${KITCHEN}"] [data-withdraw-interest]`).click();
      await expect(tabB.locator(`[data-my-committee="${KITCHEN}"]`)).toHaveAttribute('data-interest-status', 'withdrawn');
      expect(await getDocument(path_)).toMatchObject({ status: 'withdrawn', version: 2, coordinatorSharing: false });

      // Tab A's consent belongs to a review of no request at all: it is refused and asked again.
      await flowA.locator('[data-interest-submit]').click();
      await expect(tabA.locator('[data-interest-message]')).toContainText('changed in another tab');
      await expect(flowA.locator('[data-interest-step="choose"]')).toBeVisible();
      await expect(flowA.locator('[data-interest-share]')).not.toBeChecked();
      expect(await getDocument(path_)).toMatchObject({ status: 'withdrawn', version: 2, coordinatorSharing: false, contactEmail: null });

      // Tab B resubmits without sharing. Tab A's My committees still shows the earlier revision.
      await tabA.goto('/account/');
      const rowA = tabA.locator(`[data-my-committee="${KITCHEN}"]`);
      await expect(rowA).toHaveAttribute('data-interest-status', 'withdrawn');
      await tabB.goto(`/get-involved/committees/interest/?group=${KITCHEN}`);
      await expect(flowB.locator('[data-interest-step="choose"]')).toBeVisible();
      await flowB.getByLabel(/Help occasionally/).check();
      await flowB.getByRole('button', { name: 'Review' }).click();
      await flowB.locator('[data-interest-submit]').click();
      await expect(flowB.locator('[data-interest-step="done"]')).toBeVisible();
      expect(await getDocument(path_)).toMatchObject({ status: 'submitted', version: 3, coordinatorSharing: false });
      await tabB.goto('/account/');
      const rowB = tabB.locator(`[data-my-committee="${KITCHEN}"]`);
      await expect(rowB.locator('[data-interest-sharing]')).toHaveAttribute('data-interest-sharing', 'not-shared');

      // Tab A now loads revision 3; tab B withdraws and resubmits again (revision 5), then tab A shares.
      await tabA.reload();
      await expect(rowA.locator('[data-share-interest]')).toBeVisible();
      await rowB.locator('[data-withdraw-interest]').click();
      await expect(rowB).toHaveAttribute('data-interest-status', 'withdrawn');
      await tabB.goto(`/get-involved/committees/interest/?group=${KITCHEN}`);
      await flowB.getByLabel(/Help occasionally/).check();
      await flowB.getByRole('button', { name: 'Review' }).click();
      await flowB.locator('[data-interest-submit]').click();
      await expect(flowB.locator('[data-interest-step="done"]')).toBeVisible();
      expect(await getDocument(path_)).toMatchObject({ status: 'submitted', version: 5, coordinatorSharing: false });

      await rowA.locator('[data-share-interest]').click();
      await expect(tabA.locator('[data-my-committees-status]')).toContainText('changed in another tab');
      await expect(rowA.locator('[data-interest-sharing]')).toHaveAttribute('data-interest-sharing', 'not-shared');
      expect(await getDocument(path_)).toMatchObject({ status: 'submitted', version: 5, coordinatorSharing: false, contactName: null });

      // A deliberate new decision on the current revision applies.
      await rowA.locator('[data-share-interest]').click();
      await expect(rowA.locator('[data-interest-sharing]')).toHaveAttribute('data-interest-sharing', 'shared');
      expect(await getDocument(path_)).toMatchObject({ version: 6, coordinatorSharing: true, contactEmail: email });
    } finally {
      await tabA.context().close();
    }
  });

  test('queue lifecycle: interrupted reads, group switches, paging, account switch, operations off and expiry', async ({ page }) => {
    test.setTimeout(180_000);
    const stamp = Date.now();
    const email = `coordinator-lifecycle-${stamp}@example.com`;
    const otherEmail = `coordinator-lifecycle-other-${stamp}@example.com`;
    const pagedGroup = 'ritual';
    const smallGroup = 'heart-of-the-community';
    const sharedUid = `fictional-shared-${stamp}`;
    const quietUid = `fictional-quiet-${stamp}`;
    const paged = Array.from({ length: 101 }, (_, index) => `fictional-paged-${stamp}-${String(index).padStart(3, '0')}`);
    page.on('dialog', (dialog) => void dialog.accept());

    await signInAs(page, email, 'Fictional Lifecycle');
    const uid = await uidFor(email, 'Fictional Lifecycle');
    await seedGrant(uid, pagedGroup, ['review-interest']);
    await seedGrant(uid, smallGroup, ['review-interest']);
    await patchDocument(`organizationInterests/${sharedUid}__${smallGroup}`, interestFields(sharedUid, smallGroup, { name: 'Fictional Shared', email: `${sharedUid}@example.com` }));
    await patchDocument(`organizationInterests/${quietUid}__${smallGroup}`, interestFields(quietUid, smallGroup, null));
    for (let start = 0; start < paged.length; start += 25) {
      await Promise.all(
        paged.slice(start, start + 25).map((member, offset) =>
          patchDocument(
            `organizationInterests/${member}__${pagedGroup}`,
            interestFields(member, pagedGroup, { name: `Fictional Paged ${start + offset}`, email: `${member}@example.com` }, new Date(Date.now() - (start + offset) * 1000)),
          ),
        ),
      );
    }

    try {
      // Re-enter so grant discovery sees the seeded grants.
      await signOut(page);
      await signInAs(page, email, 'Fictional Lifecycle');
      await page.goto('/admin/organization/interest/');
      const review = page.locator('[data-interest-review]');
      const select = page.locator('[data-interest-group]');
      const rows = page.locator('[data-interest-rows] tr');
      const reviewStatus = page.locator('[data-interest-review-status]');
      await expect(review).toBeVisible({ timeout: 20_000 });
      await expect(select.locator('option')).toHaveCount(3);
      await expect(select).toHaveValue('');

      await select.selectOption(smallGroup);
      await expect(page.locator(`[data-interest-row="${sharedUid}"]`)).toBeVisible();
      await expect(rows).toHaveCount(1);

      // An access check that starts during a read hides the queue; unchanged access resumes the read.
      await page.waitForFunction(() => Boolean(window.__1907OrganizationAccessDelay));
      await hold(page, 'admin-review');
      await select.selectOption(pagedGroup);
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
      await expect(reviewStatus).toHaveText('100 requests shown. More are available.', { timeout: 15_000 });
      await expect(rows).toHaveCount(100);
      await page.locator('[data-interest-more]').click();
      await expect(reviewStatus).toHaveText('101 requests shown.');
      await expect(rows).toHaveCount(101);

      // Switching groups during outstanding reads shows only the last group chosen.
      await hold(page, 'admin-review');
      await select.selectOption(smallGroup);
      await waitHeld(page, 'admin-review');
      await select.selectOption(pagedGroup);
      await waitHeld(page, 'admin-review', 2);
      await select.selectOption(smallGroup);
      await waitHeld(page, 'admin-review', 3);
      await release(page, 'admin-review');
      await expect(reviewStatus).toHaveText('1 request shown.');
      await expect(rows).toHaveCount(1);
      await expect(page.locator('main')).not.toContainText('Fictional Paged');

      // Operations switched off: the queue closes and says why.
      await patchDocument('organizationSettings/control', { enabled: false });
      try {
        await revalidate(page);
        await expect(page.locator('[data-interest-unavailable]')).toBeVisible({ timeout: 20_000 });
        await expect(review).toBeHidden();
        await expect(rows).toHaveCount(0);
      } finally {
        await patchDocument('organizationSettings/control', { enabled: true });
      }
      await revalidate(page);
      await expect(review).toBeVisible({ timeout: 20_000 });

      // An account switch during an outstanding read leaves nothing for the next account.
      await select.selectOption(pagedGroup);
      await expect(rows).toHaveCount(100);
      await hold(page, 'admin-review');
      await page.locator('[data-interest-refresh]').click();
      await waitHeld(page, 'admin-review');
      await signOut(page);
      await expect(rows).toHaveCount(0);
      await signInHere(page, otherEmail, 'Fictional Other Account');
      await release(page, 'admin-review');
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
      await expect(rows).toHaveCount(0);
      await expect(review).toBeHidden();
      await expect(page.locator('main')).not.toContainText('Fictional Paged');
      await page.goto('/admin/organization/interest/');
      await expect(page.locator('[data-admin-denied], [data-interest-denied]').first()).toBeVisible({ timeout: 20_000 });
      await signOut(page);

      // Expiry while the queue is open removes that group without a focus event.
      await seedGrant(uid, smallGroup, ['review-interest'], new Date(Date.now() + 12_000));
      await signInAs(page, email, 'Fictional Lifecycle');
      await page.goto('/admin/organization/interest/');
      await expect(review).toBeVisible({ timeout: 20_000 });
      await select.selectOption(smallGroup);
      await expect(page.locator(`[data-interest-row="${sharedUid}"]`)).toBeVisible();
      await expect(select.locator(`option[value="${smallGroup}"]`)).toHaveCount(0, { timeout: 25_000 });
      await expect(page.locator(`[data-interest-row="${sharedUid}"]`)).toHaveCount(0);
      await expect(select.locator(`option[value="${pagedGroup}"]`)).toHaveCount(1);
    } finally {
      await deleteDocument(`organizationInterests/${sharedUid}__${smallGroup}`);
      await deleteDocument(`organizationInterests/${quietUid}__${smallGroup}`);
      for (let start = 0; start < paged.length; start += 25) {
        await Promise.all(paged.slice(start, start + 25).map((member) => deleteDocument(`organizationInterests/${member}__${pagedGroup}`)));
      }
      await deleteDocument(`organizationGrants/${uid}__${pagedGroup}`);
      await deleteDocument(`organizationGrants/${uid}__${smallGroup}`);
    }
  });
});
