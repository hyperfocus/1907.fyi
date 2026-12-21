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
