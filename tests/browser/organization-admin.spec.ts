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

async function deleteDocument(docPath: string) {
  const [host, port] = FIRESTORE_HOST.split(':');
  const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const response = await fetch(url, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Failed to delete ${docPath}: ${response.status} ${await response.text()}`);
  }
}

function decodeFirestoreValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if ('stringValue' in record) return record.stringValue;
  if ('integerValue' in record) return Number(record.integerValue);
  if ('booleanValue' in record) return record.booleanValue;
  if ('nullValue' in record) return null;
  if ('timestampValue' in record) return record.timestampValue;
  if ('mapValue' in record) {
    const fields = ((record.mapValue as { fields?: Record<string, unknown> }).fields ?? {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(fields).map(([key, child]) => [key, decodeFirestoreValue(child)]));
  }
  if ('arrayValue' in record) {
    const values = ((record.arrayValue as { values?: unknown[] }).values ?? []) as unknown[];
    return values.map((item) => decodeFirestoreValue(item));
  }
  return value;
}

async function getDocument(docPath: string): Promise<Record<string, unknown> | null> {
  const [host, port] = FIRESTORE_HOST.split(':');
  const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer owner' },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Failed to get ${docPath}: ${response.status} ${await response.text()}`);
  }
  const payload = (await response.json()) as { fields?: Record<string, unknown> };
  return Object.fromEntries(
    Object.entries(payload.fields ?? {}).map(([key, value]) => [key, decodeFirestoreValue(value)]),
  );
}

async function listCollectionDocuments(collectionId: string): Promise<Record<string, unknown>[]> {
  const [host, port] = FIRESTORE_HOST.split(':');
  const documents: Record<string, unknown>[] = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ pageSize: '300' });
    if (pageToken) params.set('pageToken', pageToken);
    const url = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${collectionId}?${params}`;
    const response = await fetch(url, {
      headers: { Authorization: 'Bearer owner' },
    });
    if (response.status === 404) return documents;
    if (!response.ok) {
      throw new Error(`Failed to list ${collectionId}: ${response.status} ${await response.text()}`);
    }
    const payload = (await response.json()) as {
      documents?: { name?: string; fields?: Record<string, unknown> }[];
      nextPageToken?: string;
    };
    for (const doc of payload.documents ?? []) {
      const id = doc.name?.split('/').pop() ?? '';
      documents.push({
        id,
        ...Object.fromEntries(
          Object.entries(doc.fields ?? {}).map(([key, value]) => [key, decodeFirestoreValue(value)]),
        ),
      });
    }
    pageToken = payload.nextPageToken ?? '';
  } while (pageToken);
  return documents;
}

async function listEvidenceDocuments(): Promise<Record<string, unknown>[]> {
  return listCollectionDocuments('organizationEvidence');
}

async function countEvidenceForTarget(targetId: string): Promise<number> {
  return (await listEvidenceDocuments()).filter((row) => row.targetId === targetId).length;
}

async function listAuditDocuments(): Promise<Record<string, unknown>[]> {
  return listCollectionDocuments('organizationAudits');
}

async function countAuditsForTarget(targetId: string): Promise<number> {
  return (await listAuditDocuments()).filter((row) => row.targetId === targetId).length;
}

async function armEvidenceDelay(page: Page, kind: 'reads' | 'writes') {
  await page.waitForFunction(() => Boolean(window.__1907OrganizationEvidenceDelay));
  await page.evaluate((which) => {
    const gate = window.__1907OrganizationEvidenceDelay;
    if (!gate) throw new Error('evidence delay hook missing');
    if (which === 'reads') gate.holdReads = true;
    else gate.holdWrites = true;
  }, kind);
}

async function waitForEvidenceDelayArmed(page: Page, kind: 'reads' | 'writes') {
  await page.waitForFunction(
    (which) => {
      const gate = window.__1907OrganizationEvidenceDelay;
      return which === 'reads' ? Boolean(gate?.readWaiting) : Boolean(gate?.writeWaiting);
    },
    kind,
    { timeout: 15_000 },
  );
}

async function releaseEvidenceDelay(page: Page, kind: 'reads' | 'writes') {
  await page.evaluate((which) => {
    const gate = window.__1907OrganizationEvidenceDelay;
    if (!gate) throw new Error('evidence delay hook missing');
    if (which === 'reads') gate.releaseReads();
    else gate.releaseWrites();
  }, kind);
}

async function armTargetWriteDelay(page: Page) {
  await page.waitForFunction(() => Boolean(window.__1907OrganizationEvidenceDelay));
  await page.evaluate(() => {
    const gate = window.__1907OrganizationEvidenceDelay;
    if (!gate) throw new Error('evidence delay hook missing');
    gate.holdTargetWrites = true;
  });
}

async function waitForTargetWriteDelayArmed(page: Page) {
  await page.waitForFunction(() => Boolean(window.__1907OrganizationEvidenceDelay?.targetWriteWaiting), null, {
    timeout: 15_000,
  });
}

async function releaseTargetWriteDelay(page: Page) {
  await page.evaluate(() => {
    const gate = window.__1907OrganizationEvidenceDelay;
    if (!gate) throw new Error('evidence delay hook missing');
    gate.releaseTargetWrites();
  });
}

async function armTargetResponseDelay(page: Page) {
  await page.waitForFunction(() => Boolean(window.__1907OrganizationEvidenceDelay));
  await page.evaluate(() => {
    const gate = window.__1907OrganizationEvidenceDelay;
    if (!gate) throw new Error('evidence delay hook missing');
    gate.holdTargetResponses = true;
  });
}

async function waitForTargetResponseDelayArmed(page: Page) {
  await page.waitForFunction(() => Boolean(window.__1907OrganizationEvidenceDelay?.targetResponseWaiting), null, {
    timeout: 15_000,
  });
}

async function releaseTargetResponseDelay(page: Page) {
  await page.evaluate(() => {
    const gate = window.__1907OrganizationEvidenceDelay;
    if (!gate) throw new Error('evidence delay hook missing');
    gate.releaseTargetResponses();
  });
}

async function armAccessCheckDelay(page: Page) {
  await page.waitForFunction(() => Boolean(window.__1907OrganizationAccessDelay));
  await page.evaluate(() => {
    const gate = window.__1907OrganizationAccessDelay;
    if (!gate) throw new Error('access delay hook missing');
    gate.holdChecks = true;
  });
}

async function waitForAccessCheckDelayArmed(page: Page) {
  await page.waitForFunction(() => Boolean(window.__1907OrganizationAccessDelay?.checkWaiting), null, {
    timeout: 15_000,
  });
}

async function releaseAccessCheckDelay(page: Page) {
  await page.evaluate(() => {
    const gate = window.__1907OrganizationAccessDelay;
    if (!gate) throw new Error('access delay hook missing');
    gate.releaseChecks();
  });
}

async function revalidateOrganizationAccess(page: Page) {
  await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
  await page.evaluate(() => window.__1907OrganizationRevalidate?.());
}

async function seedLodgeSettings() {
  await patchDocument('organizationSettings/lodge', {
    trusteeModel: 'unknown',
    verificationStatus: 'unverified',
    verifiedDate: null,
    verifiedVersion: null,
    evidenceId: null,
    reviewBy: null,
    activeDependentAssignments: 0,
    lastDependentAssignmentId: null,
    lastDependentAction: null,
    version: 1,
    lastAuditId: 'oa_lodge',
    createdAt: { timestampValue: new Date().toISOString() },
    updatedAt: { timestampValue: new Date().toISOString() },
  });
}

async function waitForTargetWriteDelaySettled(page: Page) {
  await page.waitForFunction(() => window.__1907OrganizationEvidenceDelay?.targetWriteWaiting !== true, null, {
    timeout: 15_000,
  });
}

async function attemptLockedGroupSaveConflicts(page: Page) {
  const pending = await page.locator('#org-group-pending-evidence-id').inputValue();
  const stored = await pendingEvidenceStorage(page);
  expect(pending).not.toBe('');
  await page.locator('#org-group-evidence-clear-pending').dispatchEvent('click');
  await page.locator('#org-group-evidence-supersede').dispatchEvent('click');
  await page.locator('#org-group-reload').dispatchEvent('click');
  await page.locator('#org-evidence-locator').evaluate((node) => {
    const input = node as HTMLInputElement;
    input.value = 'Fresh locator typed during delayed group save.';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#org-group-summary').evaluate((node) => {
    const input = node as HTMLTextAreaElement;
    input.value = 'Fresh summary typed during delayed group save.';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(pending);
  expect(await pendingEvidenceStorage(page)).toEqual(stored);
}

async function attemptLockedSettingsSaveConflicts(page: Page) {
  const pending = await page.locator('#org-settings-pending-evidence-id').inputValue();
  const stored = await pendingEvidenceStorage(page);
  expect(pending).not.toBe('');
  await page.locator('#org-settings-evidence-clear-pending').dispatchEvent('click');
  await page.locator('#org-settings-evidence-supersede').dispatchEvent('click');
  await page.locator('#org-settings-reload').dispatchEvent('click');
  await page.locator('#org-settings-evidence-locator').evaluate((node) => {
    const input = node as HTMLInputElement;
    input.value = 'Fresh locator typed during delayed Trustee save.';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#org-settings-review-by').evaluate((node) => {
    const input = node as HTMLInputElement;
    input.value = '2026-12-19';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue(pending);
  expect(await pendingEvidenceStorage(page)).toEqual(stored);
}

async function releaseReadAndWaitForCallback(page: Page) {
  await releaseEvidenceDelay(page, 'reads');
  await page.waitForFunction(() => window.__1907OrganizationEvidenceDelay?.readWaiting !== true, null, {
    timeout: 15_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
}

function collectOrganizationGroupReads(page: Page): string[] {
  const hits: string[] = [];
  page.on('request', (request) => {
    const haystack = `${request.url()}\n${request.postData() ?? ''}`;
    let decoded: string;
    try {
      decoded = decodeURIComponent(haystack.replace(/\+/g, ' '));
    } catch {
      decoded = haystack;
    }
    if (decoded.includes('organizationGroups') || haystack.includes('organizationGroups')) {
      hits.push(`${haystack}\n${decoded}`);
    }
  });
  return hits;
}

function groupReadsInclude(hits: string[], groupId: string): boolean {
  return hits.some(
    (hit) => hit.includes(`organizationGroups/${groupId}`) || hit.includes(`organizationGroups%2F${groupId}`),
  );
}

async function expectPrivateGroupCleared(page: Page) {
  await expect(page.locator('#organization-group-form')).toBeHidden({ timeout: 15_000 });
  await expect(page.locator('#org-evidence-locator')).toHaveValue('');
  await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
  await expect(page.locator('#org-group-evidence-recovery')).toBeHidden();
  await expect(page.locator('[data-org-evidence-recovery-text]')).toHaveText('');
  expect(await pendingEvidenceStorage(page)).toEqual([]);
}

async function expectPrivateSettingsCleared(page: Page) {
  await expect(page.locator('#organization-settings-form')).toBeHidden({ timeout: 15_000 });
  await expect(page.locator('#org-settings-evidence-locator')).toHaveValue('');
  await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
  await expect(page.locator('#org-settings-evidence-recovery')).toBeHidden();
  expect(await pendingEvidenceStorage(page)).toEqual([]);
}

async function pendingEvidenceStorage(page: Page): Promise<{ key: string; value: string }[]> {
  return page.evaluate(() => {
    const out: { key: string; value: string }[] = [];
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith('1907.org.pendingEvidence')) {
        out.push({ key, value: sessionStorage.getItem(key) ?? '' });
      }
    }
    return out;
  });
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

/** Switch accounts without unloading the current admin page, so in-flight evidence work can settle. */
async function switchAccountOnCurrentPage(page: Page, email: string, displayName: string, role: string) {
  await page.waitForFunction(() => Boolean(window.__1907TestAuth));
  await page.evaluate(
    async ({ email: em, displayName: name }) => {
      const api = window.__1907TestAuth;
      if (!api) throw new Error('__1907TestAuth missing');
      await api.signInWithEmulatorGoogle(em, name);
    },
    { email, displayName },
  );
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

async function expectStandingAndLocalRows(page: Page) {
  const labels = JSON.parse((await page.locator('#organization-standing-labels').textContent()) ?? '[]') as {
    id: string;
    name: string;
  }[];
  expect(labels).toHaveLength(11);
  for (const item of labels) {
    await expect(page.locator('#organization-group-list')).toContainText(item.name, { timeout: 15_000 });
  }
  await expect(page.locator('#organization-group-list')).toContainText('Technology');
  await expect(page.locator('#organization-group-list')).toContainText('Community Volunteer');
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

  test('unchanged-access revalidation restores the group list and filters', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await signInWithRole(page, `org-admin-list-${stamp}@example.com`, 'Org List Admin', 'administrator');
    await page.goto('/admin/organization/groups/');
    await expectStandingAndLocalRows(page);
    await expect(page.locator('#org-group-load-more')).toBeHidden();
    await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await expect(page.locator('#organization-group-list')).toBeVisible({ timeout: 15_000 });
    await expectStandingAndLocalRows(page);
    await expect(page.locator('#org-group-load-more')).toBeHidden();
    await page.fill('#org-group-search', 'Technology');
    await expect(page.locator('#organization-group-list')).toContainText('Technology');
    await expect(page.locator('#organization-group-list')).not.toContainText('Community Volunteer');
  });

  test('unchanged-access revalidation during first load still finishes the group list', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await signInWithRole(page, `org-admin-list-delay-${stamp}@example.com`, 'Org List Delay', 'administrator');
    await page.goto('/admin/organization/groups/');
    await expect(page.locator('[data-admin-ready]')).toBeVisible({ timeout: 15_000 });
    await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await expect(page.locator('#organization-group-list')).toBeVisible({ timeout: 20_000 });
    await expectStandingAndLocalRows(page);
    await expect(page.locator('#org-group-load-more')).toBeHidden();
    await page.fill('#org-group-search', 'Activities');
    await expect(page.locator('#organization-group-list')).toContainText('Activities');
    await expect(page.locator('#organization-group-list')).not.toContainText('Technology');
  });

  test('offline revalidation cannot reopen private UI from cached grants', async ({ page, context }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    const uid = await signInWithRole(page, `org-coord-offline-${stamp}@example.com`, 'Org Offline', 'member');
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
    await signInAs(page, `org-coord-offline-${stamp}@example.com`, 'Org Offline');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('Technology');

    await context.setOffline(true);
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
    await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await expect(page.locator('#organization-group-form')).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('');

    await context.setOffline(false);
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await expect(page.locator('#organization-group-form')).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('');
  });

  test('partial evidence write keeps a reserved id and recovers with identical retry', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-partial-${stamp}@example.com`, 'Org Partial Admin', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });

    await page.fill('#org-group-summary', 'Partial save locator attempt.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Partial save minutes reference.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|Reload/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible();
    const pendingId = await page.locator('#org-group-pending-evidence-id').inputValue();
    expect(pendingId.length).toBeGreaterThan(3);
    await expect(page.locator('#org-group-evidence-id')).toHaveValue('');
    const recorded = await getDocument(`organizationEvidence/${pendingId}`);
    expect(recorded?.locator).toBe('Partial save minutes reference.');
    expect(recorded?.targetId).toBe('local-technology');
    const afterPartial = await getDocument('organizationGroups/local-technology');
    expect(afterPartial?.version).toBe(2);
    expect(afterPartial?.evidenceId).toBeNull();
    expect(afterPartial?.lastAuditId).toBe('oa_seed');

    await page.locator('#org-group-reload').click();
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(pendingId);
    await expect(page.locator('#org-evidence-locator')).toHaveValue('Partial save minutes reference.');
    await page.locator('#org-group-evidence-retry').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Editing/i, { timeout: 20_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-group-evidence-id')).toHaveValue(pendingId);
    const afterRetry = await getDocument('organizationGroups/local-technology');
    expect(afterRetry?.version).toBe(3);
    expect(afterRetry?.evidenceId).toBe(pendingId);
    expect(afterRetry?.lastAuditId).not.toBe('oa_seed');
    const audit = await getDocument(`organizationAudits/${String(afterRetry?.lastAuditId)}`);
    expect(audit?.targetId).toBe('local-technology');
    const stillOne = await getDocument(`organizationEvidence/${pendingId}`);
    expect(stillOne?.locator).toBe('Partial save minutes reference.');
  });

  test('changed evidence payload after a partial save requires a superseding locator', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-supersede-${stamp}@example.com`, 'Org Supersede Admin', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });

    await page.fill('#org-group-summary', 'Partial save then changed locator.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Original partial locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|Reload/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible();
    const pendingId = await page.locator('#org-group-pending-evidence-id').inputValue();
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.locator).toBe('Original partial locator.');

    await page.locator('#org-group-reload').click();
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(pendingId);
    await expect(page.locator('#org-evidence-locator')).toHaveValue('Original partial locator.');
    await page.fill('#org-evidence-locator', 'Changed locator after partial save.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/different immutable metadata|superseding locator/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#organization-group-form-summary')).toContainText(/different immutable metadata/i);
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.locator).toBe('Original partial locator.');

    await page.locator('#org-group-evidence-supersede').click();
    await expect(page.locator('#org-group-pending-evidence-id')).not.toHaveValue(pendingId, { timeout: 15_000 });
    const nextPendingId = await page.locator('#org-group-pending-evidence-id').inputValue();
    expect(nextPendingId.length).toBeGreaterThan(3);
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Superseding locator after partial save.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Editing/i, { timeout: 20_000 });
    await expect(page.locator('#org-group-evidence-id')).toHaveValue(nextPendingId);
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.locator).toBe('Original partial locator.');
    const replacement = await getDocument(`organizationEvidence/${nextPendingId}`);
    expect(replacement?.locator).toBe('Superseding locator after partial save.');
    expect(replacement?.supersedesEvidenceId).toBe(pendingId);
    const saved = await getDocument('organizationGroups/local-technology');
    expect(saved?.evidenceId).toBe(nextPendingId);
    expect(saved?.version).toBe(3);
  });

  test('stale save failure after sign-out does not reopen private recovery UI', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-stale-switch-${stamp}@example.com`, 'Org Stale Switch', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });

    await page.fill('#org-group-summary', 'Stale save then sign out.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Stale then sign-out locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|Reload/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible();

    await signOut(page);
    await expect(page.locator('#organization-group-form')).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('#org-group-name')).toHaveValue('');
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-group-evidence-recovery')).toBeHidden();
    await expect(page.locator('[data-org-current-evidence]')).toHaveText('');
    await expect(page.locator('[data-org-evidence-recovery-text]')).toHaveText('');
    const stored = await pendingEvidenceStorage(page);
    expect(stored).toEqual([]);
  });

  test('opaque recovery storage clears on evidence capability downgrade', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    const uid = await signInWithRole(page, `org-coord-downgrade-${stamp}@example.com`, 'Org Downgrade', 'member');
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: [
        'read-group-config',
        'manage-group-config',
        'read-evidence',
        'record-evidence',
      ],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_grant',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signOut(page);
    await signInAs(page, `org-coord-downgrade-${stamp}@example.com`, 'Org Downgrade');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });

    await page.fill('#org-group-summary', 'Coordinator partial evidence.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Coordinator private locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible({ timeout: 20_000 });
    const pendingId = await page.locator('#org-group-pending-evidence-id').inputValue();
    const storedBefore = await pendingEvidenceStorage(page);
    expect(storedBefore.length).toBeGreaterThan(0);
    expect(storedBefore.every((row) => !row.value.includes('Coordinator private locator.'))).toBe(true);
    expect(storedBefore.every((row) => row.value.includes(pendingId))).toBe(true);

    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 2,
      lastAuditId: 'oa_grant_down',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-evidence-locator')).toHaveValue('');
    await expect(page.locator('#org-group-evidence-recovery')).toBeHidden();
    await expect(page.locator('[data-org-evidence-recovery-text]')).toHaveText('');
    const storedAfter = await pendingEvidenceStorage(page);
    expect(storedAfter.every((row) => !row.key.includes(uid) || !row.key.includes('local-technology'))).toBe(true);
  });

  test('clear pending then save does not duplicate committed evidence', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-clear-${stamp}@example.com`, 'Org Clear Admin', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    const beforeCount = await countEvidenceForTarget('local-technology');

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });

    await page.fill('#org-group-summary', 'Clear pending after partial.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Clear-pending locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|Reload/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible();
    const pendingId = await page.locator('#org-group-pending-evidence-id').inputValue();
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeCount + 1);
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.locator).toBe('Clear-pending locator.');

    await page.locator('#org-group-evidence-clear-pending').click();
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-evidence-locator')).toHaveValue('');
    await expect(page.locator('#org-group-evidence-recovery')).toBeHidden();

    await page.locator('#org-group-reload').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/Editing/i, { timeout: 15_000 });
    await expect(page.locator('#org-group-summary')).toHaveValue('Concurrent writer changed this group.');
    await expect(page.locator('#org-group-version')).toHaveValue('2');
    await page.fill('#org-group-summary', 'Saved without repeating evidence.');
    await page.locator('#org-group-save').click();
    await expect.poll(async () => Number((await getDocument('organizationGroups/local-technology'))?.version ?? 0), {
      timeout: 20_000,
    }).toBe(3);
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeCount + 1);
    expect(await getDocument(`organizationEvidence/${pendingId}`)).not.toBeNull();
    const saved = await getDocument('organizationGroups/local-technology');
    expect(saved?.evidenceId).toBeNull();
    await expect(page.locator('#org-group-summary')).toHaveValue('Saved without repeating evidence.');
  });

  test('rejected edited payload reload restores the original identical attempt', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-mismatch-${stamp}@example.com`, 'Org Mismatch Admin', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    const beforeCount = await countEvidenceForTarget('local-technology');

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });

    await page.fill('#org-group-summary', 'Mismatch then reload.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Original identical attempt.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|Reload/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible();
    const pendingId = await page.locator('#org-group-pending-evidence-id').inputValue();
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeCount + 1);

    await page.locator('#org-group-reload').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/Editing/i, { timeout: 15_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(pendingId);
    await expect(page.locator('#org-evidence-locator')).toHaveValue('Original identical attempt.');
    await expect(page.locator('#org-group-version')).toHaveValue('2');

    await page.fill('#org-evidence-locator', 'Edited after commit.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/different immutable metadata|superseding locator/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#org-evidence-locator')).toHaveValue('Original identical attempt.');

    await page.locator('#org-group-reload').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/Editing/i, { timeout: 15_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(pendingId);
    await expect(page.locator('#org-evidence-kind')).toHaveValue('lodge-minutes-reference');
    await expect(page.locator('#org-evidence-observed')).toHaveValue('2026-12-18');
    await expect(page.locator('#org-evidence-locator')).toHaveValue('Original identical attempt.');
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeCount + 1);

    await page.locator('#org-group-save').click();
    await expect.poll(async () => String((await getDocument('organizationGroups/local-technology'))?.evidenceId ?? ''), {
      timeout: 20_000,
    }).toBe(pendingId);
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-group-evidence-id')).toHaveValue(pendingId);
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeCount + 1);
    const saved = await getDocument('organizationGroups/local-technology');
    expect(saved?.version).toBe(3);
  });

  test('new local create recovers target and pending evidence after partial failure', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-newlocal-${stamp}@example.com`, 'Org New Local', 'administrator');
    await page.goto('/admin/organization/group/?new=1');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    const beforeCount = await countEvidenceForTarget('local-technology');

    await page.fill('#org-group-id-input', 'local-technology');
    await page.fill('#org-group-name', 'Technology');
    await page.fill('#org-group-summary', 'Create path partial evidence.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'New-local partial locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/already exists/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible({ timeout: 20_000 });
    const pendingId = await page.locator('#org-group-pending-evidence-id').inputValue();
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.locator).toBe('New-local partial locator.');
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeCount + 1);
    const storedBeforeReload = await pendingEvidenceStorage(page);
    expect(storedBeforeReload.some((row) => row.key.includes('.group.create.') && row.value.includes(pendingId))).toBe(
      true,
    );

    await page.reload();
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#organization-admin-status')).toContainText(/New local group draft/i, {
      timeout: 15_000,
    });
    await expect(page.locator('#org-group-id-input')).toHaveValue('local-technology', { timeout: 15_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(pendingId);
    await expect(page.locator('#org-evidence-locator')).toHaveValue('New-local partial locator.');

    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-admin-status')).toContainText(/Editing/i, { timeout: 15_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(pendingId);
    await expect(page.locator('#org-evidence-locator')).toHaveValue('New-local partial locator.');
    const beforeRetryVersion = Number((await getDocument('organizationGroups/local-technology'))?.version ?? 0);
    await page.locator('#org-group-evidence-retry').click();
    await expect.poll(async () => String((await getDocument('organizationGroups/local-technology'))?.evidenceId ?? ''), {
      timeout: 20_000,
    }).toBe(pendingId);
    await expect(page.locator('#org-group-evidence-id')).toHaveValue(pendingId);
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeCount + 1);
    const saved = await getDocument('organizationGroups/local-technology');
    expect(Number(saved?.version)).toBe(beforeRetryVersion + 1);
  });

  test('Trustee settings recover opaque pending evidence without duplicating on clear', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signInWithRole(page, `org-admin-settings-rec-${stamp}@example.com`, 'Org Settings Rec', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    const beforeCount = await countEvidenceForTarget('lodge');

    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 2,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });

    await page.selectOption('#org-settings-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-settings-evidence-observed', '2026-12-18');
    await page.fill('#org-settings-evidence-locator', 'Trustee partial locator.');
    await page.locator('#org-settings-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|Reload/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#org-settings-evidence-recovery')).toBeVisible();
    const pendingId = await page.locator('#org-settings-pending-evidence-id').inputValue();
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.locator).toBe('Trustee partial locator.');
    expect(await countEvidenceForTarget('lodge')).toBe(beforeCount + 1);
    const stored = await pendingEvidenceStorage(page);
    expect(stored.every((row) => !row.value.includes('Trustee partial locator.'))).toBe(true);

    await page.locator('#org-settings-evidence-clear-pending').click();
    await expect(page.locator('#org-settings-evidence-locator')).toHaveValue('');
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
    await page.locator('#org-settings-reload').click();
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-settings-version')).toHaveValue('2');
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
    // Force a material field touch so a no-evidence save still advances the revision.
    const model = await page.locator('#org-settings-model').inputValue();
    await page.selectOption('#org-settings-model', model);
    await page.locator('#org-settings-review-by').fill('2026-12-18');
    await page.locator('#org-settings-save').click();
    await expect.poll(async () => Number((await getDocument('organizationSettings/lodge'))?.version ?? 0), {
      timeout: 20_000,
    }).toBe(3);
    expect(await countEvidenceForTarget('lodge')).toBe(beforeCount + 1);
    const afterClear = await getDocument('organizationSettings/lodge');
    expect(afterClear?.evidenceId).toBeNull();
    expect(afterClear?.reviewBy).toBe('2026-12-18');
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

  test('delayed evidence restore after sign-out cannot reopen the group form', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-delay-out-${stamp}@example.com`, 'Org Delay Out', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await page.fill('#org-group-summary', 'Delayed restore then sign out.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Delayed restore locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible({ timeout: 20_000 });

    await armEvidenceDelay(page, 'reads');
    await page.locator('#org-group-reload').click();
    await waitForEvidenceDelayArmed(page, 'reads');
    await signOut(page);
    await expectPrivateGroupCleared(page);
    await releaseEvidenceDelay(page, 'reads');
    await expectPrivateGroupCleared(page);
  });

  test('delayed evidence restore after account switch cannot restore the previous locator', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-delay-switch-a-${stamp}@example.com`, 'Org Delay A', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await page.fill('#org-group-summary', 'Delayed restore then switch.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Account-switch delayed locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible({ timeout: 20_000 });

    await armEvidenceDelay(page, 'reads');
    await page.locator('#org-group-reload').click();
    await waitForEvidenceDelayArmed(page, 'reads');
    await signOut(page);
    await expectPrivateGroupCleared(page);
    await switchAccountOnCurrentPage(
      page,
      `org-admin-delay-switch-b-${stamp}@example.com`,
      'Org Delay B',
      'administrator',
    );
    await releaseEvidenceDelay(page, 'reads');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-evidence-locator')).toHaveValue('');
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-group-evidence-recovery')).toBeHidden();
    expect(await pendingEvidenceStorage(page)).toEqual([]);
  });

  test('delayed evidence restore after same-UID downgrade cannot restore the locator', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    const uid = await signInWithRole(page, `org-coord-delay-down-${stamp}@example.com`, 'Org Delay Down', 'member');
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config', 'manage-group-config', 'read-evidence', 'record-evidence'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_grant',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signOut(page);
    await signInAs(page, `org-coord-delay-down-${stamp}@example.com`, 'Org Delay Down');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await page.fill('#org-group-summary', 'Delayed restore then downgrade.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Downgrade delayed locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible({ timeout: 20_000 });

    await armEvidenceDelay(page, 'reads');
    await page.locator('#org-group-reload').click();
    await waitForEvidenceDelayArmed(page, 'reads');
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 2,
      lastAuditId: 'oa_grant_down',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await releaseEvidenceDelay(page, 'reads');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-evidence-locator')).toHaveValue('');
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-group-evidence-recovery')).toBeHidden();
    expect((await pendingEvidenceStorage(page)).every((row) => !row.key.includes(uid))).toBe(true);
  });

  test('delayed evidence write after sign-out cannot recreate purged recovery storage', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-delay-write-${stamp}@example.com`, 'Org Delay Write', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });

    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await armEvidenceDelay(page, 'writes');
    await page.fill('#org-group-summary', 'Delayed write then sign out.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Delayed write locator.');
    await page.locator('#org-group-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    await signOut(page);
    await expectPrivateGroupCleared(page);
    await releaseEvidenceDelay(page, 'writes');
    await expectPrivateGroupCleared(page);
  });

  test('delayed evidence write after account switch cannot recreate purged recovery storage', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-delay-write-a-${stamp}@example.com`, 'Org Delay Write A', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await armEvidenceDelay(page, 'writes');
    await page.fill('#org-group-summary', 'Delayed write then switch.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Delayed write switch locator.');
    await page.locator('#org-group-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    await signOut(page);
    await expectPrivateGroupCleared(page);
    await switchAccountOnCurrentPage(
      page,
      `org-admin-delay-write-b-${stamp}@example.com`,
      'Org Delay Write B',
      'administrator',
    );
    await releaseEvidenceDelay(page, 'writes');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-evidence-locator')).toHaveValue('');
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
  });

  test('delayed evidence write after same-UID downgrade cannot recreate recovery storage', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    const uid = await signInWithRole(page, `org-coord-delay-write-${stamp}@example.com`, 'Org Delay Write Down', 'member');
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config', 'manage-group-config', 'read-evidence', 'record-evidence'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_grant',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signOut(page);
    await signInAs(page, `org-coord-delay-write-${stamp}@example.com`, 'Org Delay Write Down');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await armEvidenceDelay(page, 'writes');
    await page.fill('#org-group-summary', 'Delayed write then downgrade.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Delayed write downgrade locator.');
    await page.locator('#org-group-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 2,
      lastAuditId: 'oa_grant_down',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await releaseEvidenceDelay(page, 'writes');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-evidence-locator')).toHaveValue('');
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-group-evidence-recovery')).toBeHidden();
    expect((await pendingEvidenceStorage(page)).every((row) => !row.key.includes(uid))).toBe(true);
  });

  test('delayed Trustee restore after sign-out cannot restore settings evidence', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signInWithRole(page, `org-admin-settings-delay-${stamp}@example.com`, 'Org Settings Delay', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 2,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await page.selectOption('#org-settings-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-settings-evidence-observed', '2026-12-18');
    await page.fill('#org-settings-evidence-locator', 'Trustee delayed locator.');
    await page.locator('#org-settings-save').click();
    await expect(page.locator('#org-settings-evidence-recovery')).toBeVisible({ timeout: 20_000 });

    await armEvidenceDelay(page, 'reads');
    await page.locator('#org-settings-reload').click();
    await waitForEvidenceDelayArmed(page, 'reads');
    await signOut(page);
    await expectPrivateSettingsCleared(page);
    await releaseEvidenceDelay(page, 'reads');
    await expectPrivateSettingsCleared(page);
  });

  test('delayed Trustee restore after account switch cannot restore the previous locator', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signInWithRole(page, `org-admin-settings-switch-a-${stamp}@example.com`, 'Org Settings Switch A', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 2,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await page.selectOption('#org-settings-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-settings-evidence-observed', '2026-12-18');
    await page.fill('#org-settings-evidence-locator', 'Trustee switch delayed locator.');
    await page.locator('#org-settings-save').click();
    await expect(page.locator('#org-settings-evidence-recovery')).toBeVisible({ timeout: 20_000 });

    await armEvidenceDelay(page, 'reads');
    await page.locator('#org-settings-reload').click();
    await waitForEvidenceDelayArmed(page, 'reads');
    await signOut(page);
    await expectPrivateSettingsCleared(page);
    await switchAccountOnCurrentPage(
      page,
      `org-admin-settings-switch-b-${stamp}@example.com`,
      'Org Settings Switch B',
      'administrator',
    );
    await releaseEvidenceDelay(page, 'reads');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-settings-evidence-locator')).toHaveValue('');
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-settings-evidence-recovery')).toBeHidden();
    expect(await pendingEvidenceStorage(page)).toEqual([]);
  });

  test('delayed Trustee restore after same-UID downgrade cannot restore the locator', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    const uid = await signInWithRole(
      page,
      `org-admin-settings-down-${stamp}@example.com`,
      'Org Settings Down',
      'administrator',
    );
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 2,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await page.selectOption('#org-settings-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-settings-evidence-observed', '2026-12-18');
    await page.fill('#org-settings-evidence-locator', 'Trustee downgrade delayed locator.');
    await page.locator('#org-settings-save').click();
    await expect(page.locator('#org-settings-evidence-recovery')).toBeVisible({ timeout: 20_000 });

    await armEvidenceDelay(page, 'reads');
    await page.locator('#org-settings-reload').click();
    await waitForEvidenceDelayArmed(page, 'reads');
    await setRoleViaEmulator(uid, 'member');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await page.waitForFunction(() => typeof window.__1907OrganizationRevalidate === 'function');
    await page.evaluate(() => window.__1907OrganizationRevalidate?.());
    await releaseEvidenceDelay(page, 'reads');
    await expectPrivateSettingsCleared(page);
  });

  test('delayed Trustee write after sign-out cannot recreate purged recovery storage', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signInWithRole(page, `org-admin-settings-write-${stamp}@example.com`, 'Org Settings Write', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 2,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await armEvidenceDelay(page, 'writes');
    await page.selectOption('#org-settings-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-settings-evidence-observed', '2026-12-18');
    await page.fill('#org-settings-evidence-locator', 'Trustee delayed write locator.');
    await page.locator('#org-settings-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    await signOut(page);
    await expectPrivateSettingsCleared(page);
    await releaseEvidenceDelay(page, 'writes');
    await expectPrivateSettingsCleared(page);
  });

  test('delayed group supersede after sign-out cannot rewrite recovery storage', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-delay-supersede-${stamp}@example.com`, 'Org Delay Super', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await page.fill('#org-group-summary', 'Delayed supersede then sign out.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Delayed supersede locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible({ timeout: 20_000 });

    await armEvidenceDelay(page, 'reads');
    await page.locator('#org-group-evidence-supersede').click();
    await waitForEvidenceDelayArmed(page, 'reads');
    await signOut(page);
    await expectPrivateGroupCleared(page);
    await releaseEvidenceDelay(page, 'reads');
    await expectPrivateGroupCleared(page);
  });

  test('pending superseding creation A does not break identical retry for group B', async ({ page }) => {
    const stamp = Date.now();
    const groupA = `local-alpha-${stamp}`;
    await seedSyntheticGroups();
    await patchDocument(`organizationGroups/${groupA}`, {
      ...groupFields({
        groupId: groupA,
        classification: 'local-committee',
        name: 'Alpha',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Existing alpha group.',
      }),
      version: 1,
    });
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-cross-${stamp}@example.com`, 'Org Cross Admin', 'administrator');

    await page.goto('/admin/organization/group/?new=1');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await page.fill('#org-group-id-input', groupA);
    await page.fill('#org-group-name', 'Alpha');
    await page.fill('#org-group-summary', 'Create path for alpha.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Alpha create locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/already exists/i, { timeout: 20_000 });
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible();
    const alphaPending = await page.locator('#org-group-pending-evidence-id').inputValue();
    await page.locator('#org-group-evidence-supersede').click();
    await expect(page.locator('#org-group-pending-evidence-id')).not.toHaveValue(alphaPending, { timeout: 15_000 });
    const alphaSupersede = await page.locator('#org-group-pending-evidence-id').inputValue();
    const alphaEvidenceBefore = await countEvidenceForTarget(groupA);
    const alphaAuditsBefore = await countAuditsForTarget(groupA);

    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-admin-status')).toContainText(/Editing/i, { timeout: 15_000 });
    const betaEvidenceBefore = await countEvidenceForTarget('local-technology');
    const betaAuditsBefore = await countAuditsForTarget('local-technology');
    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await page.fill('#org-group-summary', 'Beta identical retry.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Beta identical locator.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|Reload/i, {
      timeout: 20_000,
    });
    const betaPending = await page.locator('#org-group-pending-evidence-id').inputValue();
    const betaDoc = await getDocument(`organizationEvidence/${betaPending}`);
    expect(betaDoc?.locator).toBe('Beta identical locator.');
    expect(betaDoc?.supersedesEvidenceId ?? null).toBeNull();

    await page.locator('#org-group-reload').click();
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(betaPending, { timeout: 15_000 });
    await expect(page.locator('#org-evidence-locator')).toHaveValue('Beta identical locator.');
    await page.locator('#org-group-evidence-retry').click();
    await expect.poll(async () => String((await getDocument('organizationGroups/local-technology'))?.evidenceId ?? ''), {
      timeout: 20_000,
    }).toBe(betaPending);

    expect(await countEvidenceForTarget('local-technology')).toBe(betaEvidenceBefore + 1);
    expect(await countAuditsForTarget('local-technology')).toBe(betaAuditsBefore + 1);
    expect((await listAuditDocuments()).filter((row) => row.targetId === betaPending)).toHaveLength(1);
    expect((await getDocument('organizationGroups/local-technology'))?.version).toBe(3);
    expect((await getDocument(`organizationEvidence/${alphaPending}`))?.locator).toBe('Alpha create locator.');
    expect(await countEvidenceForTarget(groupA)).toBe(alphaEvidenceBefore);
    expect(await countAuditsForTarget(groupA)).toBe(alphaAuditsBefore);
    const stored = await pendingEvidenceStorage(page);
    expect(stored.some((row) => row.value.includes(alphaSupersede))).toBe(true);
    expect(stored.every((row) => !row.value.includes(betaPending))).toBe(true);
  });

  test('delayed group supersede after Clear leaves a fresh locator and empty storage', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-clear-supersede-${stamp}@example.com`, 'Org Clear Super', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await page.fill('#org-group-summary', 'Clear during delayed supersede.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Committed locator before clear.');
    await page.locator('#org-group-save').click();
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible({ timeout: 20_000 });

    await armEvidenceDelay(page, 'reads');
    await page.locator('#org-group-evidence-supersede').click();
    await waitForEvidenceDelayArmed(page, 'reads');
    await page.locator('#org-group-evidence-clear-pending').click();
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    await page.fill('#org-evidence-locator', 'Fresh locator after clear.');
    await releaseReadAndWaitForCallback(page);
    await expect(page.locator('#org-evidence-locator')).toHaveValue('Fresh locator after clear.');
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-group-evidence-recovery')).toBeHidden();
    expect(await pendingEvidenceStorage(page)).toEqual([]);
  });

  test('delayed Trustee supersede after Clear leaves a fresh locator and empty storage', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signInWithRole(page, `org-admin-settings-clear-super-${stamp}@example.com`, 'Org Settings Clear', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 2,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await page.selectOption('#org-settings-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-settings-evidence-observed', '2026-12-18');
    await page.fill('#org-settings-evidence-locator', 'Trustee committed locator before clear.');
    await page.locator('#org-settings-save').click();
    await expect(page.locator('#org-settings-evidence-recovery')).toBeVisible({ timeout: 20_000 });

    await armEvidenceDelay(page, 'reads');
    await page.locator('#org-settings-evidence-supersede').click();
    await waitForEvidenceDelayArmed(page, 'reads');
    await page.locator('#org-settings-evidence-clear-pending').click();
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    await page.fill('#org-settings-evidence-locator', 'Fresh Trustee locator after clear.');
    await releaseReadAndWaitForCallback(page);
    await expect(page.locator('#org-settings-evidence-locator')).toHaveValue('Fresh Trustee locator after clear.');
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
    await expect(page.locator('#org-settings-evidence-recovery')).toBeHidden();
    expect(await pendingEvidenceStorage(page)).toEqual([]);
  });

  test('delayed group target write locks conflicting controls through save completion', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-target-lock-${stamp}@example.com`, 'Org Target Lock', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    const beforeEvidence = await countEvidenceForTarget('local-technology');
    const beforeAudits = await countAuditsForTarget('local-technology');
    await page.fill('#org-group-summary', 'Delayed target write with evidence.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Target-write lock locator.');

    await armTargetWriteDelay(page);
    await page.locator('#org-group-save').click();
    await waitForTargetWriteDelayArmed(page);
    await expect.poll(async () => countEvidenceForTarget('local-technology'), { timeout: 15_000 }).toBe(beforeEvidence + 1);
    await expect(page.locator('#organization-group-form')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#organization-admin-status')).toContainText(/Saving/i);
    await expect(page.locator('#org-group-save')).toBeDisabled();
    await expect(page.locator('#org-group-reload')).toBeDisabled();
    await expect(page.locator('#org-evidence-locator')).toBeDisabled();
    await expect(page.locator('#org-group-evidence-clear-pending')).toBeDisabled();
    await expect(page.locator('#org-group-evidence-supersede')).toBeDisabled();
    await page.locator('#organization-group-form').evaluate((form) => (form as HTMLFormElement).requestSubmit());
    await page.keyboard.press('Enter');
    await attemptLockedGroupSaveConflicts(page);
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeEvidence + 1);
    const pendingId = await page.locator('#org-group-pending-evidence-id').inputValue();

    await releaseTargetWriteDelay(page);
    await waitForTargetWriteDelaySettled(page);
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Editing/i, { timeout: 20_000 });
    await expect(page.locator('#organization-group-form')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('#org-group-save')).toBeEnabled();
    await expect(page.locator('#org-group-reload')).toBeEnabled();
    await expect(page.locator('#org-evidence-locator')).toBeEnabled();
    // Text injected while locked changed the draft after the save claimed it: the commit is reported,
    // its own evidence reference released, and the newer draft is kept instead of being reloaded over.
    await expect(page.locator('#organization-admin-status')).toContainText(/earlier group save was applied, but newer edits/i);
    await expect(page.locator('#org-evidence-locator')).toHaveValue('Fresh locator typed during delayed group save.');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    await page.locator('#org-group-reload').click();
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('', { timeout: 15_000 });
    await expect(page.locator('#org-group-summary')).toHaveValue('Delayed target write with evidence.');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeEvidence + 1);
    expect(await countAuditsForTarget('local-technology')).toBe(beforeAudits + 1);
    expect((await listAuditDocuments()).filter((row) => row.targetId === pendingId)).toHaveLength(1);
    expect((await getDocument('organizationGroups/local-technology'))?.localSummary).toBe(
      'Delayed target write with evidence.',
    );
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.locator).toBe('Target-write lock locator.');
  });

  test('delayed group target write releases the lock after stale failure and sign-out', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await signInWithRole(page, `org-admin-target-stale-${stamp}@example.com`, 'Org Target Stale', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    const beforeEvidence = await countEvidenceForTarget('local-technology');
    await page.fill('#org-group-summary', 'Delayed target write then stale.');
    await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-evidence-observed', '2026-12-18');
    await page.fill('#org-evidence-locator', 'Stale target-write locator.');

    await armTargetWriteDelay(page);
    await page.locator('#org-group-save').click();
    await waitForTargetWriteDelayArmed(page);
    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: 2,
    });
    await releaseTargetWriteDelay(page);
    await waitForTargetWriteDelaySettled(page);
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|Reload/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#organization-group-form')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('#org-group-evidence-recovery')).toBeVisible();
    await expect(page.locator('#org-group-evidence-clear-pending')).toBeEnabled();
    await expect(page.locator('#org-group-reload')).toBeEnabled();
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeEvidence + 1);

    await armTargetWriteDelay(page);
    await page.locator('#org-group-reload').click();
    await expect(page.locator('#org-group-pending-evidence-id')).not.toHaveValue('', { timeout: 15_000 });
    await page.locator('#org-group-evidence-retry').click();
    await waitForTargetWriteDelayArmed(page);
    await signOut(page);
    await expectPrivateGroupCleared(page);
    await releaseTargetWriteDelay(page);
    await waitForTargetWriteDelaySettled(page);
    await expectPrivateGroupCleared(page);
    await expect(page.locator('#organization-group-form')).toBeHidden();
  });

  test('delayed Trustee target write locks conflicting controls through save completion', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signInWithRole(page, `org-admin-settings-target-lock-${stamp}@example.com`, 'Org Settings Target', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    const beforeEvidence = await countEvidenceForTarget('lodge');
    await page.selectOption('#org-settings-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-settings-evidence-observed', '2026-12-18');
    await page.fill('#org-settings-evidence-locator', 'Trustee target-write lock locator.');
    await page.locator('#org-settings-review-by').fill('2026-12-18');

    await armTargetWriteDelay(page);
    await page.locator('#org-settings-save').click();
    await waitForTargetWriteDelayArmed(page);
    await expect.poll(async () => countEvidenceForTarget('lodge'), { timeout: 15_000 }).toBe(beforeEvidence + 1);
    await expect(page.locator('#organization-settings-form')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#organization-admin-status')).toContainText(/Saving/i);
    await expect(page.locator('#org-settings-save')).toBeDisabled();
    await expect(page.locator('#org-settings-reload')).toBeDisabled();
    await expect(page.locator('#org-settings-evidence-locator')).toBeDisabled();
    await expect(page.locator('#org-settings-evidence-clear-pending')).toBeDisabled();
    await expect(page.locator('#org-settings-evidence-supersede')).toBeDisabled();
    await page.locator('#organization-settings-form').evaluate((form) => (form as HTMLFormElement).requestSubmit());
    await page.keyboard.press('Enter');
    await attemptLockedSettingsSaveConflicts(page);
    expect(await countEvidenceForTarget('lodge')).toBe(beforeEvidence + 1);
    const pendingId = await page.locator('#org-settings-pending-evidence-id').inputValue();

    await releaseTargetWriteDelay(page);
    await waitForTargetWriteDelaySettled(page);
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Trustee model/i, { timeout: 20_000 });
    await expect(page.locator('#organization-settings-form')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('#org-settings-save')).toBeEnabled();
    await expect(page.locator('#org-settings-reload')).toBeEnabled();
    await expect(page.locator('#organization-admin-status')).toContainText(/earlier Trustee settings save was applied, but newer edits/i);
    await expect(page.locator('#org-settings-evidence-locator')).toHaveValue('Fresh locator typed during delayed Trustee save.');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    await page.locator('#org-settings-reload').click();
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('', { timeout: 15_000 });
    await expect(page.locator('#org-settings-review-by')).toHaveValue('2026-12-18');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    expect(await countEvidenceForTarget('lodge')).toBe(beforeEvidence + 1);
    expect((await listAuditDocuments()).filter((row) => row.targetId === pendingId)).toHaveLength(1);
    expect((await getDocument('organizationSettings/lodge'))?.reviewBy).toBe('2026-12-18');
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.locator).toBe('Trustee target-write lock locator.');
  });

  test('delayed Trustee target write releases the lock after stale failure and sign-out', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    page.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signInWithRole(page, `org-admin-settings-target-stale-${stamp}@example.com`, 'Org Settings Stale', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    const beforeEvidence = await countEvidenceForTarget('lodge');
    await page.selectOption('#org-settings-evidence-kind', 'lodge-minutes-reference');
    await page.fill('#org-settings-evidence-observed', '2026-12-18');
    await page.fill('#org-settings-evidence-locator', 'Trustee stale target-write locator.');

    await armTargetWriteDelay(page);
    await page.locator('#org-settings-save').click();
    await waitForTargetWriteDelayArmed(page);
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: 2,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await releaseTargetWriteDelay(page);
    await waitForTargetWriteDelaySettled(page);
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|Reload/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#organization-settings-form')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('#org-settings-evidence-recovery')).toBeVisible();
    await expect(page.locator('#org-settings-evidence-clear-pending')).toBeEnabled();
    expect(await countEvidenceForTarget('lodge')).toBe(beforeEvidence + 1);

    await armTargetWriteDelay(page);
    await page.locator('#org-settings-reload').click();
    await expect(page.locator('#org-settings-pending-evidence-id')).not.toHaveValue('', { timeout: 15_000 });
    await page.locator('#org-settings-evidence-retry').click();
    await waitForTargetWriteDelayArmed(page);
    await signOut(page);
    await expectPrivateSettingsCleared(page);
    await releaseTargetWriteDelay(page);
    await waitForTargetWriteDelaySettled(page);
    await expectPrivateSettingsCleared(page);
    await expect(page.locator('#organization-settings-form')).toBeHidden();
  });

  test('mixed grants keep the config-readable group when evidence-only sorts first', async ({ page }) => {
    await expectMixedGrantConfigAccess(page, {
      evidenceGroupId: 'local-community-volunteer',
      evidenceName: 'Community Volunteer',
      configGroupId: 'local-technology',
      configName: 'Technology',
    });
  });

  test('mixed grants keep the config-readable group when config-readable sorts first', async ({ page }) => {
    await expectMixedGrantConfigAccess(page, {
      evidenceGroupId: 'local-technology',
      evidenceName: 'Technology',
      configGroupId: 'local-community-volunteer',
      configName: 'Community Volunteer',
    });
  });

  test('evidence-only grant does not open configuration pages or issue a config probe', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    const uid = await signInWithRole(page, `org-evidence-only-${stamp}@example.com`, 'Org Evidence Only', 'member');
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-evidence'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_grant',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signOut(page);
    const groupReads = collectOrganizationGroupReads(page);
    await signInAs(page, `org-evidence-only-${stamp}@example.com`, 'Org Evidence Only');
    await page.goto('/admin/organization/groups/');
    await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 15_000 });
    expect(groupReadsInclude(groupReads, 'local-technology')).toBe(false);
  });
});

async function expectMixedGrantConfigAccess(
  page: Page,
  input: {
    evidenceGroupId: string;
    evidenceName: string;
    configGroupId: string;
    configName: string;
  },
) {
  const stamp = Date.now();
  await seedSyntheticGroups();
  const uid = await signInWithRole(
    page,
    `org-mixed-${input.evidenceGroupId}-${stamp}@example.com`,
    'Org Mixed Grants',
    'member',
  );
  const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const grantFields = (groupId: string, capabilities: string[]) => ({
    uid,
    groupId,
    capabilities,
    status: 'active',
    expiresAt: { timestampValue: expires },
    revokedAt: null,
    version: 1,
    lastAuditId: 'oa_grant',
    createdAt: { timestampValue: new Date().toISOString() },
    updatedAt: { timestampValue: new Date().toISOString() },
  });
  await patchDocument(`organizationGrants/${uid}__${input.evidenceGroupId}`, grantFields(input.evidenceGroupId, ['read-evidence']));
  await patchDocument(
    `organizationGrants/${uid}__${input.configGroupId}`,
    grantFields(input.configGroupId, ['read-group-config', 'manage-group-config']),
  );
  await signOut(page);
  const groupReads = collectOrganizationGroupReads(page);
  await signInAs(page, `org-mixed-${input.evidenceGroupId}-${stamp}@example.com`, 'Org Mixed Grants');
  await page.waitForFunction(() => window.__1907AuthSession?.role === 'member', null, { timeout: 15_000 });

  await page.goto('/admin/organization/groups/');
  await expect(page.locator('[data-admin-ready]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#organization-admin-status')).not.toContainText(/switched off/i, { timeout: 20_000 });
  await expect(page.locator('#organization-admin-status')).toContainText(/Loaded|permitted/i, { timeout: 20_000 });
  await expect(page.locator('#organization-group-list')).toContainText(input.configName, { timeout: 15_000 });
  await expect(page.locator('#organization-group-list')).not.toContainText(input.evidenceName);
  expect(groupReadsInclude(groupReads, input.configGroupId)).toBe(true);
  expect(groupReadsInclude(groupReads, input.evidenceGroupId)).toBe(false);

  await page.goto(`/admin/organization/group/?id=${input.configGroupId}`);
  await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });

  await page.goto(`/admin/organization/group/?id=${input.evidenceGroupId}`);
  await expect(page.locator('#organization-group-denied')).toBeVisible({ timeout: 15_000 });
}

async function fillGroupEvidenceSave(page: Page, summary: string, locator: string) {
  await page.fill('#org-group-summary', summary);
  await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
  await page.fill('#org-evidence-observed', '2026-12-18');
  await page.fill('#org-evidence-locator', locator);
}

async function fillSettingsEvidenceSave(page: Page, locator: string) {
  await page.selectOption('#org-settings-evidence-kind', 'lodge-minutes-reference');
  await page.fill('#org-settings-evidence-observed', '2026-12-18');
  await page.fill('#org-settings-evidence-locator', locator);
  await page.locator('#org-settings-review-by').fill('2026-12-18');
}

test.describe('B5a save and permission-revalidation races', () => {
  test.beforeAll(async () => {
    requireEmulators();
    for (const existing of getApps()) await deleteApp(existing);
    app = initializeApp({
      apiKey: 'demo',
      projectId: PROJECT_ID,
      appId: '1:demo:web:org-admin-races',
    });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    if (app) await deleteApp(app);
  });

  test.beforeEach(() => {
    requireEmulators();
  });

  test('same-access poll during outstanding group evidence and target responses still completes', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await signInWithRole(page, `org-admin-group-race-${stamp}@example.com`, 'Org Group Race', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    const startVersion = Number((await getDocument('organizationGroups/local-technology'))?.version ?? 0);
    const beforeEvidence = await countEvidenceForTarget('local-technology');
    const beforeAudits = await countAuditsForTarget('local-technology');

    await fillGroupEvidenceSave(page, 'Race evidence then poll.', 'Group evidence race locator.');
    await armEvidenceDelay(page, 'writes');
    await page.locator('#org-group-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    await armAccessCheckDelay(page);
    await revalidateOrganizationAccess(page);
    await waitForAccessCheckDelayArmed(page);
    await releaseAccessCheckDelay(page);
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#organization-group-form')).toHaveAttribute('aria-busy', 'true');
    await releaseEvidenceDelay(page, 'writes');
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Editing/i, { timeout: 20_000 });
    await expect(page.locator('#org-group-version')).toHaveValue(String(startVersion + 1));
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeEvidence + 1);
    expect(await countAuditsForTarget('local-technology')).toBe(beforeAudits + 1);

    await fillGroupEvidenceSave(page, 'Race target response then poll.', 'Group target race locator.');
    await armTargetResponseDelay(page);
    await page.locator('#org-group-save').click();
    await waitForTargetResponseDelayArmed(page);
    await expect
      .poll(async () => Number((await getDocument('organizationGroups/local-technology'))?.version ?? 0))
      .toBe(startVersion + 2);
    await armAccessCheckDelay(page);
    await revalidateOrganizationAccess(page);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await waitForAccessCheckDelayArmed(page);
    await releaseTargetResponseDelay(page);
    await releaseAccessCheckDelay(page);
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Editing/i, { timeout: 20_000 });
    await expect(page.locator('#organization-group-form')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('#org-group-version')).toHaveValue(String(startVersion + 2));
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeEvidence + 2);
    await page.reload();
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-version')).toHaveValue(String(startVersion + 2));
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
  });

  test('same-access poll during outstanding Trustee evidence and target responses still completes', async ({
    page,
  }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await seedLodgeSettings();
    await signInWithRole(page, `org-admin-settings-race-${stamp}@example.com`, 'Org Settings Race', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    const startVersion = Number((await getDocument('organizationSettings/lodge'))?.version ?? 0);
    const beforeEvidence = await countEvidenceForTarget('lodge');

    await fillSettingsEvidenceSave(page, 'Trustee evidence race locator.');
    await armEvidenceDelay(page, 'writes');
    await page.locator('#org-settings-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    await revalidateOrganizationAccess(page);
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await releaseEvidenceDelay(page, 'writes');
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Trustee model/i, { timeout: 20_000 });
    await expect(page.locator('#org-settings-version')).toHaveValue(String(startVersion + 1));
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    expect(await countEvidenceForTarget('lodge')).toBe(beforeEvidence + 1);

    await fillSettingsEvidenceSave(page, 'Trustee target race locator.');
    await armTargetResponseDelay(page);
    await page.locator('#org-settings-save').click();
    await waitForTargetResponseDelayArmed(page);
    await expect
      .poll(async () => Number((await getDocument('organizationSettings/lodge'))?.version ?? 0))
      .toBe(startVersion + 2);
    await revalidateOrganizationAccess(page);
    await releaseTargetResponseDelay(page);
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Trustee model/i, { timeout: 20_000 });
    await expect(page.locator('#organization-settings-form')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('#org-settings-version')).toHaveValue(String(startVersion + 2));
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    expect(await countEvidenceForTarget('lodge')).toBe(beforeEvidence + 2);
    await page.reload();
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-settings-version')).toHaveValue(String(startVersion + 2));
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
  });

  test('incomplete group evidence-only save keeps a null predecessor after reload and identical retry', async ({
    page,
  }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await signInWithRole(page, `org-admin-group-incomplete-${stamp}@example.com`, 'Org Group Incomplete', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    const beforeEvidence = await countEvidenceForTarget('local-technology');
    const currentVersion = Number((await getDocument('organizationGroups/local-technology'))?.version ?? 1);
    await fillGroupEvidenceSave(page, 'Incomplete then retry.', 'Incomplete group locator.');
    await armEvidenceDelay(page, 'writes');
    await page.locator('#org-group-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    const pendingId = await page.locator('#org-group-pending-evidence-id').inputValue();
    await patchDocument('organizationGroups/local-technology', {
      ...groupFields({
        groupId: 'local-technology',
        classification: 'local-committee',
        name: 'Technology',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Concurrent writer changed this group.',
      }),
      version: currentVersion + 1,
    });
    await revalidateOrganizationAccess(page);
    await releaseEvidenceDelay(page, 'writes');
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|incomplete|Reload/i, {
      timeout: 20_000,
    });
    await expect(page.locator('#organization-group-form')).toHaveAttribute('aria-busy', 'false');
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeEvidence + 1);
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.supersedesEvidenceId).toBeNull();
    await page.reload();
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(pendingId);
    await page.locator('#org-group-evidence-retry').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Editing/i, { timeout: 20_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.supersedesEvidenceId).toBeNull();
    expect((await getDocument('organizationGroups/local-technology'))?.evidenceId).toBe(pendingId);
    expect(await countEvidenceForTarget('local-technology')).toBe(beforeEvidence + 1);
    expect(await pendingEvidenceStorage(page)).toEqual([]);
  });

  test('incomplete Trustee evidence-only save keeps a null predecessor after reload and identical retry', async ({
    page,
  }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await seedLodgeSettings();
    await signInWithRole(page, `org-admin-settings-incomplete-${stamp}@example.com`, 'Org Settings Incomplete', 'administrator');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    const beforeEvidence = await countEvidenceForTarget('lodge');
    const currentVersion = Number((await getDocument('organizationSettings/lodge'))?.version ?? 1);
    await fillSettingsEvidenceSave(page, 'Incomplete Trustee locator.');
    await armEvidenceDelay(page, 'writes');
    await page.locator('#org-settings-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    const pendingId = await page.locator('#org-settings-pending-evidence-id').inputValue();
    await patchDocument('organizationSettings/lodge', {
      trusteeModel: 'unknown',
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      activeDependentAssignments: 0,
      lastDependentAssignmentId: null,
      lastDependentAction: null,
      version: currentVersion + 1,
      lastAuditId: 'oa_lodge',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await revalidateOrganizationAccess(page);
    await releaseEvidenceDelay(page, 'writes');
    await expect(page.locator('#organization-admin-status')).toContainText(/changed since you opened|stale|incomplete|Reload/i, {
      timeout: 20_000,
    });
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.supersedesEvidenceId).toBeNull();
    await page.reload();
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue(pendingId);
    await page.locator('#org-settings-evidence-retry').click();
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Trustee model/i, { timeout: 20_000 });
    await expect(page.locator('#org-settings-pending-evidence-id')).toHaveValue('');
    expect((await getDocument(`organizationEvidence/${pendingId}`))?.supersedesEvidenceId).toBeNull();
    expect((await getDocument('organizationSettings/lodge'))?.evidenceId).toBe(pendingId);
    expect(await countEvidenceForTarget('lodge')).toBe(beforeEvidence + 1);
    expect(await pendingEvidenceStorage(page)).toEqual([]);
  });

  test('access loss during outstanding group and Trustee responses fails closed', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    await seedLodgeSettings();
    const uid = await signInWithRole(page, `org-admin-loss-${stamp}@example.com`, 'Org Loss Admin', 'administrator');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await fillGroupEvidenceSave(page, 'Loss during target response.', 'Group loss locator.');
    await armTargetResponseDelay(page);
    await page.locator('#org-group-save').click();
    await waitForTargetResponseDelayArmed(page);
    await signOut(page);
    await expectPrivateGroupCleared(page);
    await releaseTargetResponseDelay(page);
    await expectPrivateGroupCleared(page);

    await signInAs(page, `org-admin-loss-${stamp}@example.com`, 'Org Loss Admin');
    await page.goto('/admin/organization/settings/');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await fillSettingsEvidenceSave(page, 'Trustee loss locator.');
    await armEvidenceDelay(page, 'writes');
    await page.locator('#org-settings-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    await patchDocument('organizationSettings/control', { enabled: false });
    await revalidateOrganizationAccess(page);
    await releaseEvidenceDelay(page, 'writes');
    await expect(page.locator('#organization-settings-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-settings-save')).toBeDisabled();
    expect((await pendingEvidenceStorage(page)).every((row) => !row.value.includes('Trustee loss locator'))).toBe(true);

    await patchDocument('organizationSettings/control', { enabled: true });
    const memberUid = await signInWithRole(
      page,
      `org-coord-loss-${stamp}@example.com`,
      'Org Loss Coord',
      'member',
    );
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await patchDocument(`organizationGrants/${memberUid}__local-technology`, {
      uid: memberUid,
      groupId: 'local-technology',
      capabilities: ['read-group-config', 'manage-group-config', 'read-evidence', 'record-evidence'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_grant',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signOut(page);
    await signInAs(page, `org-coord-loss-${stamp}@example.com`, 'Org Loss Coord');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await fillGroupEvidenceSave(page, 'Downgrade during evidence response.', 'Coord loss locator.');
    await armEvidenceDelay(page, 'writes');
    await page.locator('#org-group-save').click();
    await waitForEvidenceDelayArmed(page, 'writes');
    await patchDocument(`organizationGrants/${memberUid}__local-technology`, {
      uid: memberUid,
      groupId: 'local-technology',
      capabilities: ['read-group-config'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 2,
      lastAuditId: 'oa_grant_down',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await revalidateOrganizationAccess(page);
    await releaseEvidenceDelay(page, 'writes');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#org-evidence-locator')).toHaveValue('');
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    expect((await pendingEvidenceStorage(page)).every((row) => !row.key.includes(memberUid) || !row.value.includes('ev_'))).toBe(
      true,
    );
    expect(uid).toBeTruthy();
  });

  test('mixed-grant same-access poll during group save keeps the authorized editor', async ({ page }) => {
    const stamp = Date.now();
    await seedSyntheticGroups();
    const uid = await signInWithRole(page, `org-mixed-race-${stamp}@example.com`, 'Org Mixed Race', 'member');
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await patchDocument(`organizationGrants/${uid}__activities`, {
      uid,
      groupId: 'activities',
      capabilities: ['read-evidence', 'record-evidence'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_mix_ev',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await patchDocument(`organizationGrants/${uid}__local-technology`, {
      uid,
      groupId: 'local-technology',
      capabilities: ['read-group-config', 'manage-group-config', 'read-evidence', 'record-evidence'],
      status: 'active',
      expiresAt: { timestampValue: expires },
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_mix_cfg',
      createdAt: { timestampValue: new Date().toISOString() },
      updatedAt: { timestampValue: new Date().toISOString() },
    });
    await signOut(page);
    await signInAs(page, `org-mixed-race-${stamp}@example.com`, 'Org Mixed Race');
    await page.goto('/admin/organization/group/?id=local-technology');
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await fillGroupEvidenceSave(page, 'Mixed grant race save.', 'Mixed grant locator.');
    await armTargetResponseDelay(page);
    await page.locator('#org-group-save').click();
    await waitForTargetResponseDelayArmed(page);
    await revalidateOrganizationAccess(page);
    await revalidateOrganizationAccess(page);
    await expect(page.locator('#organization-group-form')).toBeVisible({ timeout: 15_000 });
    await releaseTargetResponseDelay(page);
    await expect(page.locator('#organization-admin-status')).toContainText(/saved|Editing/i, { timeout: 20_000 });
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    await page.goto('/admin/organization/group/?id=activities');
    await expect(page.locator('#organization-group-denied')).toBeVisible({ timeout: 15_000 });
  });
});


type FaultPoint =
  | 'evidenceAppendBefore'
  | 'evidenceAppendAfter'
  | 'targetWriteBefore'
  | 'targetWriteAfter'
  | 'evidenceRead'
  | 'targetRead'
  | 'auditRead';

/** Arm a fault before the page's own scripts run, so it applies to the very first load after a reload. */
async function armFaultOnNextLoad(page: Page, point: FaultPoint, times: number) {
  await page.addInitScript(
    ({ which, count }) => {
      let gate: { faults: Record<string, number> } | undefined;
      Object.defineProperty(window, '__1907OrganizationEvidenceDelay', {
        configurable: true,
        get: () => gate,
        set: (value: { faults: Record<string, number> }) => {
          value.faults[which] = count;
          gate = value;
        },
      });
    },
    { which: point, count: times },
  );
}

async function disarmFault(page: Page, point: FaultPoint) {
  await page.evaluate((which) => {
    const gate = window.__1907OrganizationEvidenceDelay;
    if (gate) gate.faults[which] = 0;
  }, point);
}

async function armFault(page: Page, point: FaultPoint, times = 1) {
  await page.waitForFunction(() => Boolean(window.__1907OrganizationEvidenceDelay));
  await page.evaluate(
    ({ which, count }) => {
      const gate = window.__1907OrganizationEvidenceDelay;
      if (!gate) throw new Error('evidence delay hook missing');
      gate.faults[which] = count;
    },
    { which: point, count: times },
  );
}

async function pendingWriteStorage(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith('1907.org.pendingWrite')) out.push(key);
    }
    return out;
  });
}

/** The audit ids named by this tab's write journal (opaque ids only). */
async function journalIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith('1907.org.pendingWrite.v1.')) {
        return (JSON.parse(sessionStorage.getItem(key) ?? '{}') as { auditIds?: string[] }).auditIds ?? [];
      }
    }
    return [];
  });
}

/** Wait until an armed fault was consumed and the save lock released. */
async function settleArmedSave(page: Page, form: string, point: FaultPoint) {
  await page.waitForFunction((which) => (window.__1907OrganizationEvidenceDelay?.faults[which] ?? 0) === 0, point, {
    timeout: 20_000,
  });
  await expect(page.locator(form)).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
}

interface MatrixForm {
  name: string;
  url: string;
  form: string;
  save: string;
  version: string;
  pending: string;
  locator: string;
  retry: string;
  supersede: string;
  clearPending: string;
  recovery: string;
  docPath: string;
  targetId: string;
  ready: RegExp;
  /** The field `edit` changes, and the shared evidence/record review date. */
  editField: string;
  reviewBy: string;
  seed: () => Promise<void>;
  /** Draft with a new evidence locator. */
  fillEvidence: (page: Page, tag: string) => Promise<void>;
  /** Draft without evidence. */
  edit: (page: Page, step: number) => Promise<void>;
  /** Another editor commits the next revision. */
  concurrentEdit: (version: number) => Promise<void>;
}

const MATRIX_FORMS: MatrixForm[] = [
  {
    name: 'group configuration',
    url: '/admin/organization/group/?id=local-technology',
    form: '#organization-group-form',
    save: '#org-group-save',
    version: '#org-group-version',
    pending: '#org-group-pending-evidence-id',
    locator: '#org-evidence-locator',
    retry: '#org-group-evidence-retry',
    supersede: '#org-group-evidence-supersede',
    clearPending: '#org-group-evidence-clear-pending',
    recovery: '#org-group-evidence-recovery',
    docPath: 'organizationGroups/local-technology',
    targetId: 'local-technology',
    ready: /saved|Editing/i,
    editField: '#org-group-summary',
    reviewBy: '#org-group-review-by',
    seed: seedSyntheticGroups,
    fillEvidence: (page, tag) => fillGroupEvidenceSave(page, `Matrix summary ${tag}.`, `Matrix locator ${tag}.`),
    edit: (page, step) => page.fill('#org-group-summary', `Matrix edit ${step}.`),
    concurrentEdit: (version) =>
      patchDocument('organizationGroups/local-technology', {
        ...groupFields({
          groupId: 'local-technology',
          classification: 'local-committee',
          name: 'Technology',
          recognition: 'proposed',
          operatingStatus: 'inactive',
          localSummary: 'Another editor saved this revision.',
        }),
        version,
        lastAuditId: 'oa_concurrentwriter',
      }),
  },
  {
    name: 'Trustee settings',
    url: '/admin/organization/settings/',
    form: '#organization-settings-form',
    save: '#org-settings-save',
    version: '#org-settings-version',
    pending: '#org-settings-pending-evidence-id',
    locator: '#org-settings-evidence-locator',
    retry: '#org-settings-evidence-retry',
    supersede: '#org-settings-evidence-supersede',
    clearPending: '#org-settings-evidence-clear-pending',
    recovery: '#org-settings-evidence-recovery',
    docPath: 'organizationSettings/lodge',
    targetId: 'lodge',
    ready: /saved|Trustee model/i,
    editField: '#org-settings-review-by',
    reviewBy: '#org-settings-review-by',
    seed: async () => {
      await seedSyntheticGroups();
      await seedLodgeSettings();
    },
    fillEvidence: (page, tag) => fillSettingsEvidenceSave(page, `Matrix Trustee locator ${tag}.`),
    edit: (page, step) => page.fill('#org-settings-review-by', `2027-0${step}-15`),
    concurrentEdit: (version) =>
      patchDocument('organizationSettings/lodge', {
        trusteeModel: 'unknown',
        verificationStatus: 'unverified',
        verifiedDate: null,
        verifiedVersion: null,
        evidenceId: null,
        reviewBy: '2027-09-30',
        activeDependentAssignments: 0,
        lastDependentAssignmentId: null,
        lastDependentAction: null,
        version,
        lastAuditId: 'oa_concurrentwriter',
        createdAt: { timestampValue: new Date().toISOString() },
        updatedAt: { timestampValue: new Date().toISOString() },
      }),
  },
];

test.describe('B5a save lifecycle matrix (both forms)', () => {
  test.beforeAll(async () => {
    requireEmulators();
    for (const existing of getApps()) await deleteApp(existing);
    app = initializeApp({ apiKey: 'demo', projectId: PROJECT_ID, appId: '1:demo:web:org-save-matrix' });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    if (app) await deleteApp(app);
  });

  test.beforeEach(() => {
    requireEmulators();
  });

  for (const f of MATRIX_FORMS) {
    const slug = f.targetId;

    async function open(page: Page, label: string): Promise<number> {
      await f.seed();
      await signInWithRole(page, `org-matrix-${label}-${slug}-${Date.now()}@example.com`, `Matrix ${label}`, 'administrator');
      await page.goto(f.url);
      await expect(page.locator(f.form)).toBeVisible({ timeout: 15_000 });
      await expect(page.locator(f.form)).toHaveAttribute('data-org-save-state', 'idle', { timeout: 15_000 });
      return Number((await getDocument(f.docPath))?.version ?? 0);
    }

    const state = (page: Page) => page.locator(f.form);
    const status = (page: Page) => page.locator('#organization-admin-status');

    test(`${f.name}: concurrent edit plus a lost write is a conflict, never false success`, async ({ page }) => {
      const version = await open(page, 'conflict');
      const audits = await countAuditsForTarget(f.targetId);
      await f.fillEvidence(page, 'conflict');
      await f.concurrentEdit(version + 1);
      await armFault(page, 'targetWriteBefore');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
      await expect(status(page)).toContainText(/changed since you opened/i);
      await expect(status(page)).not.toContainText(/saved\./i);
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      await expect(page.locator(f.locator)).not.toHaveValue('');
      await expect(page.locator(f.version)).toHaveValue(String(version));
      const doc = await getDocument(f.docPath);
      expect(doc?.lastAuditId).toBe('oa_concurrentwriter');
      expect(Number(doc?.version)).toBe(version + 1);
      expect(await countAuditsForTarget(f.targetId)).toBe(audits);
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/changed since you opened/i);
      expect(Number((await getDocument(f.docPath))?.version)).toBe(version + 1);
    });

    test(`${f.name}: transport failure before commit keeps the draft and an identical retry commits once`, async ({ page }) => {
      const version = await open(page, 'before');
      const audits = await countAuditsForTarget(f.targetId);
      const evidence = await countEvidenceForTarget(f.targetId);
      await f.fillEvidence(page, 'before');
      await armFault(page, 'targetWriteBefore');
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/did not reach the server/i, { timeout: 20_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'idle');
      await expect(page.locator(f.locator)).not.toHaveValue('');
      const pendingId = await page.locator(f.pending).inputValue();
      expect(pendingId).not.toBe('');
      expect(Number((await getDocument(f.docPath))?.version)).toBe(version);

      await page.locator(f.save).click();
      await expect(page.locator(f.version)).toHaveValue(String(version + 1), { timeout: 20_000 });
      await expect(status(page)).toContainText(f.ready);
      expect((await getDocument(f.docPath))?.evidenceId).toBe(pendingId);
      expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
      expect(await countEvidenceForTarget(f.targetId)).toBe(evidence + 1);
      expect(await countAuditsForTarget(pendingId)).toBe(1);
      expect(await pendingEvidenceStorage(page)).toEqual([]);
      expect(await pendingWriteStorage(page)).toEqual([]);
    });

    test(`${f.name}: transport failure after commit is confirmed by authoritative reconciliation`, async ({ page }) => {
      const version = await open(page, 'after');
      const audits = await countAuditsForTarget(f.targetId);
      await f.fillEvidence(page, 'after');
      await armFault(page, 'targetWriteAfter');
      await page.locator(f.save).click();
      await expect(page.locator(f.version)).toHaveValue(String(version + 1), { timeout: 20_000 });
      await expect(status(page)).toContainText(f.ready);
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'idle');
      expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
      expect(await pendingEvidenceStorage(page)).toEqual([]);
      expect(await pendingWriteStorage(page)).toEqual([]);
    });

    test(`${f.name}: unknown outcome keeps refs and repeated identical retries create no duplicates`, async ({ page }) => {
      const version = await open(page, 'unknown');
      const audits = await countAuditsForTarget(f.targetId);
      const evidence = await countEvidenceForTarget(f.targetId);
      await f.fillEvidence(page, 'unknown');
      await armFault(page, 'targetWriteAfter');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      await expect(status(page)).toContainText(/outcome is unknown/i);
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      expect(await pendingWriteStorage(page)).toHaveLength(1);
      const pendingId = await page.locator(f.pending).inputValue();
      expect(pendingId).not.toBe('');
      const attempt = await state(page).getAttribute('data-org-attempt');
      expect(attempt).toMatch(/^oa_/);

      // The first retry commits the reserved attempt; a second identical click must not write again.
      await page.locator(f.save).click();
      await expect(page.locator(f.version)).toHaveValue(String(version + 1), { timeout: 20_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'idle');
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      const doc = await getDocument(f.docPath);
      expect(doc?.lastAuditId).toBe(attempt);
      expect(doc?.evidenceId).toBe(pendingId);
      expect(Number(doc?.version)).toBe(version + 1);
      expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
      expect(await countEvidenceForTarget(f.targetId)).toBe(evidence + 1);
      expect(await countAuditsForTarget(pendingId)).toBe(1);
      expect(await pendingWriteStorage(page)).toEqual([]);
    });

    test(`${f.name}: reload after an ambiguous commit confirms the revision and clears recovery`, async ({ page }) => {
      const version = await open(page, 'reload');
      const audits = await countAuditsForTarget(f.targetId);
      await f.fillEvidence(page, 'reload');
      await armFault(page, 'targetWriteAfter');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      expect(await pendingWriteStorage(page)).toHaveLength(1);
      await page.reload();
      await expect(page.locator(f.form)).toBeVisible({ timeout: 15_000 });
      await expect(status(page)).toContainText(/previous save of .* was confirmed/i, { timeout: 15_000 });
      await expect(page.locator(f.version)).toHaveValue(String(version + 1));
      await expect(page.locator(f.pending)).toHaveValue('');
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'idle');
      expect(await pendingWriteStorage(page)).toEqual([]);
      expect(await pendingEvidenceStorage(page)).toEqual([]);
      expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
    });

    test(`${f.name}: more than eight distinct attempts never evict the earliest commit; capacity refuses before writing`, async ({ page }) => {
      const version = await open(page, 'capacity');
      const audits = await countAuditsForTarget(f.targetId);
      const evidence = await countEvidenceForTarget(f.targetId);
      await f.edit(page, 1);
      await armFault(page, 'targetWriteAfter');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      const first = String(await state(page).getAttribute('data-org-attempt'));
      expect((await getDocument(f.docPath))?.lastAuditId).toBe(first);

      for (let step = 2; step <= 8; step += 1) {
        await f.edit(page, step);
        await armFault(page, 'targetRead');
        await page.locator(f.save).click();
        await expect.poll(() => journalIds(page), { timeout: 20_000 }).toHaveLength(step);
        await settleArmedSave(page, f.form, 'targetRead');
        await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown');
      }
      const full = await journalIds(page);
      expect(full[0]).toBe(first);
      expect(new Set(full).size).toBe(8);

      // An identical retry at capacity is still admitted and adds nothing.
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await settleArmedSave(page, f.form, 'targetRead');
      expect(await journalIds(page)).toEqual(full);

      // A distinct ninth attempt is refused before its evidence or target write.
      await f.fillEvidence(page, 'capacity');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/too many earlier attempts/i, { timeout: 20_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown');
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      expect(await journalIds(page)).toEqual(full);
      expect(await countEvidenceForTarget(f.targetId)).toBe(evidence);
      expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);

      // Connectivity returns: admission recognises the earliest commit and keeps the newer draft.
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/earlier attempt of this .* save was applied/i, { timeout: 20_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict');
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      await expect(page.locator(f.locator)).not.toHaveValue('');
      expect(await pendingWriteStorage(page)).toEqual([]);
      const doc = await getDocument(f.docPath);
      expect(doc?.lastAuditId).toBe(first);
      expect(Number(doc?.version)).toBe(version + 1);
      expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
      expect(await countEvidenceForTarget(f.targetId)).toBe(evidence);
    });

    test(`${f.name}: background settlement after a refused attempt keeps its draft and marks it stale`, async ({ page }) => {
      const version = await open(page, 'refused-bg');
      const audits = await countAuditsForTarget(f.targetId);
      const evidence = await countEvidenceForTarget(f.targetId);
      await f.edit(page, 1);
      const committedValue = await page.locator(f.editField).inputValue();
      await armFault(page, 'targetWriteAfter');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      const first = String(await state(page).getAttribute('data-org-attempt'));
      for (let step = 2; step <= 8; step += 1) {
        await f.edit(page, step);
        await armFault(page, 'targetRead');
        await page.locator(f.save).click();
        await expect.poll(() => journalIds(page), { timeout: 20_000 }).toHaveLength(step);
        await settleArmedSave(page, f.form, 'targetRead');
      }
      await f.fillEvidence(page, 'refused-bg');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/too many earlier attempts/i, { timeout: 20_000 });
      const refusedAttempt = await state(page).getAttribute('data-org-attempt');
      expect(refusedAttempt).not.toBe(first);
      const draftValue = await page.locator(f.editField).inputValue();
      const locator = await page.locator(f.locator).inputValue();
      const pendingId = await page.locator(f.pending).inputValue();
      expect(locator).not.toBe('');
      expect(pendingId).not.toBe('');

      // Reads recover; only background reconciliation runs (no Save, no Reload).
      await revalidateOrganizationAccess(page);
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
      await expect(status(page)).toContainText(/previous save .* was confirmed/i);
      await expect(status(page)).toContainText(/current edits were not saved and are kept/i);
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      await expect(page.locator(f.editField)).toHaveValue(draftValue);
      await expect(page.locator(f.locator)).toHaveValue(locator);
      await expect(page.locator(f.pending)).toHaveValue(pendingId);
      await expect(page.locator(f.version)).toHaveValue(String(version));
      expect(await pendingWriteStorage(page)).toEqual([]);
      expect((await pendingEvidenceStorage(page)).length).toBeGreaterThan(0);
      const doc = await getDocument(f.docPath);
      expect(doc?.lastAuditId).toBe(first);
      expect(Number(doc?.version)).toBe(version + 1);
      expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
      expect(await countEvidenceForTarget(f.targetId)).toBe(evidence);
      expect(await countAuditsForTarget(String(refusedAttempt))).toBe(0);

      // The stale draft is not writable: Save stays refused until an explicit reload.
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict');
      expect(Number((await getDocument(f.docPath))?.version)).toBe(version + 1);
      page.once('dialog', (dialog) => void dialog.accept());
      await page.locator(f.form.includes('group') ? '#org-group-reload' : '#org-settings-reload').click();
      await expect(page.locator(f.version)).toHaveValue(String(version + 1), { timeout: 20_000 });
      await expect(page.locator(f.editField)).toHaveValue(committedValue);
    });

    test(`${f.name}: an older reconciliation completing during a newer save leaves the newer save intact`, async ({ page }) => {
      const version = await open(page, 'stale-reconcile');
      await f.edit(page, 1);
      await armFault(page, 'targetWriteBefore');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      expect(Number((await getDocument(f.docPath))?.version)).toBe(version);

      await armEvidenceDelay(page, 'reads');
      await revalidateOrganizationAccess(page);
      await waitForEvidenceDelayArmed(page, 'reads');
      await expect(state(page)).toHaveAttribute('data-org-operation', 'reconcile');

      await f.edit(page, 2);
      await expect(state(page)).toHaveAttribute('data-org-operation', 'idle');
      await page.locator(f.save).click();
      await expect(page.locator(f.version)).toHaveValue(String(version + 1), { timeout: 20_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'idle');
      const committed = await getDocument(f.docPath);

      await releaseEvidenceDelay(page, 'reads');
      await page.waitForFunction(() => window.__1907OrganizationEvidenceDelay?.readWaiting === false);
      await page.waitForTimeout(0);
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'idle');
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      await expect(status(page)).not.toContainText(/changed since you opened|changed again/i);
      await expect(page.locator(f.version)).toHaveValue(String(version + 1));
      expect((await getDocument(f.docPath))?.lastAuditId).toBe(committed?.lastAuditId);
      expect(await pendingWriteStorage(page)).toEqual([]);
    });

    test(`${f.name}: transient evidence read failure keeps the reference; retry recovers without duplicates`, async ({ page }) => {
      const version = await open(page, 'transient');
      const evidence = await countEvidenceForTarget(f.targetId);
      await f.fillEvidence(page, 'transient');
      const locatorText = await page.locator(f.locator).inputValue();
      await armFault(page, 'evidenceAppendAfter');
      await armFault(page, 'evidenceRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'recovery-unverified', { timeout: 20_000 });
      await expect(page.locator(f.recovery)).toBeVisible();
      await expect(page.locator(f.recovery)).toContainText(/could not be confirmed/i);
      const pendingId = await page.locator(f.pending).inputValue();
      expect(pendingId).not.toBe('');
      expect((await pendingEvidenceStorage(page)).some((row) => row.value.includes(pendingId))).toBe(true);
      expect(Number((await getDocument(f.docPath))?.version)).toBe(version);
      expect(await countEvidenceForTarget(f.targetId)).toBe(evidence + 1);

      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/has not been confirmed/i);

      await armFault(page, 'evidenceRead');
      await page.locator(f.retry).click();
      await expect(status(page)).toContainText(/still could not be confirmed/i, { timeout: 20_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'recovery-unverified');
      await expect(page.locator(f.locator)).toHaveValue('');
      expect((await pendingEvidenceStorage(page)).some((row) => row.value.includes(pendingId))).toBe(true);

      await page.locator(f.retry).click();
      await expect(status(page)).toContainText(/checked against the server/i, { timeout: 20_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'idle');
      await expect(page.locator(f.locator)).toHaveValue(locatorText);
      await expect(page.locator(f.pending)).toHaveValue(pendingId);

      await page.locator(f.save).click();
      await expect(page.locator(f.version)).toHaveValue(String(version + 1), { timeout: 20_000 });
      expect((await getDocument(f.docPath))?.evidenceId).toBe(pendingId);
      expect(await countEvidenceForTarget(f.targetId)).toBe(evidence + 1);
      expect(await countAuditsForTarget(pendingId)).toBe(1);
      expect(await pendingEvidenceStorage(page)).toEqual([]);
    });

    test(`${f.name}: evidence committed before an interrupted response is recovered after reload`, async ({ page }) => {
      const version = await open(page, 'interrupted');
      const evidence = await countEvidenceForTarget(f.targetId);
      await f.fillEvidence(page, 'interrupted');
      const locatorText = await page.locator(f.locator).inputValue();
      await armFault(page, 'evidenceAppendAfter');
      await armFault(page, 'evidenceRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'recovery-unverified', { timeout: 20_000 });
      const pendingId = await page.locator(f.pending).inputValue();

      await page.reload();
      await expect(page.locator(f.form)).toBeVisible({ timeout: 15_000 });
      await expect(page.locator(f.pending)).toHaveValue(pendingId, { timeout: 15_000 });
      await expect(page.locator(f.locator)).toHaveValue(locatorText);
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'idle');
      await page.locator(f.save).click();
      await expect(page.locator(f.version)).toHaveValue(String(version + 1), { timeout: 20_000 });
      expect((await getDocument(f.docPath))?.evidenceId).toBe(pendingId);
      expect(await countEvidenceForTarget(f.targetId)).toBe(evidence + 1);
      expect(await countAuditsForTarget(pendingId)).toBe(1);
    });

    test(`${f.name}: sign-out during an unknown outcome purges every recovery reference`, async ({ page }) => {
      await open(page, 'signout');
      await f.fillEvidence(page, 'signout');
      await armFault(page, 'targetWriteAfter');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      expect(await pendingWriteStorage(page)).toHaveLength(1);
      await signOut(page);
      await expect(page.locator(f.form)).toBeHidden({ timeout: 15_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'access-lost');
      expect(await pendingWriteStorage(page)).toEqual([]);
      expect(await pendingEvidenceStorage(page)).toEqual([]);
      await expect(page.locator(f.locator)).toHaveValue('');
    });

    /** A appends evidence and commits; the response is lost and the immediate reconcile fails. */
    async function commitAWithUnknownOutcome(page: Page, label: string) {
      const version = await open(page, label);
      const audits = await countAuditsForTarget(f.targetId);
      const evidence = await countEvidenceForTarget(f.targetId);
      await f.fillEvidence(page, 'identity');
      const locatorText = await page.locator(f.locator).inputValue();
      await armFault(page, 'targetWriteAfter');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      const pendingA = await page.locator(f.pending).inputValue();
      const attemptA = String(await state(page).getAttribute('data-org-attempt'));
      expect(attemptA).toMatch(/^oa_/);
      const committedA = await getDocument(f.docPath);
      expect(committedA?.lastAuditId).toBe(attemptA);
      expect(committedA?.evidenceId).toBe(pendingA);
      expect(Number(committedA?.version)).toBe(version + 1);
      return { version, audits, evidence, locatorText, pendingA, attemptA };
    }

    /** B: a new reserved evidence id superseding A, with exactly the same visible values. */
    async function startSupersedingB(page: Page, pendingA: string, locatorText: string): Promise<string> {
      await page.locator(f.supersede).click();
      await expect(page.locator(f.pending)).not.toHaveValue(pendingA, { timeout: 15_000 });
      await expect(status(page)).toContainText(/supersedes the previous attempt/i);
      const pendingB = await page.locator(f.pending).inputValue();
      expect(pendingB).toMatch(/^ev_/);
      await f.fillEvidence(page, 'identity');
      await expect(page.locator(f.locator)).toHaveValue(locatorText);
      expect((await pendingEvidenceStorage(page)).some((row) => row.value.includes(pendingB))).toBe(true);
      return pendingB;
    }

    test(`${f.name}: background reconciliation of committed A leaves superseding B’s draft and reference intact`, async ({ page }) => {
      const a = await commitAWithUnknownOutcome(page, 'identity-bg');
      const pendingB = await startSupersedingB(page, a.pendingA, a.locatorText);

      await revalidateOrganizationAccess(page);
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
      await expect(status(page)).toContainText(/earlier .*save was applied/i);
      await expect(status(page)).not.toContainText(/saved\./i);
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      await expect(page.locator(f.pending)).toHaveValue(pendingB);
      await expect(page.locator(f.locator)).toHaveValue(a.locatorText);
      expect((await pendingEvidenceStorage(page)).some((row) => row.value.includes(pendingB))).toBe(true);
      expect(await pendingWriteStorage(page)).toEqual([]);
      const doc = await getDocument(f.docPath);
      expect(doc?.lastAuditId).toBe(a.attemptA);
      expect(doc?.evidenceId).toBe(a.pendingA);
      expect(Number(doc?.version)).toBe(a.version + 1);
      expect(await getDocument(`organizationEvidence/${pendingB}`)).toBeNull();
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 1);
      expect(await countEvidenceForTarget(f.targetId)).toBe(a.evidence + 1);

      // Saving stays blocked on the moved base; after reload B is re-entered and links once.
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/changed since you opened/i);
      await page.reload();
      await expect(page.locator(f.form)).toBeVisible({ timeout: 15_000 });
      await expect(page.locator(f.pending)).toHaveValue(pendingB, { timeout: 15_000 });
      await expect(page.locator(f.version)).toHaveValue(String(a.version + 1));
      await f.fillEvidence(page, 'identity');
      await page.locator(f.save).click();
      await expect(page.locator(f.version)).toHaveValue(String(a.version + 2), { timeout: 20_000 });
      const saved = await getDocument(f.docPath);
      expect(saved?.evidenceId).toBe(pendingB);
      expect(saved?.lastAuditId).not.toBe(a.attemptA);
      expect((await getDocument(`organizationEvidence/${pendingB}`))?.supersedesEvidenceId).toBe(a.pendingA);
      expect(await countEvidenceForTarget(f.targetId)).toBe(a.evidence + 2);
      expect(await countAuditsForTarget(pendingB)).toBe(1);
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 2);
      expect(await pendingEvidenceStorage(page)).toEqual([]);
      expect(await pendingWriteStorage(page)).toEqual([]);
    });

    test(`${f.name}: saving superseding B before reconciliation gets a new audit id and never reports success`, async ({ page }) => {
      const a = await commitAWithUnknownOutcome(page, 'identity-save');
      const pendingB = await startSupersedingB(page, a.pendingA, a.locatorText);

      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
      await expect(status(page)).toContainText(/earlier .*save was applied/i);
      await expect(status(page)).not.toContainText(/saved\./i);
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      const attemptB = String(await state(page).getAttribute('data-org-attempt'));
      expect(attemptB).toMatch(/^oa_/);
      expect(attemptB).not.toBe(a.attemptA);
      const doc = await getDocument(f.docPath);
      expect(doc?.lastAuditId).toBe(a.attemptA);
      expect(doc?.evidenceId).toBe(a.pendingA);
      expect(Number(doc?.version)).toBe(a.version + 1);
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 1);
      expect((await getDocument(`organizationEvidence/${pendingB}`))?.supersedesEvidenceId).toBe(a.pendingA);
      expect(await countEvidenceForTarget(f.targetId)).toBe(a.evidence + 2);
      expect(await countAuditsForTarget(pendingB)).toBe(1);
      await expect(page.locator(f.pending)).toHaveValue(pendingB);
      await expect(page.locator(f.locator)).toHaveValue(a.locatorText);
      expect((await pendingEvidenceStorage(page)).some((row) => row.value.includes(pendingB))).toBe(true);
      expect(await pendingWriteStorage(page)).toEqual([]);

      // An explicit retry of B stays blocked rather than reporting A's commit as B's success.
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/changed since you opened/i);
      expect(Number((await getDocument(f.docPath))?.version)).toBe(a.version + 1);

      // After reload B is restored from the server and links without a duplicate append.
      await page.reload();
      await expect(page.locator(f.form)).toBeVisible({ timeout: 15_000 });
      await expect(page.locator(f.pending)).toHaveValue(pendingB, { timeout: 15_000 });
      await expect(page.locator(f.locator)).toHaveValue(a.locatorText);
      await page.locator(f.save).click();
      await expect(page.locator(f.version)).toHaveValue(String(a.version + 2), { timeout: 20_000 });
      const saved = await getDocument(f.docPath);
      expect(saved?.evidenceId).toBe(pendingB);
      expect(saved?.lastAuditId).not.toBe(a.attemptA);
      expect(saved?.lastAuditId).not.toBe(attemptB);
      expect(await countEvidenceForTarget(f.targetId)).toBe(a.evidence + 2);
      expect(await countAuditsForTarget(pendingB)).toBe(1);
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 2);
      expect(await pendingEvidenceStorage(page)).toEqual([]);
      expect(await pendingWriteStorage(page)).toEqual([]);
    });

    test(`${f.name}: a changed payload after an unknown commit is a distinct operation, never false success`, async ({ page }) => {
      const a = await commitAWithUnknownOutcome(page, 'identity-payload');
      await page.locator(f.clearPending).click();
      await expect(page.locator(f.pending)).toHaveValue('');
      await f.edit(page, 3);
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
      await expect(status(page)).toContainText(/earlier .*save was applied/i);
      expect(await state(page).getAttribute('data-org-attempt')).not.toBe(a.attemptA);
      const doc = await getDocument(f.docPath);
      expect(doc?.lastAuditId).toBe(a.attemptA);
      expect(Number(doc?.version)).toBe(a.version + 1);
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 1);
      expect(await countEvidenceForTarget(f.targetId)).toBe(a.evidence + 1);
    });

    test(`${f.name}: a routine permission refresh keeps the operation; the identical retry commits once`, async ({ page }) => {
      const version = await open(page, 'identity-refresh');
      const audits = await countAuditsForTarget(f.targetId);
      await f.fillEvidence(page, 'refresh');
      await armFault(page, 'targetWriteBefore');
      await armFault(page, 'targetRead', 2);
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      const attempt = String(await state(page).getAttribute('data-org-attempt'));
      // The background reconcile also fails transiently: the outcome stays unknown and nothing is cleared.
      await revalidateOrganizationAccess(page);
      await page.waitForFunction(() => (window.__1907OrganizationEvidenceDelay?.faults.targetRead ?? 0) === 0);
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown');
      await expect(state(page)).toHaveAttribute('data-org-attempt', attempt);
      expect(await pendingWriteStorage(page)).toHaveLength(1);
      await page.locator(f.save).click();
      await expect(page.locator(f.version)).toHaveValue(String(version + 1), { timeout: 20_000 });
      expect((await getDocument(f.docPath))?.lastAuditId).toBe(attempt);
      expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
      expect(await pendingWriteStorage(page)).toEqual([]);
    });

    test(`${f.name}: disabling operational controls fails closed and purges recovery`, async ({ page }) => {
      await open(page, 'controls');
      await f.fillEvidence(page, 'controls');
      await armFault(page, 'targetWriteAfter');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      await patchDocument('organizationSettings/control', { enabled: false });
      try {
        await revalidateOrganizationAccess(page);
        await expect(page.locator(f.save)).toBeDisabled({ timeout: 15_000 });
        expect(await pendingWriteStorage(page)).toEqual([]);
        expect(await pendingEvidenceStorage(page)).toEqual([]);
      } finally {
        await patchDocument('organizationSettings/control', { enabled: true });
      }
    });

    /** A target-only save commits, its response is lost and the immediate reconcile fails. */
    async function commitTargetOnlyWithUnknownOutcome(page: Page, label: string) {
      const version = await open(page, label);
      const audits = await countAuditsForTarget(f.targetId);
      const evidence = await countEvidenceForTarget(f.targetId);
      await f.edit(page, 1);
      const edited = await page.locator(f.editField).inputValue();
      await armFault(page, 'targetWriteAfter');
      await armFault(page, 'targetRead');
      await page.locator(f.save).click();
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      const attempt = String(await state(page).getAttribute('data-org-attempt'));
      expect(attempt).toMatch(/^oa_/);
      const doc = await getDocument(f.docPath);
      expect(doc?.lastAuditId).toBe(attempt);
      expect(Number(doc?.version)).toBe(version + 1);
      return { version, audits, evidence, edited, attempt };
    }

    /** The draft is kept exactly and the earlier commit is reported, never replayed as this draft's success. */
    async function expectDraftKeptAfterEarlierCommit(page: Page, a: { version: number; audits: number; evidence: number; attempt: string }) {
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
      await expect(status(page)).toContainText(/earlier .*save was applied, but newer edits/i);
      await expect(status(page)).not.toContainText(/saved\./i);
      await expect(state(page)).toHaveAttribute('aria-busy', 'false');
      await expect(state(page)).toHaveAttribute('data-org-operation', 'idle');
      await expect(page.locator(f.version)).toHaveValue(String(a.version));
      expect(await pendingWriteStorage(page)).toEqual([]);
      const doc = await getDocument(f.docPath);
      expect(doc?.lastAuditId).toBe(a.attempt);
      expect(Number(doc?.version)).toBe(a.version + 1);
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 1);
      expect(await countEvidenceForTarget(f.targetId)).toBe(a.evidence);
    }

    test(`${f.name}: partial evidence entered after an ambiguous target-only save survives background reconciliation`, async ({ page }) => {
      const a = await commitTargetOnlyWithUnknownOutcome(page, 'own-partial');
      // Incomplete evidence is not part of any persistence intent, so identity alone would match A.
      await page.fill(f.locator, 'Partial newer locator.');
      await revalidateOrganizationAccess(page);
      await expectDraftKeptAfterEarlierCommit(page, a);
      await expect(page.locator(f.locator)).toHaveValue('Partial newer locator.');
      await expect(page.locator(f.editField)).toHaveValue(a.edited);
      await expect(page.locator(f.pending)).toHaveValue('');
      // Saving stays blocked on the moved base; nothing more is written.
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/changed since you opened/i);
      expect(Number((await getDocument(f.docPath))?.version)).toBe(a.version + 1);
    });

    test(`${f.name}: an edit made during background reconciliation is never replaced`, async ({ page }) => {
      const a = await commitTargetOnlyWithUnknownOutcome(page, 'own-during');
      await armEvidenceDelay(page, 'reads');
      await revalidateOrganizationAccess(page);
      await waitForEvidenceDelayArmed(page, 'reads');
      await expect(state(page)).toHaveAttribute('data-org-operation', 'reconcile');
      await f.edit(page, 2);
      const newer = await page.locator(f.editField).inputValue();
      await expect(state(page)).toHaveAttribute('data-org-operation', 'idle');
      await releaseEvidenceDelay(page, 'reads');
      await page.waitForFunction(() => window.__1907OrganizationEvidenceDelay?.readWaiting === false);
      // The retired reconcile changed nothing; the next one reports without replacing the edit.
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown');
      await expect(page.locator(f.editField)).toHaveValue(newer);
      await revalidateOrganizationAccess(page);
      await expectDraftKeptAfterEarlierCommit(page, a);
      await expect(page.locator(f.editField)).toHaveValue(newer);
    });

    test(`${f.name}: an edit reverted to the saved text still blocks background replacement`, async ({ page }) => {
      const a = await commitTargetOnlyWithUnknownOutcome(page, 'own-revert');
      await f.edit(page, 2);
      await page.fill(f.editField, a.edited);
      await revalidateOrganizationAccess(page);
      await expectDraftKeptAfterEarlierCommit(page, a);
      await expect(page.locator(f.editField)).toHaveValue(a.edited);
    });

    test(`${f.name}: a reserved but incomplete superseding attempt is kept when the earlier commit is confirmed`, async ({ page }) => {
      const a = await commitAWithUnknownOutcome(page, 'own-reserved');
      await page.locator(f.supersede).click();
      await expect(page.locator(f.pending)).not.toHaveValue(a.pendingA, { timeout: 15_000 });
      const pendingB = await page.locator(f.pending).inputValue();
      await revalidateOrganizationAccess(page);
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
      await expect(status(page)).toContainText(/earlier .*save was applied/i);
      await expect(page.locator(f.pending)).toHaveValue(pendingB);
      await expect(page.locator(f.locator)).toHaveValue('');
      const stored = await pendingEvidenceStorage(page);
      const refs = stored.map((row) => JSON.parse(row.value) as { pendingId: string; supersedesEvidenceId: string | null });
      // Only A's own reference was released; B keeps its reservation and its predecessor link to A.
      expect(refs.some((ref) => ref.pendingId === pendingB && ref.supersedesEvidenceId === a.pendingA)).toBe(true);
      expect(refs.every((ref) => ref.pendingId !== a.pendingA)).toBe(true);
      expect(await pendingWriteStorage(page)).toEqual([]);
      expect(await getDocument(`organizationEvidence/${pendingB}`)).toBeNull();
      expect(await countEvidenceForTarget(f.targetId)).toBe(a.evidence + 1);
    });

    test(`${f.name}: an untouched draft is still confirmed and reloaded by background reconciliation`, async ({ page }) => {
      const a = await commitTargetOnlyWithUnknownOutcome(page, 'own-untouched');
      await revalidateOrganizationAccess(page);
      await expect(page.locator(f.version)).toHaveValue(String(a.version + 1), { timeout: 20_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'idle');
      await expect(page.locator(f.editField)).toHaveValue(a.edited);
      expect(await pendingWriteStorage(page)).toEqual([]);
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 1);
    });

    test(`${f.name}: audit proof unavailable after another editor advances the target keeps the journal until a later read proves it`, async ({ page }) => {
      const a = await commitTargetOnlyWithUnknownOutcome(page, 'audit-later');
      await f.concurrentEdit(a.version + 2);
      await armFault(page, 'auditRead');
      await revalidateOrganizationAccess(page);
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
      await expect(status(page)).toContainText(/audit record could not be read yet/i);
      expect(await pendingWriteStorage(page)).toHaveLength(1);
      await expect(page.locator(f.editField)).toHaveValue(a.edited);

      // A newer save cannot overwrite the unresolved journal: the stale base blocks it first.
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/changed since you opened/i);
      expect(await pendingWriteStorage(page)).toHaveLength(1);

      await revalidateOrganizationAccess(page);
      await expect(status(page)).toContainText(/save was applied, and the record has changed again/i, { timeout: 20_000 });
      await expect(state(page)).toHaveAttribute('data-org-save-state', 'conflict');
      expect(await pendingWriteStorage(page)).toEqual([]);
      await expect(page.locator(f.editField)).toHaveValue(a.edited);
      const doc = await getDocument(f.docPath);
      expect(Number(doc?.version)).toBe(a.version + 2);
      expect(doc?.lastAuditId).toBe('oa_concurrentwriter');
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 1);
    });

    test(`${f.name}: reload while audit proof is unavailable keeps the journal; a later check settles it`, async ({ page }) => {
      const a = await commitTargetOnlyWithUnknownOutcome(page, 'audit-reload');
      await f.concurrentEdit(a.version + 2);
      await armFaultOnNextLoad(page, 'auditRead', 50);
      await page.reload();
      await expect(page.locator(f.form)).toBeVisible({ timeout: 15_000 });
      await expect(status(page)).toContainText(/could not be confirmed yet/i, { timeout: 15_000 });
      await expect(page.locator(f.version)).toHaveValue(String(a.version + 2));
      expect(await pendingWriteStorage(page)).toHaveLength(1);

      // A newer save from the reloaded base never silently replaces the unresolved journal.
      await f.edit(page, 3);
      await page.locator(f.save).click();
      await expect(status(page)).toContainText(/earlier save from this session could not be confirmed yet/i, { timeout: 20_000 });
      expect(await pendingWriteStorage(page)).toHaveLength(1);
      expect(Number((await getDocument(f.docPath))?.version)).toBe(a.version + 2);
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 1);

      await disarmFault(page, 'auditRead');
      await revalidateOrganizationAccess(page);
      await expect(status(page)).toContainText(/previous save was applied, and the .* changed since/i, { timeout: 20_000 });
      expect(await pendingWriteStorage(page)).toEqual([]);
      await expect(page.locator(f.version)).toHaveValue(String(a.version + 2));
      expect(await countAuditsForTarget(f.targetId)).toBe(a.audits + 1);
    });

    for (const reviewBy of ['', '2027-02-10']) {
      test(`${f.name}: evidence recovery restores ${reviewBy ? 'a dated' : 'a null'} review date exactly and links the original once`, async ({ page }) => {
        const version = await open(page, reviewBy ? 'review-dated' : 'review-null');
        // The record carries a review date first, so a restore that skipped null would leave it set.
        await page.fill(f.reviewBy, '2027-05-01');
        await page.locator(f.save).click();
        await expect(page.locator(f.version)).toHaveValue(String(version + 1), { timeout: 20_000 });
        const evidence = await countEvidenceForTarget(f.targetId);
        const audits = await countAuditsForTarget(f.targetId);

        await f.fillEvidence(page, reviewBy ? 'review-dated' : 'review-null');
        await page.fill(f.reviewBy, reviewBy);
        const locatorText = await page.locator(f.locator).inputValue();
        await armFault(page, 'evidenceAppendAfter');
        await armFault(page, 'evidenceRead');
        await page.locator(f.save).click();
        await expect(state(page)).toHaveAttribute('data-org-save-state', 'recovery-unverified', { timeout: 20_000 });
        const pendingId = await page.locator(f.pending).inputValue();
        expect((await getDocument(`organizationEvidence/${pendingId}`))?.reviewBy ?? null).toBe(reviewBy || null);

        await page.reload();
        await expect(page.locator(f.form)).toBeVisible({ timeout: 15_000 });
        await expect(page.locator(f.pending)).toHaveValue(pendingId, { timeout: 15_000 });
        await expect(page.locator(f.locator)).toHaveValue(locatorText);
        await expect(page.locator(f.reviewBy)).toHaveValue(reviewBy);
        await page.locator(f.save).click();
        await expect(page.locator(f.version)).toHaveValue(String(version + 2), { timeout: 20_000 });
        const saved = await getDocument(f.docPath);
        expect(saved?.evidenceId).toBe(pendingId);
        expect(saved?.reviewBy ?? null).toBe(reviewBy || null);
        const stored = await getDocument(`organizationEvidence/${pendingId}`);
        expect(stored?.reviewBy ?? null).toBe(reviewBy || null);
        expect(stored?.supersedesEvidenceId ?? null).toBeNull();
        expect(await countEvidenceForTarget(f.targetId)).toBe(evidence + 1);
        expect(await countAuditsForTarget(pendingId)).toBe(1);
        expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
        expect(await pendingEvidenceStorage(page)).toEqual([]);
      });
    }
  }
});

test.describe('B5a local group creation recovery', () => {
  test.beforeAll(async () => {
    requireEmulators();
    for (const existing of getApps()) await deleteApp(existing);
    app = initializeApp({ apiKey: 'demo', projectId: PROJECT_ID, appId: '1:demo:web:org-create-recovery' });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    if (app) await deleteApp(app);
  });

  test.beforeEach(() => {
    requireEmulators();
  });

  const form = (page: Page) => page.locator('#organization-group-form');
  const status = (page: Page) => page.locator('#organization-admin-status');

  async function startCreate(page: Page, label: string, withEvidence: boolean) {
    await seedSyntheticGroups();
    const groupId = `local-create-${label}-${Date.now()}`;
    const uid = await signInWithRole(page, `org-create-${label}-${Date.now()}@example.com`, `Create ${label}`, 'administrator');
    await page.goto('/admin/organization/group/?new=1');
    await expect(form(page)).toBeVisible({ timeout: 15_000 });
    await page.fill('#org-group-id-input', groupId);
    await page.fill('#org-group-name', `Create ${label}`);
    await page.fill('#org-group-summary', `Create path ${label}.`);
    if (withEvidence) {
      await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
      await page.fill('#org-evidence-observed', '2026-12-18');
      await page.fill('#org-evidence-locator', `Create locator ${label}.`);
    }
    return { groupId, uid };
  }

  async function ambiguousCommittedCreate(page: Page, label: string, withEvidence: boolean) {
    const started = await startCreate(page, label, withEvidence);
    await armFault(page, 'targetWriteAfter');
    await armFault(page, 'targetRead');
    await page.locator('#org-group-save').click();
    await expect(form(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
    const attempt = String(await form(page).getAttribute('data-org-attempt'));
    const doc = await getDocument(`organizationGroups/${started.groupId}`);
    expect(doc?.lastAuditId).toBe(attempt);
    expect(Number(doc?.version)).toBe(1);
    // The journal and the opaque create pointer: ids only, never draft text.
    const keys = await pendingWriteStorage(page);
    expect(keys).toHaveLength(2);
    const values = await page.evaluate((list) => list.map((key) => sessionStorage.getItem(key) ?? ''), keys);
    for (const value of values) expect(value).not.toContain('Create path');
    return { ...started, attempt };
  }

  async function expectAdopted(page: Page, groupId: string, withEvidence: boolean) {
    await expect(page).toHaveURL(new RegExp(`\\?id=${groupId}$`), { timeout: 20_000 });
    await expect(page.locator('#org-group-version')).toHaveValue('1', { timeout: 20_000 });
    await expect(form(page)).toHaveAttribute('data-org-save-state', 'idle');
    await expect(form(page)).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue('');
    expect(await pendingWriteStorage(page)).toEqual([]);
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    expect(await countAuditsForTarget(groupId)).toBe(1);
    expect(await countEvidenceForTarget(groupId)).toBe(withEvidence ? 1 : 0);
  }

  for (const withEvidence of [false, true]) {
    const label = withEvidence ? 'evidence' : 'plain';

    test(`reload on ?new=1 after a committed create (${label}) opens the created group`, async ({ page }) => {
      const { groupId } = await ambiguousCommittedCreate(page, `reload-${label}`, withEvidence);
      await page.reload();
      await expectAdopted(page, groupId, withEvidence);
      await expect(status(page)).toContainText(/previous save of this group was confirmed/i);
      // A later visit to ?new=1 starts a clean draft.
      await page.goto('/admin/organization/group/?new=1');
      await expect(form(page)).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('#org-group-id-input')).toHaveValue('');
      await expect(page).toHaveURL(/\?new=1$/);
    });

    test(`background reconciliation after a committed create (${label}) opens the created group`, async ({ page }) => {
      const { groupId } = await ambiguousCommittedCreate(page, `bg-${label}`, withEvidence);
      await revalidateOrganizationAccess(page);
      await expectAdopted(page, groupId, withEvidence);
    });

    test(`interrupted before the create (${label}): reload keeps a create draft and the identical retry creates once`, async ({ page }) => {
      const { groupId } = await startCreate(page, `before-${label}`, withEvidence);
      await armFault(page, 'targetWriteBefore');
      await armFault(page, 'targetRead');
      await page.locator('#org-group-save').click();
      await expect(form(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
      expect(await getDocument(`organizationGroups/${groupId}`)).toBeNull();
      expect(await pendingWriteStorage(page)).toHaveLength(2);

      await page.reload();
      await expect(form(page)).toBeVisible({ timeout: 15_000 });
      await expect(page).toHaveURL(/\?new=1$/);
      await expect(status(page)).toContainText(/did not reach the server/i, { timeout: 15_000 });
      expect(await pendingWriteStorage(page)).toEqual([]);
      expect(await getDocument(`organizationGroups/${groupId}`)).toBeNull();
      if (withEvidence) {
        // The appended evidence is restored exactly from the server for an identical retry.
        await expect(page.locator('#org-group-id-input')).toHaveValue(groupId);
        await expect(page.locator('#org-evidence-locator')).toHaveValue(`Create locator before-${label}.`);
      } else {
        await page.fill('#org-group-id-input', groupId);
      }
      await page.fill('#org-group-name', `Create before-${label}`);
      await page.locator('#org-group-save').click();
      await expectAdopted(page, groupId, withEvidence);
    });

    test(`a duplicate-create refusal during failed reconciliation (${label}) keeps the journal and pointer until recovery`, async ({ page }) => {
      const { groupId, attempt } = await ambiguousCommittedCreate(page, `dup-${label}`, withEvidence);
      // Identical retry: the adapter refuses the duplicate and the reconciliation read fails again.
      await armFault(page, 'targetRead');
      await page.locator('#org-group-save').click();
      await expect(status(page)).toContainText(/already exists/i, { timeout: 20_000 });
      await expect(status(page)).toContainText(/could not be confirmed yet/i);
      await expect(form(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown');
      await expect(form(page)).toHaveAttribute('aria-busy', 'false');
      await expect(form(page)).toHaveAttribute('data-org-attempt', attempt);
      await expect(page).toHaveURL(/\?new=1$/);
      expect(await pendingWriteStorage(page)).toHaveLength(2);
      expect(await journalIds(page)).toEqual([attempt]);

      if (!withEvidence) {
        // Modified retry: a new attempt joins the journal; the committed one is kept.
        await page.fill('#org-group-summary', `Modified dup-${label}.`);
        await armFault(page, 'targetRead');
        await page.locator('#org-group-save').click();
        await expect.poll(() => journalIds(page), { timeout: 20_000 }).toHaveLength(2);
        await settleArmedSave(page, '#organization-group-form', 'targetRead');
        expect((await journalIds(page))[0]).toBe(attempt);
        await expect(status(page)).toContainText(/already exists/i);
        await expect(form(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown');
        expect(await pendingWriteStorage(page)).toHaveLength(2);
      }
      expect(await countAuditsForTarget(groupId)).toBe(1);
      expect(await countEvidenceForTarget(groupId)).toBe(withEvidence ? 1 : 0);

      // Reload while still unresolved: the create stays recoverable.
      await armFaultOnNextLoad(page, 'targetRead', 1);
      await page.reload();
      await expect(form(page)).toBeVisible({ timeout: 15_000 });
      await expect(status(page)).toContainText(/could not be confirmed yet/i, { timeout: 15_000 });
      await expect(page).toHaveURL(/\?new=1$/);
      expect(await pendingWriteStorage(page)).toHaveLength(2);
      expect((await journalIds(page))[0]).toBe(attempt);

      // Connectivity returns: background reconciliation adopts the earliest, committed create.
      await disarmFault(page, 'targetRead');
      await revalidateOrganizationAccess(page);
      await expectAdopted(page, groupId, withEvidence);
      expect((await getDocument(`organizationGroups/${groupId}`))?.lastAuditId).toBe(attempt);
    });
  }

  for (const withEvidence of [false, true]) {
    const label = withEvidence ? 'evidence' : 'plain';

    test(`background confirmation of create A never reloads over a ninth attempt refused at capacity (${label})`, async ({ page }) => {
      const { groupId, attempt } = await ambiguousCommittedCreate(page, `cap-${label}`, false);
      for (let n = 2; n <= 8; n += 1) {
        await page.fill('#org-group-summary', `Unresolved attempt ${n}.`);
        await armFault(page, 'targetRead');
        await page.locator('#org-group-save').click();
        await expect.poll(() => journalIds(page), { timeout: 20_000 }).toHaveLength(n);
        await settleArmedSave(page, '#organization-group-form', 'targetRead');
      }
      await page.fill('#org-group-name', `Ninth name ${label}`);
      await page.fill('#org-group-summary', `Ninth draft ${label}.`);
      if (withEvidence) {
        await page.selectOption('#org-evidence-kind', 'lodge-minutes-reference');
        await page.fill('#org-evidence-observed', '2026-12-19');
        await page.fill('#org-evidence-locator', `Ninth locator ${label}.`);
      }
      await armFault(page, 'targetRead');
      await page.locator('#org-group-save').click();
      await expect(status(page)).toContainText(/too many earlier attempts/i, { timeout: 20_000 });
      await expect(form(page)).toHaveAttribute('data-org-save-state', 'outcome-unknown');
      const refused = String(await form(page).getAttribute('data-org-attempt'));
      expect(refused).not.toBe(attempt);
      expect(await journalIds(page)).not.toContain(refused);
      const pendingId = await page.locator('#org-group-pending-evidence-id').inputValue();
      if (withEvidence) expect(pendingId).not.toBe('');

      // The refused draft stays untouched; reads recover and only background reconciliation runs.
      await revalidateOrganizationAccess(page);
      await expect(form(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
      await expect(status(page)).toContainText(/earlier group save was applied, but newer edits/i);
      await expect(form(page)).toHaveAttribute('aria-busy', 'false');
      await expect(page).toHaveURL(new RegExp(`\\?id=${groupId}$`));
      await expect(page.locator('#org-group-name')).toHaveValue(`Ninth name ${label}`);
      await expect(page.locator('#org-group-summary')).toHaveValue(`Ninth draft ${label}.`);
      await expect(page.locator('#org-group-pending-evidence-id')).toHaveValue(pendingId);
      if (withEvidence) {
        await expect(page.locator('#org-evidence-locator')).toHaveValue(`Ninth locator ${label}.`);
        expect((await pendingEvidenceStorage(page)).length).toBeGreaterThan(0);
      } else {
        expect(await pendingEvidenceStorage(page)).toEqual([]);
      }
      expect(await pendingWriteStorage(page)).toEqual([]);
      const doc = await getDocument(`organizationGroups/${groupId}`);
      expect(doc?.lastAuditId).toBe(attempt);
      expect(Number(doc?.version)).toBe(1);
      expect(await countAuditsForTarget(groupId)).toBe(1);
      expect(await countEvidenceForTarget(groupId)).toBe(0);
      expect(await countAuditsForTarget(refused)).toBe(0);

      // Save stays refused; only an explicit reload replaces the draft with A.
      await page.locator('#org-group-save').click();
      await expect(form(page)).toHaveAttribute('data-org-save-state', 'conflict');
      expect(await countAuditsForTarget(groupId)).toBe(1);
      page.once('dialog', (dialog) => void dialog.accept());
      await page.locator('#org-group-reload').click();
      await expect(page.locator('#org-group-version')).toHaveValue('1', { timeout: 20_000 });
      await expect(page.locator('#org-group-summary')).toHaveValue(`Create path cap-${label}.`);
    });
  }

  test('account switching after a refused create retry purges recovery; the other account never adopts it', async ({ page }) => {
    const { groupId } = await ambiguousCommittedCreate(page, 'dup-switch', false);
    await armFault(page, 'targetRead');
    await page.locator('#org-group-save').click();
    await expect(status(page)).toContainText(/already exists/i, { timeout: 20_000 });
    expect(await pendingWriteStorage(page)).toHaveLength(2);
    await signOut(page);
    await expect(form(page)).toBeHidden({ timeout: 15_000 });
    expect(await pendingWriteStorage(page)).toEqual([]);
    await signInWithRole(page, `org-create-dupother-${Date.now()}@example.com`, 'Create Dup Other', 'administrator');
    await page.goto('/admin/organization/group/?new=1');
    await expect(form(page)).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\?new=1$/);
    await expect(page.locator('#org-group-id-input')).toHaveValue('');
    expect(await countAuditsForTarget(groupId)).toBe(1);
  });

  test('revocation after a refused create retry fails closed and purges recovery', async ({ page }) => {
    const { uid } = await ambiguousCommittedCreate(page, 'dup-revoke', false);
    await armFault(page, 'targetRead');
    await page.locator('#org-group-save').click();
    await expect(status(page)).toContainText(/already exists/i, { timeout: 20_000 });
    await setRoleViaEmulator(uid, 'member');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await expect(form(page)).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => pendingWriteStorage(page), { timeout: 15_000 }).toEqual([]);
    expect(await pendingEvidenceStorage(page)).toEqual([]);
  });

  test('edits after an ambiguous create are kept; the page points at the created group without replacing them', async ({ page }) => {
    const { groupId } = await ambiguousCommittedCreate(page, 'edited', false);
    await page.fill('#org-group-summary', 'Newer unsaved create edit.');
    await revalidateOrganizationAccess(page);
    await expect(form(page)).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
    await expect(status(page)).toContainText(/earlier group save was applied, but newer edits/i);
    await expect(page.locator('#org-group-summary')).toHaveValue('Newer unsaved create edit.');
    await expect(page).toHaveURL(new RegExp(`\\?id=${groupId}$`));
    expect(await pendingWriteStorage(page)).toEqual([]);
    expect(await countAuditsForTarget(groupId)).toBe(1);
    page.once('dialog', (dialog) => void dialog.accept());
    await page.locator('#org-group-reload').click();
    await expect(page.locator('#org-group-version')).toHaveValue('1', { timeout: 20_000 });
    await expect(page.locator('#org-group-summary')).toHaveValue('Create path edited.');
  });

  test('another editor’s create is never adopted as ours', async ({ page }) => {
    const { groupId } = await startCreate(page, 'other', true);
    await patchDocument(`organizationGroups/${groupId}`, {
      ...groupFields({
        groupId,
        classification: 'local-committee',
        name: 'Other editor',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        localSummary: 'Created by another editor.',
      }),
      version: 1,
      lastAuditId: 'oa_othercreator',
    });
    await page.locator('#org-group-save').click();
    await expect(status(page)).toContainText(/already exists|changed since you opened/i, { timeout: 20_000 });
    await expect(page).toHaveURL(/\?new=1$/);
    expect(await pendingWriteStorage(page)).toEqual([]);
    const doc = await getDocument(`organizationGroups/${groupId}`);
    expect(doc?.lastAuditId).toBe('oa_othercreator');
    expect(Number(doc?.version)).toBe(1);
    expect(await countAuditsForTarget(groupId)).toBe(0);
    await page.reload();
    await expect(form(page)).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\?new=1$/);
    await expect(status(page)).not.toContainText(/confirmed/i);
  });

  test('sign-out during create recovery purges the pointer; another account never adopts it', async ({ page }) => {
    const { groupId } = await ambiguousCommittedCreate(page, 'signout', true);
    await signOut(page);
    await expect(form(page)).toBeHidden({ timeout: 15_000 });
    expect(await pendingWriteStorage(page)).toEqual([]);
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    await signInWithRole(page, `org-create-other-${Date.now()}@example.com`, 'Create Other', 'administrator');
    await page.goto('/admin/organization/group/?new=1');
    await expect(form(page)).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\?new=1$/);
    await expect(page.locator('#org-group-id-input')).toHaveValue('');
    expect(await countAuditsForTarget(groupId)).toBe(1);
  });

  test('revocation during create recovery fails closed and purges recovery', async ({ page }) => {
    const { uid } = await ambiguousCommittedCreate(page, 'revoke', false);
    await setRoleViaEmulator(uid, 'member');
    await page.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await expect(form(page)).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => pendingWriteStorage(page), { timeout: 15_000 }).toEqual([]);
    expect(await pendingEvidenceStorage(page)).toEqual([]);
    await expect(page).toHaveURL(/\?new=1$/);
  });
});

test.describe('B5a detached settlement of absent-record creates', () => {
  test.beforeAll(async () => {
    requireEmulators();
    for (const existing of getApps()) await deleteApp(existing);
    app = initializeApp({ apiKey: 'demo', projectId: PROJECT_ID, appId: '1:demo:web:org-absent-create' });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    await seedLodgeSettings();
    if (app) await deleteApp(app);
  });

  test.beforeEach(() => {
    requireEmulators();
  });

  interface AbsentCreate {
    name: string;
    url: string;
    form: string;
    save: string;
    version: string;
    pending: string;
    locator: string;
    reload: string;
    docPath: string;
    targetId: string;
    editField: string;
    prepare: () => Promise<void>;
    restore: () => Promise<void>;
    edit: (page: Page, step: number) => Promise<void>;
    fillEvidence: (page: Page) => Promise<void>;
  }

  const FORMS: AbsentCreate[] = [
    {
      name: 'standing committee overlay creation',
      url: '/admin/organization/group/?id=moose-legion',
      form: '#organization-group-form',
      save: '#org-group-save',
      version: '#org-group-version',
      pending: '#org-group-pending-evidence-id',
      locator: '#org-evidence-locator',
      reload: '#org-group-reload',
      docPath: 'organizationGroups/moose-legion',
      targetId: 'moose-legion',
      editField: '#org-group-summary',
      prepare: async () => {
        await seedSyntheticGroups();
        await deleteDocument('organizationGroups/moose-legion');
      },
      restore: () => deleteDocument('organizationGroups/moose-legion'),
      edit: (page, step) => page.fill('#org-group-summary', `Overlay attempt ${step}.`),
      fillEvidence: (page) => fillGroupEvidenceSave(page, 'Ninth overlay draft.', 'Ninth overlay locator.'),
    },
    {
      name: 'Trustee settings initialization',
      url: '/admin/organization/settings/',
      form: '#organization-settings-form',
      save: '#org-settings-save',
      version: '#org-settings-version',
      pending: '#org-settings-pending-evidence-id',
      locator: '#org-settings-evidence-locator',
      reload: '#org-settings-reload',
      docPath: 'organizationSettings/lodge',
      targetId: 'lodge',
      editField: '#org-settings-review-by',
      prepare: async () => {
        await seedSyntheticGroups();
        await deleteDocument('organizationSettings/lodge');
      },
      restore: seedLodgeSettings,
      edit: (page, step) => page.fill('#org-settings-review-by', `2027-0${step}-15`),
      fillEvidence: (page) => fillSettingsEvidenceSave(page, 'Ninth Trustee locator.'),
    },
  ];

  for (const f of FORMS) {
    test(`${f.name}: background confirmation of create A keeps a refused ninth draft, marks it stale and blocks saves`, async ({ page }) => {
      await f.prepare();
      try {
        const state = page.locator(f.form);
        const status = page.locator('#organization-admin-status');
        await signInWithRole(page, `org-absent-${f.targetId}-${Date.now()}@example.com`, 'Absent Create', 'administrator');
        await page.goto(f.url);
        await expect(state).toBeVisible({ timeout: 15_000 });
        await expect(state).toHaveAttribute('data-org-save-state', 'idle', { timeout: 15_000 });
        await expect(page.locator(f.version)).toHaveValue('');
        expect(await getDocument(f.docPath)).toBeNull();
        const audits = await countAuditsForTarget(f.targetId);
        const evidence = await countEvidenceForTarget(f.targetId);

        // A creates revision 1, but its response and the reconciliation read are lost.
        await f.edit(page, 1);
        const committedValue = await page.locator(f.editField).inputValue();
        await armFault(page, 'targetWriteAfter');
        await armFault(page, 'targetRead');
        await page.locator(f.save).click();
        await expect(state).toHaveAttribute('data-org-save-state', 'outcome-unknown', { timeout: 20_000 });
        const first = String(await state.getAttribute('data-org-attempt'));
        expect((await getDocument(f.docPath))?.lastAuditId).toBe(first);

        for (let step = 2; step <= 8; step += 1) {
          await f.edit(page, step);
          await armFault(page, 'targetRead');
          await page.locator(f.save).click();
          await expect.poll(() => journalIds(page), { timeout: 20_000 }).toHaveLength(step);
          await settleArmedSave(page, f.form, 'targetRead');
        }

        // A ninth distinct attempt with pending evidence is refused at capacity.
        await f.fillEvidence(page);
        await armFault(page, 'targetRead');
        await page.locator(f.save).click();
        await expect(status).toContainText(/too many earlier attempts/i, { timeout: 20_000 });
        await expect(state).toHaveAttribute('data-org-save-state', 'outcome-unknown');
        const refused = String(await state.getAttribute('data-org-attempt'));
        const draftValue = await page.locator(f.editField).inputValue();
        const locator = await page.locator(f.locator).inputValue();
        const pendingId = await page.locator(f.pending).inputValue();
        expect(locator).not.toBe('');
        expect(pendingId).not.toBe('');

        // Reads recover; only background reconciliation runs (no Save, no Reload).
        await revalidateOrganizationAccess(page);
        await expect(state).toHaveAttribute('data-org-save-state', 'conflict', { timeout: 20_000 });
        await expect(status).toContainText(/previous save .* was confirmed/i);
        await expect(status).toContainText(/current edits were not saved and are kept/i);
        await expect(state).toHaveAttribute('aria-busy', 'false');
        await expect(page).toHaveURL(new RegExp(`${f.url.replace(/[?]/g, '\\?')}$`));
        await expect(page.locator(f.editField)).toHaveValue(draftValue);
        await expect(page.locator(f.locator)).toHaveValue(locator);
        await expect(page.locator(f.pending)).toHaveValue(pendingId);
        await expect(page.locator(f.version)).toHaveValue('');
        expect(await pendingWriteStorage(page)).toEqual([]);
        expect((await pendingEvidenceStorage(page)).length).toBeGreaterThan(0);
        const doc = await getDocument(f.docPath);
        expect(doc?.lastAuditId).toBe(first);
        expect(Number(doc?.version)).toBe(1);
        expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
        expect(await countEvidenceForTarget(f.targetId)).toBe(evidence);
        expect(await countAuditsForTarget(refused)).toBe(0);

        // Save stays blocked: no evidence or audit is written until an explicit reload.
        await page.locator(f.save).click();
        await expect(state).toHaveAttribute('data-org-save-state', 'conflict');
        expect(await countAuditsForTarget(f.targetId)).toBe(audits + 1);
        expect(await countEvidenceForTarget(f.targetId)).toBe(evidence);
        expect(await getDocument(`organizationEvidence/${pendingId}`)).toBeNull();
        expect(Number((await getDocument(f.docPath))?.version)).toBe(1);

        page.once('dialog', (dialog) => void dialog.accept());
        await page.locator(f.reload).click();
        await expect(page.locator(f.version)).toHaveValue('1', { timeout: 20_000 });
        await expect(page.locator(f.editField)).toHaveValue(committedValue);
      } finally {
        await f.restore();
      }
    });
  }
});
