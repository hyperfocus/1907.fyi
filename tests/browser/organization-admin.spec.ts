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
});
