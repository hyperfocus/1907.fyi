import { expect, test, type Browser, type Page, type Route } from '@playwright/test';
import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import { BROWSER_EMULATOR_PROJECT_ID, browserEmulatorFirebaseEnv } from '../../scripts/emulator-browser-env.mjs';

/**
 * Leadership directory with fictional emulator data: with the static roster retired there is nothing
 * to import, so an administrator creates entries, edits one, uploads and publishes a portrait, replaces a person and removes a photo; visitors
 * read the published directory signed out at phone and desktop widths. Emulator builds use the live
 * directory, so names come only from published records.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const STORAGE_ORIGIN = 'http://127.0.0.1:9199';
const BUCKET = browserEmulatorFirebaseEnv.PUBLIC_FIREBASE_STORAGE_BUCKET;
const GPS_MARKER = 'GPS-1907-TEST-MARKER';
const PAGE = '/learn/leadership-directory/';

let app: FirebaseApp;
let auth: Auth;

function documentsUrl(path: string): string {
  const [host, port] = FIRESTORE_HOST.split(':');
  return `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${path}`;
}

async function patchDocument(path: string, fields: Record<string, { booleanValue?: boolean; stringValue?: string }>) {
  const response = await fetch(documentsUrl(path), {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  if (!response.ok) throw new Error(`Failed to patch ${path}: ${response.status} ${await response.text()}`);
}

async function clearCollection(name: string) {
  const response = await fetch(`${documentsUrl(name)}?pageSize=100`, { headers: { Authorization: 'Bearer owner' } });
  if (!response.ok) return;
  const body = (await response.json()) as { documents?: { name: string }[] };
  for (const entry of body.documents ?? []) {
    const id = entry.name.split('/').pop()!;
    await fetch(documentsUrl(`${name}/${id}`), { method: 'DELETE', headers: { Authorization: 'Bearer owner' } });
  }
}

async function resetDirectory() {
  await clearCollection('organizationLeaders');
  await clearCollection('organizationPublicLeaders');
  await patchDocument('organizationSettings/control', { enabled: { booleanValue: true } });
}

async function signInWithRole(page: Page, email: string, displayName: string, role: string) {
  await page.goto('/account/');
  await page.waitForFunction(() => Boolean(window.__1907TestAuth));
  await page.waitForFunction(() => {
    const status = window.__1907AuthSession?.status;
    return status === 'ready' || status === 'error';
  });
  await page.evaluate(
    async ({ email: em, displayName: name }) => {
      await window.__1907TestAuth!.signInWithEmulatorGoogle(em, name);
    },
    { email, displayName },
  );
  await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();
  const credential = GoogleAuthProvider.credential(
    JSON.stringify({ sub: email.replace(/[^a-zA-Z0-9]/g, '_'), email, email_verified: true, name: displayName }),
  );
  const cred = await signInWithCredential(auth, credential);
  const response = await fetch(`${documentsUrl(`users/${cred.user.uid}`)}?updateMask.fieldPaths=role&updateMask.fieldPaths=updatedAt`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: { role: { stringValue: role }, updatedAt: { timestampValue: new Date().toISOString() } },
    }),
  });
  if (!response.ok) throw new Error(`Emulator role update failed (${response.status}): ${await response.text()}`);
  await page.evaluate(async () => {
    await window.__1907TestAuth?.refreshAuthProfile();
  });
  await page.waitForFunction((expected) => window.__1907AuthSession?.role === expected, role, { timeout: 15_000 });
}

async function openAdmin(page: Page) {
  await page.goto('/admin/leadership/');
  await expect(page.locator('[data-admin-leadership]')).toHaveAttribute('data-leadership-loaded', 'true', { timeout: 20_000 });
}

async function expectStatus(page: Page, text: string | RegExp) {
  await expect(page.locator('#leadership-admin-status')).toContainText(text, { timeout: 20_000 });
}

async function selectSeat(page: Page, slot: string) {
  await page.locator(`[data-leadership-seat="${slot}"]`).click();
  await expect(page.locator('#leadership-editor')).toHaveAttribute('data-leadership-editing', slot);
}

/** A real JPEG drawn by the browser, with an EXIF block carrying a GPS marker spliced in after SOI. */
async function photoWithExif(page: Page, width = 900, height = 1200): Promise<Buffer> {
  const bytes = await page.evaluate(
    async ({ w, h, marker }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      const gradient = ctx.createLinearGradient(0, 0, w, h);
      gradient.addColorStop(0, '#1d3557');
      gradient.addColorStop(1, '#e9c46a');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, w, h);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/jpeg', 0.9));
      const jpeg = new Uint8Array(await blob.arrayBuffer());
      const text = new TextEncoder().encode(marker);
      const tiff = [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
      const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff, ...text];
      const length = payload.length + 2;
      const app1 = [0xff, 0xe1, length >> 8, length & 0xff, ...payload];
      return [...jpeg.slice(0, 2), ...app1, ...jpeg.slice(2)];
    },
    { w: width, h: height, marker: GPS_MARKER },
  );
  return Buffer.from(bytes);
}

/** Creates an unpublished entry through the editor, as an administrator does for a new seat. */
async function createEntry(page: Page, slot: string, displayName: string, bio: Record<string, string> = {}) {
  await selectSeat(page, slot);
  await page.locator('#leadership-name').fill(displayName);
  for (const [field, value] of Object.entries(bio)) await page.locator(`#leadership-bio-${field}`).fill(value);
  await page.locator('#leadership-save').click();
  await expect(page.locator('[data-leadership-feedback="text"]')).toContainText('Entry created', { timeout: 20_000 });
  await expect(page.locator(`[data-leadership-seat="${slot}"]`)).toContainText('Not published');
}

async function choosePhoto(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  await page.locator('#leadership-photo-file').setInputFiles(file);
}

async function publicObject(path: string): Promise<Response> {
  return fetch(`${STORAGE_ORIGIN}/v0/b/${encodeURIComponent(BUCKET)}/o/${encodeURIComponent(path)}?alt=media`);
}

async function visitor(browser: Browser, width: number) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  await page.goto(PAGE);
  await expect(page.locator('[data-leadership-directory]')).toHaveAttribute('data-leadership-state', 'ready', { timeout: 20_000 });
  return { page, close: () => context.close() };
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function publicPortraitPath(slot: string): Promise<string | null> {
  const response = await fetch(documentsUrl(`organizationPublicLeaders/${slot}`), { headers: { Authorization: 'Bearer owner' } });
  if (!response.ok) return null;
  const body = (await response.json()) as { fields?: { portraitPath?: { stringValue?: string } } };
  return body.fields?.portraitPath?.stringValue ?? null;
}

async function publish(page: Page) {
  await page.locator('#leadership-publish').click();
  await expect(page.locator('#leadership-confirm')).toBeVisible();
  await page.locator('#leadership-confirm-yes').click();
  await expectStatus(page, 'Published');
}

test.describe('leadership directory', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error('Browser tests require Auth and Firestore emulator hosts.');
    }
    for (const existing of getApps()) void deleteApp(existing);
    app = initializeApp({ apiKey: 'demo-browser-test-api-key', projectId: PROJECT_ID, appId: '1:1234567890:web:browser-emulator' });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    await patchDocument('organizationSettings/control', { enabled: { booleanValue: true } });
    if (app) await deleteApp(app);
  });

  test.beforeEach(async () => {
    await resetDirectory();
  });

  test('signed-out visitors read role guidance with no names, vacancies or placeholders before anything is published', async ({ browser }) => {
    for (const width of [320, 1280]) {
      const { page, close } = await visitor(browser, width);
      await expect(page.locator('[data-leadership-role]')).toHaveCount(8);
      await expect(page.locator('[data-leader-card]')).toHaveCount(0);
      await expect(page.locator('[data-leader-people]').first()).toBeHidden();
      await expect(page.locator('[data-leadership-status]')).toBeHidden();
      const main = page.locator('main');
      await expect(main).toContainText('Board of Officers');
      await expect(main).toContainText('Lodge operations');
      await expect(main).toContainText('President — Moose University');
      await expect(main).toContainText('Social Quarters Manager');
      await expect(main).not.toContainText(/vacan(t|cy) seat|open position|candidate|nominat|Roster current as of/i);
      await expect(page.locator('main img')).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      const html = await (await page.request.get(PAGE)).text();
      for (const name of ['Warren Smith', 'Joe Pandorf', 'Louisa Rebecca Kasper', 'Nicole Nielsen']) expect(html).not.toContain(name);
      await close();
    }
  });

  test('administrators create, edit, add a photo and publish; visitors see it without location data', async ({ page, browser }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInWithRole(page, `leader-admin-${Date.now()}@example.com`, 'Leader Admin', 'administrator');
    await openAdmin(page);

    // The static roster is retired, so there is nothing to import.
    await expect(page.locator('#leadership-import')).toBeHidden();
    await expect(page.locator('[data-leadership-release]')).toHaveCount(0);
    await expect(page.locator('[data-leadership-seat]')).toHaveCount(10);
    await expect(page.locator('[data-leadership-seat="trustee-c"]')).toContainText('No entry');
    await createEntry(page, 'president', 'Pat Example', { service: 'Fictional lodge service for browser coverage.' });
    await expect(page.locator('[data-leadership-seat="trustee-c"]')).toContainText('No entry');

    await expect(page.locator('#leadership-name')).toHaveValue('Pat Example');
    await expect(page.locator('#leadership-bio-service')).toHaveValue('Fictional lodge service for browser coverage.');
    await page.locator('#leadership-bio-community').fill('Call 609-555-1212 for details');
    await page.locator('#leadership-save').click();
    await expect(page.locator('[data-field-error="community"]')).toContainText('contact details');
    await page.locator('#leadership-bio-community').fill('Fictional community note for browser coverage.');
    await page.locator('#leadership-save').click();
    await expectStatus(page, 'Changes saved');

    await expect(page.locator('#leadership-photo-file')).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
    await choosePhoto(page, { name: 'portrait.jpg', mimeType: 'image/jpeg', buffer: await photoWithExif(page) });
    await expect(page.locator('#leadership-photo-editor')).toBeVisible();
    await expect(page.locator('#leadership-photo-alt')).toHaveValue('Portrait of Pat Example, President');
    await page.locator('#leadership-photo-zoom').fill('150');
    await page.locator('#leadership-photo-confirm').click();
    await expect(page.locator('#leadership-photo-error')).toContainText('agreed to have the photo shown');
    await page.locator('#leadership-photo-permission').check();
    await page.locator('#leadership-photo-confirm').click();
    await expectStatus(page, 'Photo saved');
    await expect(page.locator('#leadership-preview [data-leader-portrait]')).toHaveAttribute('alt', 'Portrait of Pat Example, President');
    await expect(page.locator('#leadership-preview')).toContainText('Fictional community note');
    await expect(page.locator('[data-leadership-seat="president"]')).toContainText('Not published');

    await publish(page);
    await expect(page.locator('[data-leadership-seat="president"]')).toContainText('Published');
    await expect(page.locator('#leadership-publish')).toBeDisabled();

    const path = await publicPortraitPath('president');
    expect(path).toMatch(/^leadershipPortraits\/public\/president\/p_[A-Za-z0-9]+\/[a-z0-9]+\.(webp|jpg)$/);
    const object = await publicObject(path!);
    expect(object.status).toBe(200);
    const bytes = Buffer.from(await object.arrayBuffer());
    expect(bytes.includes(Buffer.from(GPS_MARKER))).toBe(false);
    expect(bytes.subarray(0, 4).toString('ascii') === 'RIFF' || bytes[0] === 0xff).toBe(true);
    expect(bytes.length).toBeLessThanOrEqual(1024 * 1024);
    expect((await publicObject(path!.replace('/public/', '/staging/'))).status).toBe(403);

    for (const width of [390, 1280]) {
      const { page: reader, close } = await visitor(browser, width);
      const card = reader.locator('[data-leader-card="president"]');
      await expect(card).toBeVisible();
      await expect(card.locator('[data-leader-name]')).toHaveText('Pat Example');
      await expect(card.locator('[data-leader-bio-field="service"]')).toContainText('Lodge service');
      const img = card.locator('[data-leader-portrait]');
      await expect(img).toHaveAttribute('alt', 'Portrait of Pat Example, President');
      await expect.poll(() => img.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth)).toBe(480);
      await expect(reader.locator('[data-leader-card="vice-president"]')).toHaveCount(0);
      await expect(reader.locator('[data-leadership-role="vice-president"] [data-leader-people]')).toBeHidden();
      await expectNoHorizontalOverflow(reader);
      await close();
    }

    // Removing the photo keeps the name; once published, the old photo is no longer served.
    await page.locator('#leadership-photo-remove').click();
    await expectStatus(page, 'Publish to remove it');
    await expect(page.locator('[data-leadership-seat="president"]')).toContainText('Changes not published');
    await publish(page);
    await expect.poll(async () => (await publicObject(path!)).status).not.toBe(200);
    const { page: after, close } = await visitor(browser, 320);
    const card = after.locator('[data-leader-card="president"]');
    await expect(card.locator('[data-leader-name]')).toHaveText('Pat Example');
    await expect(card.locator('img')).toHaveCount(0);
    await expectNoHorizontalOverflow(after);
    await close();

    await page.locator('#leadership-unpublish').click();
    await page.locator('#leadership-confirm-yes').click();
    await expectStatus(page, 'Unpublished');
    const { page: gone, close: closeGone } = await visitor(browser, 1280);
    await expect(gone.locator('[data-leader-card]')).toHaveCount(0);
    await closeGone();
  });

  test('replacing a person carries over neither the biography nor the photo', async ({ page, browser }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 900 });
    await signInWithRole(page, `leader-replace-${Date.now()}@example.com`, 'Leader Replace', 'administrator');
    await openAdmin(page);
    await createEntry(page, 'treasurer', 'Casey Example', { professional: 'Fictional professional note for the predecessor.' });
    await choosePhoto(page, { name: 'portrait.jpg', mimeType: 'image/jpeg', buffer: await photoWithExif(page, 800, 800) });
    await page.locator('#leadership-photo-permission').check();
    await page.locator('#leadership-photo-confirm').click();
    await expectStatus(page, 'Photo saved');
    await publish(page);
    const oldPath = (await publicPortraitPath('treasurer'))!;
    expect((await publicObject(oldPath)).status).toBe(200);

    await page.locator('#leadership-replace-open').click();
    await page.locator('#leadership-replace-name').fill('Morgan Example');
    await page.locator('#leadership-replace-confirm').click();
    await expectStatus(page, 'Person replaced');
    await expect(page.locator('#leadership-name')).toHaveValue('Morgan Example');
    for (const field of ['service', 'recognition', 'professional', 'community', 'civic']) {
      await expect(page.locator(`#leadership-bio-${field}`)).toHaveValue('');
    }
    await expect(page.locator('#leadership-photo-current')).toContainText('No photo');
    await expect(page.locator('#leadership-preview [data-leader-portrait]')).toHaveCount(0);
    await expect(page.locator('#leadership-preview')).not.toContainText('Fictional professional note');
    await expect(page.locator('[data-leadership-seat="treasurer"]')).toContainText('Not published');
    await expect.poll(async () => (await publicObject(oldPath)).status).not.toBe(200);

    const { page: between, close: closeBetween } = await visitor(browser, 390);
    await expect(between.locator('[data-leader-card="treasurer"]')).toHaveCount(0);
    await expect(between.locator('main')).not.toContainText('Casey Example');
    await closeBetween();

    await publish(page);
    const { page: reader, close } = await visitor(browser, 390);
    const card = reader.locator('[data-leader-card="treasurer"]');
    await expect(card.locator('[data-leader-name]')).toHaveText('Morgan Example');
    await expect(card.locator('img')).toHaveCount(0);
    await expect(card.locator('[data-leader-bio]')).toHaveCount(0);
    await expect(reader.locator('main')).not.toContainText('Fictional professional note');
    await expectNoHorizontalOverflow(reader);
    await close();
  });

  test('a blocked photo download shows the error beside the preview and Publish, publishes nothing, then succeeds', async ({ page, browser }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signInWithRole(page, `leader-blocked-${Date.now()}@example.com`, 'Leader Blocked', 'administrator');
    await openAdmin(page);
    await createEntry(page, 'administrator', 'Sam Example');

    // A bucket without a CORS policy answers authorized downloads without Access-Control-Allow-Origin;
    // the browser withholds the response and the SDK sees a network failure, as an aborted request gives.
    const blocked = (url: URL) => url.pathname.includes('leadershipPortraits%2Fstaging') && url.searchParams.get('alt') === 'media';
    const withoutCors = async (route: Route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await route.abort('failed');
    };
    await page.route(blocked, withoutCors);

    await choosePhoto(page, { name: 'portrait.jpg', mimeType: 'image/jpeg', buffer: await photoWithExif(page) });
    await page.locator('#leadership-photo-permission').check();
    await page.locator('#leadership-photo-confirm').click();
    const photoFeedback = page.locator('[data-leadership-feedback="photo"]');
    await expect(photoFeedback).toContainText('Photo saved', { timeout: 30_000 });
    await expect(photoFeedback).toHaveAttribute('data-tone', 'success');

    const previewFeedback = page.locator('[data-leadership-feedback="preview"]');
    await expect(previewFeedback).toContainText('Loading the saved photo');
    await expect(previewFeedback).toContainText('(storage/retry-limit-exceeded)', { timeout: 60_000 });
    await expect(previewFeedback).toHaveAttribute('data-tone', 'error');
    await expect(previewFeedback).toContainText('CORS');
    await expect(page.locator('#leadership-preview [data-leader-portrait]')).toHaveCount(0);
    await expect(page.locator('#leadership-preview-retry')).toBeVisible();

    const publishFeedback = page.locator('[data-leadership-feedback="publish"]');
    await page.locator('#leadership-publish').click();
    await page.locator('#leadership-confirm-yes').click();
    await expect(publishFeedback).toContainText('copying the photo to public storage');
    await expect(page.locator('#leadership-publish')).toBeDisabled();
    await expect(publishFeedback).toContainText('(storage/retry-limit-exceeded)', { timeout: 60_000 });
    await expect(publishFeedback).toContainText('Nothing was published');
    await expect(publishFeedback).toHaveAttribute('data-tone', 'error');
    await expect(publishFeedback).not.toContainText('Published with');
    await expect(page.locator('#leadership-publish')).toBeEnabled();
    expect(await publicPortraitPath('administrator')).toBeNull();
    await expect(page.locator('[data-leadership-seat="administrator"]')).toContainText('Not published');
    await expectNoHorizontalOverflow(page);

    // Once downloads work again, Try again reloads the preview without reloading the page.
    await page.unroute(blocked, withoutCors);
    await page.setViewportSize({ width: 1280, height: 900 });
    const navigations: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    });
    await page.locator('#leadership-preview-retry').click();
    await expect(page.locator('#leadership-preview [data-leader-portrait]')).toBeVisible({ timeout: 20_000 });
    await expect(previewFeedback).toBeHidden();
    await expect(page.locator('#leadership-preview-retry')).toBeHidden();
    expect(navigations).toEqual([]);
    await expect(page.locator('[data-leadership-release]')).toHaveCount(0);
    await page.locator('#leadership-publish').click();
    await page.locator('#leadership-confirm-yes').click();
    await expect(publishFeedback).toContainText('Published with the photo', { timeout: 30_000 });
    const path = await publicPortraitPath('administrator');
    expect(path).toMatch(/^leadershipPortraits\/public\/administrator\//);
    expect((await publicObject(path!)).status).toBe(200);

    const { page: reader, close } = await visitor(browser, 390);
    const img = reader.locator('[data-leader-card="administrator"] [data-leader-portrait]');
    await expect.poll(() => img.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth)).toBe(480);
    await expectNoHorizontalOverflow(reader);
    await close();
  });

  test('choosing, replacing and saving a photo on a phone keeps the photo section in view', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 700 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signInWithRole(page, `leader-scroll-${Date.now()}@example.com`, 'Leader Scroll', 'administrator');
    await openAdmin(page);
    await createEntry(page, 'vice-president', 'Riley Example');

    const input = page.locator('#leadership-photo-file');
    const chooser = page.locator('label:has(#leadership-photo-file)');
    const inView = (selector: string) =>
      page.evaluate((target) => {
        const rect = document.querySelector(target)!.getBoundingClientRect();
        return rect.height > 0 && rect.top < window.innerHeight && rect.bottom > 0;
      }, selector);
    const scrollY = () => page.evaluate(() => window.scrollY);
    const footerInView = () => inView('body > footer, footer');

    // The hidden input sits inside its button, so restoring focus to it scrolls nowhere else.
    const [inputBox, chooserBox] = [await input.boundingBox(), await chooser.boundingBox()];
    expect(inputBox && chooserBox).toBeTruthy();
    expect(inputBox!.y).toBeGreaterThanOrEqual(chooserBox!.y - 1);
    expect(inputBox!.y).toBeLessThanOrEqual(chooserBox!.y + chooserBox!.height);

    // As after returning from the Android picker: the browser restores focus to the input, then fires change.
    const choose = async (buffer: Buffer) => {
      await chooser.scrollIntoViewIfNeeded();
      await input.focus();
      await input.setInputFiles({ name: 'portrait.jpg', mimeType: 'image/jpeg', buffer });
      await input.focus();
      await expect(page.locator('#leadership-photo-editor')).toBeVisible();
      await expect.poll(() => inView('#leadership-photo-canvas')).toBe(true);
      await expect.poll(() => inView('#leadership-photo-title')).toBe(true);
      expect(await footerInView()).toBe(false);
    };

    await choose(await photoWithExif(page));

    // Returning from the picker makes the tab visible, which rechecks access. The workspace is hidden
    // while the check is pending but keeps its layout, so the page does not drop to the footer.
    const alt = page.locator('#leadership-photo-alt');
    await alt.focus();
    await page.waitForTimeout(100);
    const beforeResume = await scrollY();
    await page.waitForFunction(() => Boolean(window.__1907OrganizationAccessDelay));
    await page.evaluate(() => {
      window.__1907OrganizationAccessDelay!.holdChecks = true;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => Boolean(window.__1907OrganizationAccessDelay?.checkWaiting));
    const workspace = page.locator('[data-leadership-workspace]');
    await expect(workspace).toBeHidden();
    expect(await page.evaluate(() => document.querySelector<HTMLElement>('[data-leadership-workspace]')!.offsetHeight)).toBeGreaterThan(500);
    expect(Math.abs((await scrollY()) - beforeResume)).toBeLessThanOrEqual(1);
    expect(await footerInView()).toBe(false);
    await expect(workspace).toHaveAttribute('aria-busy', 'true');
    await page.evaluate(() => window.__1907OrganizationAccessDelay!.releaseChecks());
    await expect(workspace).toBeVisible();
    await expect(alt).toBeFocused();
    expect(Math.abs((await scrollY()) - beforeResume)).toBeLessThanOrEqual(1);
    await expect.poll(() => inView('#leadership-photo-canvas')).toBe(true);

    await page.locator('#leadership-photo-permission').check();
    await page.locator('#leadership-photo-confirm').click();
    await expect(page.locator('[data-leadership-feedback="photo"]')).toContainText('Photo saved', { timeout: 30_000 });
    await expect.poll(() => inView('[data-leadership-feedback="photo"]')).toBe(true);
    await expect.poll(() => inView('#leadership-photo-title')).toBe(true);
    expect(await footerInView()).toBe(false);
    const afterSave = await scrollY();

    // Replacing the photo behaves the same way.
    await expect(page.locator('#leadership-photo-choose-label')).toHaveText('Replace photo');
    await choose(await photoWithExif(page, 800, 1000));
    await page.locator('#leadership-photo-permission').check();
    await page.locator('#leadership-photo-confirm').click();
    await expect(page.locator('[data-leadership-feedback="photo"]')).toContainText('Photo saved', { timeout: 30_000 });
    await expect.poll(() => inView('[data-leadership-feedback="photo"]')).toBe(true);
    expect(Math.abs((await scrollY()) - afterSave)).toBeLessThan(700);
    expect(await footerInView()).toBe(false);
    await expectNoHorizontalOverflow(page);
  });

  test('saving reports progress and problems beside the form', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signInWithRole(page, `leader-feedback-${Date.now()}@example.com`, 'Leader Feedback', 'administrator');
    await openAdmin(page);
    await createEntry(page, 'chaplain', 'Jordan Example');
    const textFeedback = page.locator('[data-leadership-feedback="text"]');
    await page.locator('#leadership-name').fill('');
    await page.locator('#leadership-save').click();
    await expect(textFeedback).toContainText('Nothing was saved');
    await expect(textFeedback).toHaveAttribute('data-tone', 'error');
    await page.locator('#leadership-name').fill('Robin Example');
    await page.locator('#leadership-save').click();
    await expect(textFeedback).toContainText('Changes saved');
    await expect(textFeedback).toHaveAttribute('data-tone', 'success');
    await selectSeat(page, 'treasurer');
    await expect(textFeedback).toBeHidden();
    await expectNoHorizontalOverflow(page);
  });

  test('photo uploads reject SVG, non-images, oversized files and tiny photos on a phone', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signInWithRole(page, `leader-reject-${Date.now()}@example.com`, 'Leader Reject', 'administrator');
    await openAdmin(page);
    await createEntry(page, 'chaplain', 'Jordan Example');

    const error = page.locator('#leadership-photo-error');
    await choosePhoto(page, {
      name: 'logo.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500"><rect width="400" height="500"/></svg>'),
    });
    await expect(error).toContainText('JPEG, PNG or WebP');
    await choosePhoto(page, { name: 'notes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('this is not an image') });
    await expect(error).toContainText('JPEG, PNG or WebP');
    const huge = Buffer.alloc(15 * 1024 * 1024 + 1);
    huge.set([0xff, 0xd8, 0xff, 0xe0]);
    await choosePhoto(page, { name: 'huge.jpg', mimeType: 'image/jpeg', buffer: huge });
    await expect(error).toContainText('smaller than 15 MB');
    await choosePhoto(page, { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]) });
    await expect(error).toContainText('could not be read');
    await choosePhoto(page, { name: 'tiny.jpg', mimeType: 'image/jpeg', buffer: await photoWithExif(page, 120, 150) });
    await expect(error).toContainText('at least 240 pixels');
    await expect(page.locator('#leadership-photo-editor')).toBeHidden();

    // Cancelling a valid photo uploads nothing.
    await choosePhoto(page, { name: 'portrait.jpg', mimeType: 'image/jpeg', buffer: await photoWithExif(page) });
    await expect(page.locator('#leadership-photo-editor')).toBeVisible();
    await page.locator('#leadership-photo-cancel').click();
    await expect(page.locator('#leadership-photo-editor')).toBeHidden();
    await expect(page.locator('#leadership-photo-current')).toContainText('No photo');
    await expectNoHorizontalOverflow(page);
  });

  test('only administrators can open the directory editor or change entries', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/admin/leadership/');
    await expect(page.locator('[data-admin-leadership]')).not.toHaveAttribute('data-leadership-loaded', 'true');
    for (const role of ['member', 'event-publisher', 'volunteer-organizer']) {
      await signInWithRole(page, `leader-${role}-${Date.now()}@example.com`, `Leader ${role}`, role);
      await page.goto('/admin/leadership/');
      await expect(page.locator('[data-admin-denied]')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-leadership-workspace]')).toBeHidden();
      await expect(page.locator('#leadership-seat-list li')).toHaveCount(0);
    }

    await signInWithRole(page, `leader-admin-off-${Date.now()}@example.com`, 'Leader Admin Off', 'administrator');
    await patchDocument('organizationSettings/control', { enabled: { booleanValue: false } });
    await openAdmin(page);
    await expect(page.locator('#leadership-control-banner')).toBeVisible();
    await expect(page.locator('#leadership-import')).toBeHidden();
    await expect(page.locator('#leadership-save')).toBeDisabled();
    await expect(page.locator('#leadership-photo-file')).toBeDisabled();
  });
});
