import { expect, test, type Browser, type Page } from '@playwright/test';
import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

/**
 * Milestone 2B acceptance, with fictional emulator data only: an organizer creates Friday kitchen
 * help once for eight Fridays, skips one, and publishes seven separate shifts. Members sign up for
 * one date and one role at a time, cancel one date without touching the others, and the organizer
 * cancels one Friday. Interrupted, repeated and concurrent saves never duplicate or half-publish a
 * schedule.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const SPONSOR = 'activities';
const FRIDAYS = ['2027-10-01', '2027-10-08', '2027-10-15', '2027-10-22', '2027-11-05', '2027-11-12', '2027-11-19'];
const SKIPPED = '2027-10-29';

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
  if ('arrayValue' in record) return ((record.arrayValue as { values?: unknown[] }).values ?? []).map(decode);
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

async function refreshRole(page: Page, role: string) {
  await page.evaluate(async () => {
    await window.__1907TestAuth?.refreshAuthProfile();
  });
  await page.waitForFunction((expected) => window.__1907AuthSession?.role === expected, role, { timeout: 15_000 });
}

async function signInWithRole(page: Page, email: string, displayName: string, role: string) {
  await signInAs(page, email, displayName);
  const uid = await uidFor(email, displayName);
  await setRole(uid, role);
  await refreshRole(page, role);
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

async function signUp(page: Page, id: string, roleId: string, roleName: string) {
  await page.goto(`/volunteer/opportunity/?id=${encodeURIComponent(id)}`);
  await page.locator(`[data-opp-role-option="${roleId}"]`).check({ timeout: 15_000 });
  await page.locator('[data-opp-volunteer]').click();
  await expect(page.locator('[data-opp-reg-message]')).toContainText(`You're signed up as ${roleName}`, { timeout: 15_000 });
}

function kitchenTemplate(title: string) {
  return {
    title,
    description: 'Fictional example: Friday kitchen help.',
    kind: 'preparation',
    origin: 'independent',
    startDate: '2028-03-03',
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '20:00',
    location: 'Lodge kitchen',
    timezone: 'America/New_York',
    skills: null,
    volunteersRequested: 5,
    status: 'draft',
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
      { name: 'Cook', capacity: 2 },
      { name: 'Prep helper', capacity: 2 },
      { name: 'Cleanup', capacity: 1 },
    ],
  };
}

type Failure = { ok: false; name: string; message: string };
type PublishOutcome = { ok: true; published: number; alreadyPublished: number; leftAsIs: Array<{ date: string; status: string }> } | Failure;
type SeriesOutcome = { ok: true; created: number; published: number; alreadyPublished: number; resumed: boolean } | Failure;

/**
 * Runs the organizer's series save inside the page, as the editor does: with `raw`, the form is
 * approved for `dates` first; without it, the stored schedule is finished.
 */
function runSave(page: Page, request: { seriesId: string; raw?: unknown; dates?: string[]; publish: boolean }) {
  return page.evaluate(async ({ seriesId, raw, dates, publish }): Promise<SeriesOutcome> => {
    const api = window.__1907TestAuth!;
    try {
      const approval = raw ? api.prepareVolunteerSeriesApproval!(raw, dates!) : undefined;
      const result = await api.saveVolunteerSeries!({ seriesId, approval, publish }, api.getAuthSession().user!.uid);
      return {
        ok: true,
        created: result.created,
        resumed: result.resumed,
        published: result.publication?.published ?? 0,
        alreadyPublished: result.publication?.alreadyPublished ?? 0,
      };
    } catch (error) {
      return { ok: false, name: (error as Error).name, message: (error as Error).message };
    }
  }, request);
}

type RunWindow = Window & { __seriesRun?: Promise<PublishOutcome> };

/** Starts publishing a schedule inside the page without waiting, so a test can act while it runs. */
function startPublish(page: Page, seriesId: string) {
  return page.evaluate((id) => {
    const api = window.__1907TestAuth!;
    (window as RunWindow).__seriesRun = api.publishVolunteerSeries!(id, api.getAuthSession().user!.uid).then(
      (result): PublishOutcome => ({ ok: true, published: result.published, alreadyPublished: result.alreadyPublished, leftAsIs: result.leftAsIs }),
      (error: Error): PublishOutcome => ({ ok: false, name: error.name, message: error.message }),
    );
  }, seriesId);
}

function finishPublish(page: Page): Promise<PublishOutcome> {
  return page.evaluate(() => (window as RunWindow).__seriesRun!);
}

async function runPublish(page: Page, seriesId: string) {
  await startPublish(page, seriesId);
  return finishPublish(page);
}

async function waitForPausedWrite(page: Page) {
  await page.waitForFunction(() => window.__1907TestAuth!.volunteerSeriesPausedForTests!(), undefined, { timeout: 30_000 });
}

async function releasePausedWrite(page: Page) {
  await page.evaluate(() => window.__1907TestAuth!.releaseVolunteerSeriesPauseForTests!());
}

function armFault(page: Page, fault: Parameters<NonNullable<NonNullable<Window['__1907TestAuth']>['armVolunteerSeriesFaultForTests']>>[0]) {
  return page.evaluate((value) => window.__1907TestAuth!.armVolunteerSeriesFaultForTests!(value), fault);
}

/** Another organizer, or a lodge administrator in the console, changing one date's status directly. */
async function setStatusDirectly(id: string, status: string) {
  const response = await fetch(`${documentUrl(`volunteerOpportunities/${id}`)}?updateMask.fieldPaths=status`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { status: { stringValue: status } } }),
  });
  if (!response.ok) throw new Error(`Failed to set status: ${response.status}`);
}

/** Every audit entry for one date, as `action:afterStatus`, sorted. */
async function auditTrail(opportunityId: string): Promise<string[]> {
  const [host, port] = FIRESTORE_HOST.split(':');
  const response = await fetch(`http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents:runQuery`, {
    method: 'POST',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'volunteerAudits' }],
        where: { fieldFilter: { field: { fieldPath: 'opportunityId' }, op: 'EQUAL', value: { stringValue: opportunityId } } },
      },
    }),
  });
  if (!response.ok) throw new Error(`Failed to query audits: ${response.status}`);
  const rows = (await response.json()) as Array<{ document?: { fields?: Record<string, unknown> } }>;
  return rows
    .filter((row) => row.document)
    .map((row) => `${decode(row.document!.fields!.action)}:${decode(row.document!.fields!.afterStatus)}`)
    .sort();
}

/** Four Friday drafts of one schedule, saved through the production handler. */
async function savedDrafts(page: Page, title: string, dates: string[]) {
  const seriesId = await newSeriesIdIn(page);
  expect(await runSave(page, { seriesId, raw: kitchenTemplate(title), dates, publish: false })).toMatchObject({ ok: true, created: 4 });
  return { seriesId, ids: dates.map((date) => `${seriesId}-${date}`) };
}

async function statuses(ids: string[]) {
  return Promise.all(ids.map(async (id) => (await getDocument(`volunteerOpportunities/${id}`))?.status ?? null));
}

const JANUARY = ['2028-01-07', '2028-01-14', '2028-01-21', '2028-01-28'];

/** Fills the editor with a new weekly schedule of the four January Fridays. */
async function fillSchedule(page: Page, title: string) {
  await page.locator('#vo-new').click();
  await expect(page.locator('#vo-id')).toHaveValue('');
  await page.locator('#vo-title').fill(title);
  await page.locator('#vo-description').fill('Fictional example: schedule recovery.');
  await page.locator('#vo-origin').selectOption('independent');
  await page.locator('#vo-startDate').fill(JANUARY[0]!);
  await page.locator('#vo-timeKnown').check();
  await page.locator('#vo-startTime').fill('16:00');
  await page.locator('#vo-endTime').fill('20:00');
  await page.locator('#vo-location').fill('Lodge kitchen');
  const row = page.locator('[data-role-row]').first();
  await row.locator('[data-role-name]').fill('Cook');
  await row.locator('[data-role-capacity]').fill('2');
  await page.locator('#vo-repeats').selectOption('weekly');
  await page.locator('#vo-lastDate').fill(JANUARY[3]!);
  await expect(page.locator('#vo-save')).toHaveText('Save 4 draft dates');
}

/** Saves the form's schedule with the third date's write interrupted; two of four dates are saved. */
async function interruptedSave(page: Page) {
  await armFault(page, { phase: 'save', at: 3, mode: 'before-write' });
  await page.locator('#vo-save').click();
  await expect(page.locator('#volunteer-admin-status')).toContainText('2 of 4 dates are saved. Nothing has been published.', {
    timeout: 30_000,
  });
  const pending = await page.evaluate(() => sessionStorage.getItem('1907:volunteer-series-pending'));
  const seriesId = (JSON.parse(pending!) as { seriesId: string }).seriesId;
  const panel = page.locator('#vo-series-section');
  await expect(panel).toHaveAttribute('data-series-id', seriesId);
  await expect(panel).toHaveAttribute('data-series-missing', '2');
  expect(await statuses(JANUARY.map((date) => `${seriesId}-${date}`))).toEqual(['draft', 'draft', null, null]);
  return seriesId;
}

function seriesState(page: Page, seriesId: string) {
  return page.evaluate(async (id) => {
    const state = await window.__1907TestAuth!.getVolunteerSeriesState!(id);
    return {
      planned: state.planned,
      missing: state.missing,
      statuses: state.occurrences.map((item) => [item.startDate, item.status] as const),
      ids: state.occurrences.map((item) => item.id),
    };
  }, seriesId);
}

function newSeriesIdIn(page: Page): Promise<string> {
  return page.evaluate(() => `s${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-6)}`.padEnd(13, 'x').slice(0, 13));
}

test.describe('recurring volunteer shifts (2B)', () => {
  test.beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error('Browser tests require Auth and Firestore emulator hosts.');
    }
    expect(process.env.PUBLIC_FIREBASE_PROJECT_ID).toBe(BROWSER_EMULATOR_PROJECT_ID);
    for (const existing of getApps()) void deleteApp(existing);
    app = initializeApp({ apiKey: 'demo-browser-test-api-key', projectId: PROJECT_ID, appId: '1:1234567890:web:series' });
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  });

  test.afterAll(async () => {
    await deleteApp(app);
  });

  test('eight Fridays minus one become seven shifts that members sign up for and cancel one date at a time', async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);
    const stamp = Date.now();
    const title = `Friday kitchen help ${stamp}`;
    page.on('dialog', (dialog) => void dialog.accept());
    await signInWithRole(page, `organizer-series-${stamp}@example.com`, 'Organizer Series', 'volunteer-organizer');
    await openAdmin(page);

    await page.locator('#vo-title').fill(title);
    await page.locator('#vo-description').fill('Fictional example: cook, prep and clean up for Friday dinners.');
    await page.locator('#vo-origin').selectOption('independent');
    await page.locator('#vo-startDate').fill(FRIDAYS[0]!);
    await page.locator('#vo-timeKnown').check();
    await page.locator('#vo-startTime').fill('16:00');
    await page.locator('#vo-endTime').fill('20:00');
    await page.locator('#vo-location').fill('Lodge kitchen');
    await page.locator('#vo-groupId').selectOption(SPONSOR);
    await page.locator('#vo-serviceScope').selectOption('lodge');
    await page.locator('#vo-instructions').fill('Use the side door.');
    const rows = page.locator('[data-role-row]');
    const roles: Array<[string, string]> = [
      ['Cook', '2'],
      ['Prep helper', '2'],
      ['Cleanup', '1'],
    ];
    for (const [index, [name, capacity]] of roles.entries()) {
      if (index > 0) await page.locator('#vo-add-role').click();
      await rows.nth(index).locator('[data-role-name]').fill(name);
      await rows.nth(index).locator('[data-role-capacity]').fill(capacity);
    }

    // Weekly through November 19: eight Fridays, previewed before anything is saved.
    await page.locator('#vo-repeats').selectOption('weekly');
    await expect(page.locator('#vo-lastDate-field')).toBeVisible();
    await expect(page.locator('#vo-endDate')).toBeDisabled();
    await page.locator('#vo-lastDate').fill('2027-11-19');
    const preview = page.locator('#vo-schedule');
    await expect(preview.locator('[data-schedule-date]')).toHaveCount(8);
    await expect(preview.locator('[data-schedule-summary]')).toContainText('Fridays, October 1, 2027 to November 19, 2027 · 8 dates');
    await page.getByLabel('Friday, October 29, 2027').uncheck();
    await expect(preview.locator('[data-schedule-summary]')).toContainText('7 dates');
    await expect(preview.locator('[data-schedule-summary]')).toContainText('Skipping October 29, 2027');
    await expect(preview.locator('[data-schedule-summary]')).toContainText('Cook 2, Prep helper 2, Cleanup 1');
    await expect(page.locator('#vo-publish')).toHaveText('Publish 7 dates');

    // A last date that would make too many shifts is refused with the limit explained.
    await page.locator('#vo-lastDate').fill('2028-06-30');
    await expect(preview.locator('[data-schedule-error]')).toContainText('the limit is 24');
    await page.locator('#vo-lastDate').fill('2027-11-19');
    await expect(page.getByLabel('Friday, October 29, 2027')).not.toBeChecked();
    await expect(page.locator('#vo-publish')).toHaveText('Publish 7 dates');

    await page.locator('#vo-publish').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText(`Saved 7 dates of “${title}”. Published 7 dates.`, {
      timeout: 60_000,
    });
    const firstId = await page.locator('#vo-id').inputValue();
    const seriesId = firstId.slice(0, 13);
    expect(firstId).toBe(`${seriesId}-${FRIDAYS[0]}`);
    const ids = FRIDAYS.map((date) => `${seriesId}-${date}`);
    const panel = page.locator('#vo-series-section');
    await expect(panel.locator('[data-series-occurrence]')).toHaveCount(7);
    await expect(panel.locator('[data-series-missing-date]')).toHaveCount(0);
    await expect(page.locator('#vo-series-finish')).toBeHidden();
    await expect(page.locator('#vo-series-publish')).toBeHidden();

    for (const [index, id] of ids.entries()) {
      const stored = await getDocument(`volunteerOpportunities/${id}`);
      expect(stored).toMatchObject({ seriesId, startDate: FRIDAYS[index], status: 'open', startTime: '16:00', endTime: '20:00' });
      expect(Object.keys(stored?.roles as object)).toHaveLength(3);
    }
    expect(await getDocument(`volunteerOpportunities/${seriesId}-${SKIPPED}`)).toBeNull();
    const plan = await getDocument(`volunteerAudits/${ids[0]}`);
    expect(plan?.seriesDates).toEqual(FRIDAYS);
    // Same wall-clock end time on both sides of the November 7 clock change.
    const nov5 = Date.parse(String((await getDocument(`volunteerOpportunities/${ids[4]}`))?.registrationClosesAt));
    const nov12 = Date.parse(String((await getDocument(`volunteerOpportunities/${ids[5]}`))?.registrationClosesAt));
    expect(nov12 - nov5).toBe(7 * 86_400_000 + 3_600_000);

    // Anyone can browse the schedule without signing in.
    const visitor = await browser.newPage();
    await visitor.goto('/volunteer/');
    const card = visitor.locator(`[data-volunteer-series="${seriesId}"]`);
    await expect(card.locator('[data-series-date]')).toHaveCount(7, { timeout: 15_000 });
    await expect(card.locator('[data-series-summary]')).toContainText('Fridays, October 1, 2027 to November 19, 2027 · 7 dates');
    await expect(card).toContainText('4:00 PM–8:00 PM');
    await expect(card.locator(`[data-series-date="${ids[0]}"] [data-role="cook"]`)).toContainText('2 of 2 places left');
    await visitor.goto(`/volunteer/opportunity/?id=${encodeURIComponent(ids[0]!)}`);
    await expect(visitor.locator('[data-opp-when]')).toContainText('Friday, October 1, 2027', { timeout: 15_000 });
    await expect(visitor.locator('[data-opp-series] [data-opp-series-date]')).toHaveCount(6, { timeout: 15_000 });
    await expect(visitor.locator('[data-opp-sign-in]')).toBeVisible();
    await visitor.close();

    // Member A cooks on two Fridays; each is a separate sign-up.
    const memberA = await memberPage(browser, `member-a-series-${stamp}@example.com`, 'Member A');
    await signUp(memberA, ids[0]!, 'cook', 'Cook');
    await memberA.locator(`[data-opp-series-date="${ids[1]}"] a`).click();
    await expect(memberA.locator('[data-opp-when]')).toContainText('Friday, October 8, 2027', { timeout: 15_000 });
    await signUp(memberA, ids[1]!, 'cook', 'Cook');

    // Member B helps with prep on a phone; Member C fills the last cook place on October 1.
    const memberB = await memberPage(browser, `member-b-series-${stamp}@example.com`, 'Member B', { width: 390, height: 844 });
    await signUp(memberB, ids[0]!, 'prep-helper', 'Prep helper');
    await expectNoHorizontalOverflow(memberB);
    const memberC = await memberPage(browser, `member-c-series-${stamp}@example.com`, 'Member C');
    await signUp(memberC, ids[0]!, 'cook', 'Cook');
    await memberB.reload();
    await expect(memberB.locator('[data-opp-reg-message]')).toContainText("You're signed up as Prep helper", { timeout: 15_000 });
    await expect(memberB.locator('[data-opp-roles] [data-role="cook"]')).toContainText('Full');
    expect((await getDocument(`volunteerOpportunities/${ids[0]}`))?.roleConfirmed).toEqual({ cook: 2, 'prep-helper': 1 });
    expect((await getDocument(`volunteerOpportunities/${ids[1]}`))?.roleConfirmed).toEqual({ cook: 1 });

    // My commitments lists each date separately, soonest first; cancelling one leaves the other.
    await memberA.goto('/volunteer/mine/');
    const upcoming = memberA.locator('[data-mine-list="upcoming"] [data-mine-item]');
    await expect(upcoming).toHaveCount(2, { timeout: 15_000 });
    await expect(upcoming.nth(0)).toContainText('Friday, October 1, 2027');
    await expect(upcoming.nth(1)).toContainText('Friday, October 8, 2027');
    await expect(upcoming.nth(0).locator('[data-mine-role]')).toHaveText('Role: Cook');
    const confirms: string[] = [];
    memberA.on('dialog', (dialog) => confirms.push(dialog.message()));
    await memberA.locator(`[data-mine-cancel="${ids[1]}"]`).click();
    await expect(memberA.locator('[data-mine-list="cancelled"]')).toContainText('Friday, October 8, 2027', { timeout: 15_000 });
    expect(confirms.at(-1)).toContain('as Cook');
    expect(confirms.at(-1)).toContain('Friday, October 8, 2027');
    expect(confirms.at(-1)).toContain('Only this date is cancelled');
    await expect(upcoming).toHaveCount(1);
    expect((await getDocument(`volunteerOpportunities/${ids[1]}`))?.confirmedCount).toBe(0);
    expect((await getDocument(`volunteerOpportunities/${ids[0]}`))?.roleConfirmed).toEqual({ cook: 2, 'prep-helper': 1 });

    // My 1907 shows the remaining commitment with its weekday.
    await memberA.goto('/account/');
    await expect(memberA.locator('[data-my1907-commitments-list]')).toContainText('Friday, October 1, 2027', { timeout: 15_000 });
    await expect(memberA.locator('[data-my1907-commitments-list]')).not.toContainText('October 8, 2027');

    // The organizer cancels October 15 only, and October 1's times are locked now that people signed up.
    await openAdmin(page);
    await selectInAdmin(page, ids[2]!);
    await expect(page.locator('#vo-startDate')).toBeDisabled();
    await expect(page.locator('#vo-startTime')).toBeEnabled();
    await expect(page.locator('#vo-repeat')).toBeHidden();
    await page.locator('#vo-cancelNotice').fill('The kitchen is closed for repairs this Friday.');
    await page.locator('#vo-cancel').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText('Cancelled', { timeout: 15_000 });
    await expect(panel.locator(`[data-series-occurrence="${ids[2]}"]`)).toContainText('Cancelled');
    await selectInAdmin(page, ids[0]!);
    await expect(page.locator('#vo-startTime')).toBeDisabled();
    await expect(page.locator('#vo-schedule-lock')).toContainText('cannot change');
    await expect(panel.locator(`[data-series-occurrence="${ids[0]}"]`)).toContainText('Cook 2 / 2');

    // Board: the cancelled Friday says so, and every other Friday stays open.
    await memberB.goto('/volunteer/');
    const boardCard = memberB.locator(`[data-volunteer-series="${seriesId}"]`);
    await expect(boardCard.locator(`[data-series-date="${ids[2]}"]`)).toHaveAttribute('data-status', 'cancelled', { timeout: 15_000 });
    await expect(boardCard.locator('[data-series-date][data-status="open"]')).toHaveCount(6);
    await expect(boardCard.locator(`[data-series-date="${ids[0]}"] [data-role="cook"]`)).toContainText('Full');
    await expectNoHorizontalOverflow(memberB);
    await memberB.goto(`/volunteer/opportunity/?id=${encodeURIComponent(ids[2]!)}`);
    await expect(memberB.locator('[data-opp-reg-message]')).toContainText('Sign-up is closed', { timeout: 15_000 });
    await expect(memberB.locator('[data-opp-volunteer]')).toBeHidden();

    // Calendar: each published Friday once, on its own date and link.
    await memberB.goto('/calendar/?view=agenda&show=volunteer');
    const agenda = memberB.locator(`[data-view-panel="agenda"] li[data-calendar-item]:has(a[href*="${seriesId}"])`);
    await expect(agenda).toHaveCount(7, { timeout: 15_000 });
    expect(await agenda.evaluateAll((items) => items.map((item) => item.getAttribute('data-date')))).toEqual(FRIDAYS);

    // Committee page: the sponsor shows its upcoming open dates, not the cancelled one.
    await memberB.goto(`/get-involved/committees/${SPONSOR}/`);
    const committee = memberB.locator(`[data-group-volunteer-series="${seriesId}"]`);
    await expect(committee.locator('[data-group-volunteer]')).toHaveCount(6, { timeout: 15_000 });
    await expect(committee.locator(`[data-group-volunteer="${ids[2]}"]`)).toHaveCount(0);

    // Dashboard: staffing per Friday by role, and the private roster for organizers only.
    await page.goto('/volunteer/dashboard/');
    await expect(page.locator(`[data-dash-series="${seriesId}"]`)).toContainText('1 cancelled', { timeout: 15_000 });
    await expect(page.locator(`[data-dash-row="${ids[0]}"] [data-role="cook"]`)).toContainText('Cook 2 / 2');
    await expect(page.locator(`[data-dash-row="${ids[0]}"] [data-role="cleanup"]`)).toContainText('Cleanup 0 / 1');
    await expect(page.locator(`[data-dash-row="${ids[0]}"] [data-staffing-state]`)).toHaveAttribute('data-staffing-state', 'partial');
    await expect(page.locator(`[data-dash-row="${ids[1]}"] [data-staffing-state]`)).toHaveAttribute('data-staffing-state', 'empty');
    await expect(page.locator(`[data-dash-row="${ids[2]}"] [data-staffing-state]`)).toHaveAttribute('data-staffing-state', 'cancelled');
    await page.locator(`[data-dash-roster-toggle="${ids[0]}"]`).click();
    await expect(page.locator(`[data-dash-roster="${ids[0]}"]`)).toContainText('Member A — Cook', { timeout: 15_000 });
    await expect(page.locator(`[data-dash-roster="${ids[0]}"]`)).toContainText('Member B — Prep helper');
    await memberB.goto('/volunteer/');
    await expect(memberB.locator(`[data-volunteer-series="${seriesId}"]`)).toBeVisible({ timeout: 15_000 });
    await expect(memberB.locator('body')).not.toContainText('Member A');

    await memberA.context().close();
    await memberB.context().close();
    await memberC.context().close();
  });

  test('an interrupted save is never published, and Finish saving and Publish draft dates complete it', async ({ page }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const title = `Interrupted kitchen ${stamp}`;
    page.on('dialog', (dialog) => void dialog.accept());
    await page.setViewportSize({ width: 390, height: 844 });
    await signInWithRole(page, `organizer-interrupt-${stamp}@example.com`, 'Organizer Interrupt', 'volunteer-organizer');
    await openAdmin(page);
    await page.locator('#vo-title').fill(title);
    await page.locator('#vo-description').fill('Fictional example: interrupted save.');
    await page.locator('#vo-origin').selectOption('independent');
    await page.locator('#vo-startDate').fill('2028-01-07');
    await page.locator('#vo-repeats').selectOption('weekly');
    await page.locator('#vo-lastDate').fill('2028-01-28');
    await expect(page.locator('#vo-save')).toHaveText('Save 4 draft dates');
    await expectNoHorizontalOverflow(page);

    await page.evaluate(() => window.__1907TestAuth!.armVolunteerSeriesFaultForTests!({ phase: 'save', at: 3, mode: 'before-write' }));
    await page.locator('#vo-publish').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText('2 of 4 dates are saved. Nothing has been published.', {
      timeout: 30_000,
    });
    const panel = page.locator('#vo-series-section');
    await expect(panel).toBeVisible();
    await expect(panel.locator('[data-series-missing-date]')).toHaveCount(2);
    await expect(page.locator('#vo-series-finish')).toBeVisible();
    await expect(page.locator('#vo-series-publish')).toBeHidden();
    const seriesId = (await panel.getAttribute('data-series-id'))!;
    const partial = await seriesState(page, seriesId);
    expect(partial.statuses).toEqual([
      ['2028-01-07', 'draft'],
      ['2028-01-14', 'draft'],
    ]);
    const anonymous = await page.context().browser()!.newPage();
    await anonymous.goto('/volunteer/');
    await expect(anonymous.locator('[data-board-status]')).toContainText('Showing', { timeout: 15_000 });
    await expect(anonymous.locator(`[data-volunteer-series="${seriesId}"]`)).toHaveCount(0);
    await anonymous.close();
    await expectNoHorizontalOverflow(page);

    await page.locator('#vo-series-finish').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText('Finished saving the schedule: 2 more dates', { timeout: 30_000 });
    await expect(panel.locator('[data-series-missing-date]')).toHaveCount(0);
    await expect(page.locator('#vo-series-publish')).toHaveText('Publish 4 draft dates');
    await page.locator('#vo-series-publish').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText('Published 4 dates.', { timeout: 30_000 });
    const done = await seriesState(page, seriesId);
    expect(done.statuses.map(([, status]) => status)).toEqual(['open', 'open', 'open', 'open']);
    expect(done.ids).toHaveLength(new Set(done.ids).size);

    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/volunteer/');
      await expect(page.locator(`[data-volunteer-series="${seriesId}"] [data-series-date]`)).toHaveCount(4, { timeout: 15_000 });
      await expectNoHorizontalOverflow(page);
    }
  });

  test('lost responses, double submits, concurrent organizers and lost permission never duplicate or half-publish', async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    const stamp = Date.now();
    const organizerUid = await signInWithRole(page, `organizer-recovery-${stamp}@example.com`, 'Organizer Recovery', 'volunteer-organizer');
    const dates = ['2028-03-03', '2028-03-10', '2028-03-17', '2028-03-24'];

    // A lost response after a write: the date is found on re-read and the save continues.
    const lost = await newSeriesIdIn(page);
    await page.evaluate(() => window.__1907TestAuth!.armVolunteerSeriesFaultForTests!({ phase: 'save', at: 2, mode: 'after-write' }));
    const lostResult = await runSave(page, { seriesId: lost, raw: kitchenTemplate(`Lost response ${stamp}`), dates, publish: true });
    expect(lostResult).toMatchObject({ ok: true, created: 3, published: 4 });
    expect((await seriesState(page, lost)).statuses.map(([, status]) => status)).toEqual(['open', 'open', 'open', 'open']);

    // Publishing interrupted after one date: the rest stay drafts until Publish draft dates.
    const halfway = await newSeriesIdIn(page);
    await page.evaluate(() => window.__1907TestAuth!.armVolunteerSeriesFaultForTests!({ phase: 'publish', at: 2, mode: 'before-write' }));
    const halfResult = await runSave(page, { seriesId: halfway, raw: kitchenTemplate(`Half published ${stamp}`), dates, publish: true });
    expect(halfResult).toMatchObject({ ok: false, name: 'VolunteerSeriesIncompleteError' });
    expect(halfResult.ok ? '' : halfResult.message).toContain('1 of 4 draft dates were published');
    expect((await seriesState(page, halfway)).statuses.map(([, status]) => status)).toEqual(['open', 'draft', 'draft', 'draft']);
    expect(await runPublish(page, halfway)).toEqual({ ok: true, published: 3, alreadyPublished: 0, leftAsIs: [] });
    expect((await seriesState(page, halfway)).statuses.map(([, status]) => status)).toEqual(['open', 'open', 'open', 'open']);

    // A double submit and a second organizer saving the same schedule at the same time.
    const second = await browser.newPage();
    await signInWithRole(second, `organizer-second-${stamp}@example.com`, 'Organizer Second', 'volunteer-organizer');
    const shared = await newSeriesIdIn(page);
    const raw = kitchenTemplate(`Shared schedule ${stamp}`);
    const outcomes = await Promise.all([
      runSave(page, { seriesId: shared, raw, dates, publish: false }),
      runSave(page, { seriesId: shared, raw, dates, publish: false }),
      runSave(second, { seriesId: shared, raw, dates, publish: false }),
    ]);
    expect(outcomes.some((outcome) => outcome.ok)).toBe(true);
    for (const outcome of outcomes) if (!outcome.ok) expect(outcome.name).toBe('VolunteerSeriesIncompleteError');
    const settled = await runSave(page, { seriesId: shared, publish: false });
    expect(settled).toMatchObject({ ok: true, created: 0, resumed: true });
    const sharedState = await seriesState(page, shared);
    expect(sharedState.ids).toEqual(dates.map((date) => `${shared}-${date}`));
    expect(sharedState.statuses.map(([, status]) => status)).toEqual(['draft', 'draft', 'draft', 'draft']);
    expect(sharedState.planned).toEqual(dates);
    await second.close();

    // Losing organizer permission part-way: nothing further is written or published, and the
    // schedule finishes once the role is back.
    const revoked = await newSeriesIdIn(page);
    await page.evaluate(() => window.__1907TestAuth!.armVolunteerSeriesFaultForTests!({ phase: 'save', at: 3, mode: 'before-write' }));
    const first = await runSave(page, { seriesId: revoked, raw: kitchenTemplate(`Revoked ${stamp}`), dates, publish: true });
    expect(first).toMatchObject({ ok: false, name: 'VolunteerSeriesIncompleteError' });
    await setRole(organizerUid, 'member');
    await refreshRole(page, 'member');
    const denied = await runSave(page, { seriesId: revoked, publish: true });
    expect(denied.ok).toBe(false);
    const ownerView = await Promise.all(dates.map((date) => getDocument(`volunteerOpportunities/${revoked}-${date}`)));
    expect(ownerView.map((doc) => doc?.status ?? null)).toEqual(['draft', 'draft', null, null]);
    await setRole(organizerUid, 'volunteer-organizer');
    await refreshRole(page, 'volunteer-organizer');
    expect(await runSave(page, { seriesId: revoked, publish: true })).toMatchObject({ ok: true, created: 2, published: 4, resumed: true });
  });

  test('a retry that changes dates, capacity or skipped dates is saved as a separate schedule; an unchanged retry finishes the same one', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const stamp = Date.now();
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.accept();
    });
    await signInWithRole(page, `organizer-retry-${stamp}@example.com`, 'Organizer Retry', 'volunteer-organizer');
    await openAdmin(page);
    const status = page.locator('#volunteer-admin-status');
    const savedSeriesId = async () => (await page.locator('#vo-id').inputValue()).slice(0, 13);

    /** The interrupted schedule is untouched: still its two drafts, approved as first saved. */
    const expectUntouched = async (seriesId: string, capacity = 2) => {
      const ids = JANUARY.map((date) => `${seriesId}-${date}`);
      expect(await statuses(ids)).toEqual(['draft', 'draft', null, null]);
      for (const id of ids.slice(0, 2)) {
        expect(await auditTrail(id)).toEqual(['create:draft']);
        const audit = await getDocument(`volunteerAudits/${id}`);
        expect(audit?.seriesDates).toEqual(JANUARY);
        expect((audit?.seriesTemplate as { roles: Array<{ capacity: number }> }).roles[0]!.capacity).toBe(capacity);
      }
    };

    // Changed schedule: one more Friday.
    await fillSchedule(page, `Retry dates ${stamp}`);
    const datesInterrupted = await interruptedSave(page);
    await page.locator('#vo-lastDate').fill('2028-02-04');
    await expect(page.locator('#vo-save')).toHaveText('Save 5 draft dates');
    await page.locator('#vo-save').click();
    await expect(status).toContainText(`Saved 5 dates of “Retry dates ${stamp}” as drafts.`, { timeout: 30_000 });
    expect(dialogs.at(-1)).toContain('no longer matches it (changed: dates or skipped dates)');
    expect(dialogs.at(-1)).toContain('saves this form as a separate, new schedule');
    const datesNew = await savedSeriesId();
    expect(datesNew).not.toBe(datesInterrupted);
    expect(await statuses([...JANUARY, '2028-02-04'].map((date) => `${datesNew}-${date}`))).toEqual(Array(5).fill('draft'));
    await expectUntouched(datesInterrupted);

    // Changed role capacity.
    await fillSchedule(page, `Retry capacity ${stamp}`);
    const capacityInterrupted = await interruptedSave(page);
    await page.locator('[data-role-row]').first().locator('[data-role-capacity]').fill('3');
    await page.locator('#vo-save').click();
    await expect(status).toContainText(`Saved 4 dates of “Retry capacity ${stamp}” as drafts.`, { timeout: 30_000 });
    expect(dialogs.at(-1)).toContain('changed: roles or capacity');
    const capacityNew = await savedSeriesId();
    expect(capacityNew).not.toBe(capacityInterrupted);
    for (const date of JANUARY) {
      const roles = (await getDocument(`volunteerOpportunities/${capacityNew}-${date}`))?.roles as Record<string, { capacity: number }>;
      expect(roles.cook!.capacity).toBe(3);
    }
    await expectUntouched(capacityInterrupted, 2);

    // Changed skipped dates.
    await fillSchedule(page, `Retry skipped ${stamp}`);
    const skippedInterrupted = await interruptedSave(page);
    await page.getByLabel('Friday, January 21, 2028').uncheck();
    await expect(page.locator('#vo-save')).toHaveText('Save 3 draft dates');
    await page.locator('#vo-save').click();
    await expect(status).toContainText(`Saved 3 dates of “Retry skipped ${stamp}” as drafts.`, { timeout: 30_000 });
    expect(dialogs.at(-1)).toContain('changed: dates or skipped dates');
    const skippedNew = await savedSeriesId();
    expect(await statuses(JANUARY.map((date) => `${skippedNew}-${date}`))).toEqual(['draft', 'draft', null, 'draft']);
    await expectUntouched(skippedInterrupted);

    // Unchanged: the same schedule is finished, without duplicates.
    await fillSchedule(page, `Retry unchanged ${stamp}`);
    const unchanged = await interruptedSave(page);
    await page.locator('#vo-save').click();
    await expect(status).toContainText(`Saved 2 more of the 4 dates of “Retry unchanged ${stamp}” as drafts.`, { timeout: 30_000 });
    expect(dialogs.at(-1)).toContain('Finish saving the interrupted schedule');
    expect(dialogs.at(-1)).toContain('2 of 4 dates are already saved; the other 2 dates will be saved now as drafts');
    expect(await savedSeriesId()).toBe(unchanged);
    const state = await seriesState(page, unchanged);
    expect(state.ids).toEqual(JANUARY.map((date) => `${unchanged}-${date}`));
    expect(state.statuses.map(([, value]) => value)).toEqual(['draft', 'draft', 'draft', 'draft']);
    for (const id of state.ids) expect(await auditTrail(id)).toEqual(['create:draft']);
  });

  test('after a reload, Finish saving copies the approved details, not a date edited since', async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = Date.now();
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.accept();
    });
    await signInWithRole(page, `organizer-reload-${stamp}@example.com`, 'Organizer Reload', 'volunteer-organizer');
    await openAdmin(page);
    const title = `Reload recovery ${stamp}`;
    await fillSchedule(page, title);
    const seriesId = await interruptedSave(page);
    const ids = JANUARY.map((date) => `${seriesId}-${date}`);

    // The reload reopens the interrupted schedule.
    await page.reload();
    const panel = page.locator('#vo-series-section');
    await expect(page.locator('#volunteer-admin-status')).toContainText('A save of this repeating schedule was interrupted', {
      timeout: 15_000,
    });
    await expect(panel).toHaveAttribute('data-series-id', seriesId);
    await expect(panel.locator('[data-series-missing-date]')).toHaveCount(2);

    // The first saved date is edited before the schedule is finished.
    await panel.locator(`[data-series-occurrence="${ids[0]}"]`).click();
    await expect(page.locator('#vo-id')).toHaveValue(ids[0]!, { timeout: 15_000 });
    await page.locator('#vo-location').fill('Lodge hall, side room');
    await page.locator('[data-role-row]').first().locator('[data-role-capacity]').fill('4');
    await page.locator('#vo-save').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText('Saved', { timeout: 15_000 });

    await page.locator('#vo-series-finish').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText('Finished saving the schedule: 2 more dates saved as drafts.', {
      timeout: 30_000,
    });
    const confirm = dialogs.at(-1)!;
    expect(confirm).toContain('Friday, January 21, 2028, Friday, January 28, 2028');
    expect(confirm).toContain('Lodge kitchen');
    expect(confirm).toContain('Cook (2 places)');
    expect(confirm).toContain('Changes made to individual dates since then are not copied.');

    const docs = await Promise.all(ids.map((id) => getDocument(`volunteerOpportunities/${id}`)));
    expect(docs.map((item) => item?.location)).toEqual(['Lodge hall, side room', 'Lodge kitchen', 'Lodge kitchen', 'Lodge kitchen']);
    expect(docs.map((item) => (item?.roles as Record<string, { capacity: number }>).cook!.capacity)).toEqual([4, 2, 2, 2]);
    expect(await auditTrail(ids[0]!)).toEqual(['create:draft', 'update:draft']);
    for (const id of ids.slice(1)) expect(await auditTrail(id)).toEqual(['create:draft']);
    await expect(panel.locator('[data-series-missing-date]')).toHaveCount(0);
    await expect(page.locator('#vo-series-publish')).toHaveText('Publish 4 draft dates');
  });

  test('a date cancelled while the schedule is being published stays cancelled and is reported, not counted', async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = Date.now();
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.accept();
    });
    await signInWithRole(page, `organizer-cancel-race-${stamp}@example.com`, 'Organizer Race', 'volunteer-organizer');
    await openAdmin(page);
    const title = `Cancelled meanwhile ${stamp}`;
    await fillSchedule(page, title);
    await page.locator('#vo-save').click();
    await expect(page.locator('#volunteer-admin-status')).toContainText(`Saved 4 dates of “${title}” as drafts.`, { timeout: 30_000 });
    const seriesId = (await page.locator('#vo-id').inputValue()).slice(0, 13);
    const ids = JANUARY.map((date) => `${seriesId}-${date}`);

    await armFault(page, { phase: 'publish', at: 2, mode: 'pause' });
    await page.locator('#vo-series-publish').click();
    await waitForPausedWrite(page);
    expect(dialogs.at(-1)).toContain('are left as they are');
    await expect(page.locator('#volunteer-admin-status')).toContainText('Publishing dates: 1 of 4 checked, 1 published');
    await setStatusDirectly(ids[1]!, 'cancelled');
    await releasePausedWrite(page);
    await expect(page.locator('#volunteer-admin-status')).toContainText(
      'Published 3 dates. Left as they are: Friday, January 14, 2028 (cancelled).',
      { timeout: 30_000 },
    );
    expect(await statuses(ids)).toEqual(['open', 'cancelled', 'open', 'open']);
    expect(await auditTrail(ids[1]!)).toEqual(['create:draft']);
    for (const id of [ids[0]!, ids[2]!, ids[3]!]) expect(await auditTrail(id)).toEqual(['create:draft', 'status:open']);
    await expect(page.locator('#vo-series-publish')).toBeHidden();
  });

  test('publication reconciles archived, already published, ambiguous, unconfirmed and unauthorized dates', async ({ page, browser }) => {
    test.setTimeout(240_000);
    const stamp = Date.now();
    const organizerUid = await signInWithRole(page, `organizer-publish-${stamp}@example.com`, 'Organizer Publish', 'volunteer-organizer');
    const dates = ['2028-05-05', '2028-05-12', '2028-05-19', '2028-05-26'];

    // Archived by another organizer while publishing: left archived, not counted.
    const archived = await savedDrafts(page, `Archived meanwhile ${stamp}`, dates);
    await armFault(page, { phase: 'publish', at: 3, mode: 'pause' });
    await startPublish(page, archived.seriesId);
    await waitForPausedWrite(page);
    await setStatusDirectly(archived.ids[2]!, 'archived');
    await releasePausedWrite(page);
    expect(await finishPublish(page)).toEqual({ ok: true, published: 3, alreadyPublished: 0, leftAsIs: [{ date: dates[2], status: 'archived' }] });
    expect(await statuses(archived.ids)).toEqual(['open', 'open', 'archived', 'open']);
    expect(await auditTrail(archived.ids[2]!)).toEqual(['create:draft']);

    // Published by another organizer, who then gets a sign-up: counted as already published,
    // with that organizer's audit, the registration and its counts untouched.
    const second = await browser.newPage();
    const secondUid = await signInWithRole(second, `organizer-other-${stamp}@example.com`, 'Organizer Other', 'volunteer-organizer');
    const shared = await savedDrafts(page, `Published elsewhere ${stamp}`, dates);
    await armFault(page, { phase: 'publish', at: 1, mode: 'pause' });
    await startPublish(page, shared.seriesId);
    await waitForPausedWrite(page);
    await second.evaluate(
      async ({ id, uid }) => {
        await window.__1907TestAuth!.setVolunteerOpportunityStatus!(id, 'open', uid);
      },
      { id: shared.ids[0]!, uid: secondUid },
    );
    const member = await memberPage(browser, `member-publish-${stamp}@example.com`, 'Member Publish');
    await signUp(member, shared.ids[0]!, 'cook', 'Cook');
    await releasePausedWrite(page);
    expect(await finishPublish(page)).toEqual({ ok: true, published: 3, alreadyPublished: 1, leftAsIs: [] });
    const first = await getDocument(`volunteerOpportunities/${shared.ids[0]}`);
    expect(first).toMatchObject({ status: 'open', confirmedCount: 1, roleConfirmed: { cook: 1 } });
    expect(await auditTrail(shared.ids[0]!)).toEqual(['create:draft', 'register:open', 'status:open']);
    expect(await statuses(shared.ids)).toEqual(['open', 'open', 'open', 'open']);
    await member.context().close();
    await second.close();

    // The response is lost after the publish committed: counted once, and a retry writes nothing.
    const ambiguous = await savedDrafts(page, `Lost publish response ${stamp}`, dates);
    await armFault(page, { phase: 'publish', at: 2, mode: 'after-write' });
    expect(await runPublish(page, ambiguous.seriesId)).toEqual({ ok: true, published: 4, alreadyPublished: 0, leftAsIs: [] });
    expect(await runPublish(page, ambiguous.seriesId)).toEqual({ ok: true, published: 0, alreadyPublished: 0, leftAsIs: [] });
    for (const id of ambiguous.ids) expect(await auditTrail(id)).toEqual(['create:draft', 'status:open']);

    // A failed publish whose outcome cannot be read: the run stops, says so, and the retry finishes.
    const unconfirmed = await savedDrafts(page, `Unconfirmed publish ${stamp}`, dates);
    await armFault(page, { phase: 'publish', at: 2, mode: 'before-write', reconcile: 'fail' });
    const stopped = await runPublish(page, unconfirmed.seriesId);
    expect(stopped).toMatchObject({ ok: false, name: 'VolunteerSeriesIncompleteError' });
    expect(stopped.ok ? '' : stopped.message).toContain(
      '1 of 4 draft dates were published. Whether Friday, May 12, 2028 was published could not be confirmed.',
    );
    expect(await statuses(unconfirmed.ids)).toEqual(['open', 'draft', 'draft', 'draft']);
    expect(await runPublish(page, unconfirmed.seriesId)).toEqual({ ok: true, published: 3, alreadyPublished: 0, leftAsIs: [] });
    for (const id of unconfirmed.ids) expect(await auditTrail(id)).toEqual(['create:draft', 'status:open']);

    // Organizer permission is removed while publishing: nothing more is published.
    const revoked = await savedDrafts(page, `Revoked while publishing ${stamp}`, dates);
    await armFault(page, { phase: 'publish', at: 2, mode: 'pause' });
    await startPublish(page, revoked.seriesId);
    await waitForPausedWrite(page);
    await setRole(organizerUid, 'member');
    await refreshRole(page, 'member');
    await releasePausedWrite(page);
    const denied = await finishPublish(page);
    expect(denied).toMatchObject({ ok: false, name: 'VolunteerSeriesIncompleteError' });
    expect(denied.ok ? '' : denied.message).toContain('1 of 4 draft dates were published.');
    expect(await statuses(revoked.ids)).toEqual(['open', 'draft', 'draft', 'draft']);
    await setRole(organizerUid, 'volunteer-organizer');
    await refreshRole(page, 'volunteer-organizer');
    expect(await runPublish(page, revoked.seriesId)).toEqual({ ok: true, published: 3, alreadyPublished: 0, leftAsIs: [] });
    for (const id of revoked.ids) expect(await auditTrail(id)).toEqual(['create:draft', 'status:open']);
  });

  test('a changed schedule or an unconfirmable approval is never finished from the earlier one', async ({ page }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    await signInWithRole(page, `organizer-review-${stamp}@example.com`, 'Organizer Review', 'volunteer-organizer');
    const dates = ['2028-06-02', '2028-06-09', '2028-06-16', '2028-06-23'];
    const seriesId = await newSeriesIdIn(page);
    const ids = dates.map((date) => `${seriesId}-${date}`);
    const raw = kitchenTemplate(`Review ${stamp}`);
    await armFault(page, { phase: 'save', at: 3, mode: 'before-write' });
    expect(await runSave(page, { seriesId, raw, dates, publish: true })).toMatchObject({ ok: false, name: 'VolunteerSeriesIncompleteError' });

    // The production handler refuses to continue the same id with different details.
    const changed = await runSave(page, { seriesId, raw: { ...raw, location: 'Lodge hall' }, dates, publish: true });
    expect(changed).toMatchObject({ ok: false, name: 'VolunteerSeriesMismatchError' });
    expect(changed.ok ? '' : changed.message).toContain('changed: location');
    expect(await statuses(ids)).toEqual(['draft', 'draft', null, null]);

    // A date whose recorded approval differs from the others: stop for review, write nothing.
    const response = await fetch(`${documentUrl(`volunteerAudits/${ids[1]}`)}?updateMask.fieldPaths=seriesDates`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { seriesDates: { arrayValue: { values: dates.slice(0, 3).map((date) => ({ stringValue: date })) } } } }),
    });
    expect(response.ok).toBe(true);
    const review = await runSave(page, { seriesId, publish: true });
    expect(review).toMatchObject({ ok: false, name: 'VolunteerSeriesReviewError' });
    expect(await runPublish(page, seriesId)).toMatchObject({ ok: false, name: 'VolunteerSeriesReviewError' });
    expect(await statuses(ids)).toEqual(['draft', 'draft', null, null]);
    for (const id of ids.slice(0, 2)) expect(await auditTrail(id)).toEqual(['create:draft']);
    const state = await page.evaluate((id) => window.__1907TestAuth!.getVolunteerSeriesState!(id).then((value) => value.problem), seriesId);
    expect(state).toContain('could not be confirmed for every saved date');
  });

  test('switching accounts during recovery drops the interrupted schedule and blocks schedule actions', async ({ page, browser }) => {
    test.setTimeout(150_000);
    const stamp = Date.now();
    page.on('dialog', (dialog) => void dialog.accept());
    const otherEmail = `organizer-switch-b-${stamp}@example.com`;
    const other = await browser.newPage();
    await signInWithRole(other, otherEmail, 'Organizer Switch B', 'volunteer-organizer');
    await other.close();

    await signInWithRole(page, `organizer-switch-a-${stamp}@example.com`, 'Organizer Switch A', 'volunteer-organizer');
    await openAdmin(page);
    const title = `Account switch ${stamp}`;
    await fillSchedule(page, title);
    const seriesId = await interruptedSave(page);
    expect(await page.evaluate(() => sessionStorage.getItem('1907:volunteer-series-pending'))).toContain(seriesId);

    await page.evaluate(async () => {
      await window.__1907TestAuth!.signOutCurrentUser();
    });
    await page.evaluate(async (email) => {
      await window.__1907TestAuth!.signInWithEmulatorGoogle(email, 'Organizer Switch B');
    }, otherEmail);
    await page.waitForFunction(() => window.__1907AuthSession?.status === 'ready' && window.__1907AuthSession.signedIn);
    const status = page.locator('#volunteer-admin-status');
    await expect(status).toContainText('The signed-in account changed', { timeout: 15_000 });
    await expect(page.locator('#vo-series-section')).toBeHidden();
    expect(await page.evaluate(() => sessionStorage.getItem('1907:volunteer-series-pending'))).toBeNull();

    // Saving the same form as the other account neither continues nor duplicates the schedule.
    await fillSchedule(page, title);
    await page.locator('#vo-save').click();
    await expect(status).toContainText('The signed-in account changed');
    expect(await statuses(JANUARY.map((date) => `${seriesId}-${date}`))).toEqual(['draft', 'draft', null, null]);

    // After a reload, the new account sees no recovery for a schedule it did not start.
    await openAdmin(page);
    await expect(page.locator('#vo-series-section')).toBeHidden();
    await expect(status).not.toContainText('was interrupted');
  });
});
