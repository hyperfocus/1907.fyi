import { expect, test, type Page } from '@playwright/test';
import { initializeApp, getApps, deleteApp, type FirebaseApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  signInWithCredential,
  type Auth,
} from 'firebase/auth';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';
import path from 'node:path';
import fs from 'node:fs';

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const ARTIFACTS = path.resolve('tmp/b5a-screenshots');

let app: FirebaseApp;
let auth: Auth;

function requireEmulators() {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('Browser tests require Auth and Firestore emulator hosts.');
  }
  expect(process.env.PUBLIC_FIREBASE_PROJECT_ID).toBe(BROWSER_EMULATOR_PROJECT_ID);
  expect(process.env.PUBLIC_ORGANIZATION_OPERATIONS).toBe('true');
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
  await page.evaluate(async () => {
    const api = window.__1907TestAuth;
    if (!api) throw new Error('__1907TestAuth missing');
    await api.signOutCurrentUser();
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

function encodeFirestoreValue(value: unknown): Record<string, unknown> {
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return { integerValue: String(value) };
  if (value === null) return { nullValue: null };
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map((item) => encodeFirestoreValue(item)) } };
  }
  if (typeof value === 'object' && value && 'timestampValue' in (value as object)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'object' && value) {
    return {
      mapValue: {
        fields: Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, encodeFirestoreValue(child)]),
        ),
      },
    };
  }
  return { stringValue: String(value) };
}

async function patchDocument(docPath: string, fields: Record<string, unknown>) {
  const [host, port] = FIRESTORE_HOST.split(':');
  const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const response = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: 'Bearer owner',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encodeFirestoreValue(value)])),
    }),
  });
  if (!response.ok) {
    throw new Error(`Failed to patch ${docPath}: ${response.status} ${await response.text()}`);
  }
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
    throw new Error(`Failed to set role: ${response.status} ${await response.text()}`);
  }
}

/** Match users-admin: browser creates a valid profile first, then elevate via emulator REST. */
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
  return cred.user.uid;
}

function groupFields(input: {
  groupId: string;
  classification: string;
  name: string | null;
  recognition: string;
  operatingStatus: string;
  localSummary: string | null;
}) {
  return {
    groupId: input.groupId,
    classification: input.classification,
    name: input.name,
    localSummary: input.localSummary,
    recognition: input.recognition,
    operatingStatus: input.operatingStatus,
    recruitment: {
      status: 'not-configured',
      modes: [],
      opensOn: null,
      closesOn: null,
    },
    verificationStatus: 'unverified',
    verifiedDate: null,
    verifiedVersion: null,
    evidenceId: null,
    reviewBy: null,
    publication: 'private',
    approvedVersion: null,
    version: 1,
    lastAuditId: 'oa_seed',
    createdAt: { timestampValue: new Date().toISOString() },
    updatedAt: { timestampValue: new Date().toISOString() },
  };
}

async function seedSyntheticGroups() {
  await patchDocument('organizationSettings/control', { enabled: true });
  await patchDocument(
    'organizationGroups/activities',
    groupFields({
      groupId: 'activities',
      classification: 'standing-committee',
      name: null,
      recognition: 'established-by-general-laws',
      operatingStatus: 'active',
      localSummary: 'Synthetic local note for Activities overlay.',
    }),
  );
  await patchDocument(
    'organizationGroups/local-technology',
    groupFields({
      groupId: 'local-technology',
      classification: 'local-committee',
      name: 'Technology',
      recognition: 'proposed',
      operatingStatus: 'inactive',
      localSummary:
        'Digital tools, accessibility, process modernization, infrastructure and event support; coordinate with Communications where agreed.',
    }),
  );
  await patchDocument(
    'organizationGroups/local-community-volunteer',
    groupFields({
      groupId: 'local-community-volunteer',
      classification: 'member-initiative',
      name: 'Community Volunteer',
      recognition: 'not-sought',
      operatingStatus: 'active',
      localSummary:
        'Independent member-led initiative for external service. May coordinate reporting with Heart of the Community. Not an official lodge committee.',
    }),
  );
}

test.describe('organization administration (B5a)', () => {
  test.beforeAll(async () => {
    requireEmulators();
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    for (const existing of getApps()) await deleteApp(existing);
    app = initializeApp({
      apiKey: 'demo',
      projectId: PROJECT_ID,
      appId: '1:demo:web:org-admin',
    });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    if (app) await deleteApp(app);
  });

  test('administrator sees standing overlays and synthetic groups; member is denied', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();

    await signInWithRole(page, `org-admin-b5a-${stamp}@example.com`, 'Org Admin', 'administrator');

    await page.goto('/admin/organization/groups/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#organization-group-list')).toContainText('Activities', { timeout: 15_000 });
    await expect(page.locator('#organization-group-list')).toContainText('No local configuration');
    await expect(page.locator('#organization-group-list')).toContainText('Technology');
    await expect(page.locator('#organization-group-list')).toContainText('Community Volunteer');
    await page.screenshot({
      path: path.join(ARTIFACTS, 'b5a-groups-desktop.png'),
      fullPage: true,
    });

    await page.setViewportSize({ width: 320, height: 720 });
    await page.screenshot({
      path: path.join(ARTIFACTS, 'b5a-groups-320.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('Technology');
    await page.screenshot({
      path: path.join(ARTIFACTS, 'b5a-technology-group.png'),
      fullPage: true,
    });

    await page.goto('/admin/organization/group/?id=local-community-volunteer');
    await expect(page.locator('#org-group-name')).toHaveValue('Community Volunteer');
    await page.screenshot({
      path: path.join(ARTIFACTS, 'b5a-community-volunteer.png'),
      fullPage: true,
    });

    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-settings-model')).toHaveValue('unknown');

    await signOut(page);
    await signInWithRole(page, `org-member-b5a-${stamp}@example.com`, 'Org Member', 'member');
    await page.goto('/admin/organization/groups/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-admin-ready]')).toBeHidden();
  });

  test('scoped grant can open permitted group and is denied elsewhere', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    const uid = await signInWithRole(page, `org-coord-b5a-${stamp}@example.com`, 'Org Coordinator', 'member');
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config', 'manage-group-config'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_grant',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    // Re-enter so grant discovery runs after the grant document exists.
    await signOut(page);
    await signInAs(page, `org-coord-b5a-${stamp}@example.com`, 'Org Coordinator');
    await page.waitForFunction(() => window.__1907AuthSession?.role === 'member', null, { timeout: 15_000 });

    await page.goto('/admin/organization/groups/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#organization-admin-status')).toContainText(/Loaded|Technology|permitted/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#organization-group-list')).toContainText('Technology', { timeout: 15_000 });
    await expect(page.locator('#organization-group-list')).not.toContainText('Community Volunteer');

    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-recognition')).toBeDisabled();

    await page.goto('/admin/organization/group/?id=local-community-volunteer');
    await expect(page.locator('#organization-group-denied')).toBeVisible({ timeout: 15_000 });

    await page.goto('/admin/organization/settings/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 15_000 });

    await page.goto('/admin/announcements/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 15_000 });
  });

  test('saves a verified standing overlay with new evidence; ordinary edit lowers without re-verify', async ({
    page,
  }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-save-${stamp}@example.com`, 'Org Save Admin', 'administrator');

    await page.goto('/admin/organization/group/?id=communications');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await page.fill('#org-group-summary', 'Local overlay note for Communications.');
    await page.selectOption('#org-group-verification', 'verified');
    await page.fill('#org-group-verified-date', '2026-12-18');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Synthetic minutes reference for Communications overlay.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Editing/i, { timeout: 20_000 });
    await expect(page.locator('#org-group-evidence-id')).not.toHaveValue('');
    await expect(page.locator('#org-group-verification')).toHaveValue('verified');

    await page.fill('#org-group-summary', 'Material change without re-verify.');
    await page.locator('#org-group-reverify').uncheck();
    await page.locator('#org-group-reapprove').uncheck();
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Editing|needs/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#org-group-verification')).toHaveValue('needs-review');
  });

  test('clears private group form on sign-out and account switch', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await signInWithRole(page, `org-admin-switch-${stamp}@example.com`, 'Org Switch Admin', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('Technology');

    await signOut(page);
    await expect(page.locator('#organization-group-form')).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('');

    await signInWithRole(page, `org-member-switch-${stamp}@example.com`, 'Org Switch Member', 'member');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('');
    await expect(
      page.locator('[data-admin-denied]:not([hidden]), #organization-group-denied:not([hidden])'),
    ).toBeVisible({ timeout: 15_000 });
  });

  test('revoked grant loses delegated group access and clears private DOM', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    const uid = await signInWithRole(page, `org-coord-revoke-${stamp}@example.com`, 'Org Revoke', 'member');
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config', 'manage-group-config'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_grant',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signOut(page);
    await signInAs(page, `org-coord-revoke-${stamp}@example.com`, 'Org Revoke');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('Technology');

    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config', 'manage-group-config'],
      status: 'revoked',
      expiresAt: { timestampValue: expires },
      revokedAt: { timestampValue: new Date().toISOString() },
      version: 2,
      lastAuditId: 'oa_revoked',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    // Revalidate without focus — covers the active-page revocation path.
    await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await expect(page.locator('#organization-group-form')).toBeHidden({ timeout: 20_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('');
    await expect(page.locator('[data-org-current-evidence]')).toHaveText('');
  });

  test('expired grant clears the open form without a focus event', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    const uid = await signInWithRole(page, `org-coord-expire-${stamp}@example.com`, 'Org Expire', 'member');
    const expires = new Date(Date.now() + 2_500).toISOString();
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config', 'manage-group-config'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_grant',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signOut(page);
    await signInAs(page, `org-coord-expire-${stamp}@example.com`, 'Org Expire');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('Technology');
    // Wait for the scheduled expiry wakeup — do not dispatch focus.
    await expect(page.locator('#organization-group-form')).toBeHidden({ timeout: 20_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('');
  });

  test('rejects verified save when observed date is after verified date without writing evidence', async ({
    page,
  }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await signInWithRole(page, `org-admin-date-${stamp}@example.com`, 'Org Date Admin', 'administrator');
    await page.goto('/admin/organization/group/?id=communications');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await page.fill('#org-group-summary', 'Overlay with mismatched dates.');
    await page.selectOption('#org-group-verification', 'verified');
    await page.fill('#org-group-verified-date', '2026-12-01');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Minutes after the verified date.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/Evidence observed date/i, {
      timeout: 15_000,
    });
    // Validation failed before reserving/writing a new evidence document.
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
  });

  test('same-access revalidation keeps a dirty draft and reserved evidence id', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await signInWithRole(page, `org-admin-draft-${stamp}@example.com`, 'Org Draft Admin', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await page.fill('#org-group-summary', 'Unsaved draft that must survive revalidation.');
    await page.evaluate(() => {
      const pending = document.getElementById('org-group-pending-evidence-id');
      if (pending instanceof HTMLInputElement) pending.value = 'ev_retry_keep_me';
    });
    await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-summary')).toHaveValue('Unsaved draft that must survive revalidation.');
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('ev_retry_keep_me');
  });

  test('read-only grant cannot save group configuration', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    const uid = await signInWithRole(page, `org-readonly-${stamp}@example.com`, 'Org Readonly', 'member');
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_ro',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signOut(page);
    await signInAs(page, `org-readonly-${stamp}@example.com`, 'Org Readonly');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-save')).toBeDisabled();
    await expect(page.locator('#org-group-summary')).toBeDisabled();
  });

  test('Trustee settings stay unknown until verified and warn on dependents', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 2,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signInWithRole(page, `org-admin-trustee-${stamp}@example.com`, 'Org Trustee Admin', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-settings-model')).toHaveValue('unknown');
    await expect(page.locator('[data-org-settings-dependents]')).toContainText('2');
  });
});
