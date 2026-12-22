import { expect, test, type Browser, type Page } from '@playwright/test';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

/**
 * Milestone 4B acceptance with fictional emulator accounts only: three Friday kitchen shifts, one member
 * registered for all three. A coordinator with attendance access records the first as attended and the
 * second as did not attend and leaves the third unrecorded. The member sees each state on My
 * commitments, and only the first offers help reporting hours to Moose International. Nothing about
 * hours is stored. Database outcomes are read over the emulator REST API with owner access.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const KITCHEN = 'local-kitchen-attendance';
const PORTAL = 'https://secure.mooseintl.org/MyRecord/VolunteerTime.aspx';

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

async function mergeDocument(docPath: string, fields: Record<string, unknown>) {
  const mask = Object.keys(fields).map((key) => `updateMask.fieldPaths=${encodeURIComponent(key)}`).join('&');
  const response = await fetch(`${documentUrl(docPath)}?${mask}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encode(value)])) }),
  });
  if (!response.ok) throw new Error(`Failed to merge ${docPath}: ${response.status} ${await response.text()}`);
}

async function getDocument(docPath: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(documentUrl(docPath), { headers: { Authorization: 'Bearer owner' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Failed to get ${docPath}: ${response.status}`);
  const payload = (await response.json()) as { fields?: Record<string, unknown> };
  return Object.fromEntries(Object.entries(payload.fields ?? {}).map(([key, value]) => [key, decode(value)]));
}

const stamp = (date = new Date()) => ({ timestampValue: date.toISOString() });

/** Three consecutive Fridays, the last at least two days ago, as YYYY-MM-DD. */
function pastFridays(): [string, string, string] {
  const day = new Date();
  day.setUTCHours(12, 0, 0, 0);
  day.setUTCDate(day.getUTCDate() - 2);
  while (day.getUTCDay() !== 5) day.setUTCDate(day.getUTCDate() - 1);
  const iso = (offsetDays: number) => new Date(day.getTime() - offsetDays * 86_400_000).toISOString().slice(0, 10);
  return [iso(14), iso(7), iso(0)];
}

async function seedKitchen() {
  await patchDocument('organizationSettings/control', { enabled: true });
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
    updatedAt: stamp(),
  });
}

async function seedGrant(uid: string, capabilities: string[] = ['record-attendance'], overrides: Record<string, unknown> = {}) {
  await patchDocument(`organizationGrants/${uid}__${KITCHEN}`, {
    uid,
    groupId: KITCHEN,
    capabilities,
    status: 'active',
    expiresAt: stamp(new Date(Date.now() + 30 * 86_400_000)),
    revokedAt: null,
    version: 1,
    lastAuditId: 'oa_seed_grant',
    createdAt: stamp(),
    updatedAt: stamp(),
    ...overrides,
  });
}

/** One Friday kitchen shift sponsored by the Kitchen Committee, with a Cook role. */
async function seedShift(id: string, title: string, startDate: string, confirmedCount: number) {
  await patchDocument(`volunteerOpportunities/${id}`, {
    title,
    description: 'Fictional example: cook Friday dinner.',
    kind: 'preparation',
    origin: 'lodge-official',
    startDate,
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '20:00',
    location: 'Lodge kitchen',
    timezone: 'America/New_York',
    skills: null,
    volunteersRequested: 3,
    confirmedCount,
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
    groupId: KITCHEN,
    serviceScope: 'lodge',
    details: null,
    seriesId: null,
    roles: { cook: { name: 'Cook', description: null, capacity: 3, order: 0 } },
    roleConfirmed: { cook: confirmedCount },
    registrationClosesAt: stamp(new Date(`${startDate}T12:00:00Z`)),
    hasRegistrationHistory: true,
    createdAt: stamp(),
    updatedAt: stamp(),
  });
  await patchDocument(`volunteerOpportunityPrivate/${id}`, {
    opportunityId: id,
    createdByUid: 'seed-organizer',
    updatedByUid: 'seed-organizer',
    lastAuditId: id,
    organizerContactLabel: null,
    createdAt: stamp(),
    updatedAt: stamp(),
  });
}

async function seedRegistration(opportunityId: string, uid: string, displayName: string, status = 'confirmed') {
  await patchDocument(`volunteerOpportunities/${opportunityId}/registrations/${uid}`, {
    opportunityId,
    uid,
    status,
    displayName,
    roleId: 'cook',
    lastAuditId: `seed-${uid}`,
    createdAt: stamp(new Date(Date.now() - 30 * 86_400_000)),
    updatedAt: stamp(new Date(Date.now() - 30 * 86_400_000)),
  });
}

async function waitForSession(page: Page) {
  await page.waitForFunction(() => Boolean(window.__1907TestAuth));
  await page.waitForFunction(() => {
    const status = window.__1907AuthSession?.status;
    return status === 'ready' || status === 'error' || status === 'idle';
  });
}

async function signInHere(page: Page, email: string, displayName: string): Promise<string> {
  await page.evaluate(
    async ({ em, name }) => {
      await window.__1907TestAuth!.signInWithEmulatorGoogle(em, name);
    },
    { em: email, name: displayName },
  );
  await page.waitForFunction(
    (em) => window.__1907AuthSession?.status === 'ready' && window.__1907TestAuth!.getAuthSession().user?.email === em,
    email,
    { timeout: 15_000 },
  );
  return page.evaluate(() => window.__1907TestAuth!.getAuthSession().user!.uid);
}

async function account(browser: Browser, email: string, name: string, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
  // Moose International is never contacted from tests: its page is a local stand-in.
  await context.route('https://secure.mooseintl.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Moose International stand-in</title>' }),
  );
  const page = await context.newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/account/');
  await waitForSession(page);
  const uid = await signInHere(page, email, name);
  return { page, uid };
}

async function openAttendance(page: Page, opportunityId: string) {
  await page.goto(`/account/attendance/?id=${encodeURIComponent(opportunityId)}`);
  await expect(page.locator('[data-att-step="ready"]')).toBeVisible({ timeout: 20_000 });
}

const row = (page: Page, uid: string) => page.locator(`[data-att-row="${uid}"]`);
const count = (page: Page, key: string) => page.locator(`[data-att-count="${key}"]`);

async function setAttendance(page: Page, uid: string, choice: 'attended' | 'absent' | 'unrecorded') {
  await row(page, uid).locator(`[data-att-set="${choice}"]`).click();
  await expect(row(page, uid)).toHaveAttribute('data-att-state', choice, { timeout: 15_000 });
}

test.describe('volunteer attendance and Moose International reporting assistance (4B)', () => {
  test.beforeAll(async () => {
    if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error('Browser tests require Auth and Firestore emulator hosts.');
    }
    expect(process.env.PUBLIC_ORGANIZATION_OPERATIONS).toBe('true');
    await seedKitchen();
  });

  test('three Friday shifts: attended, did not attend, not yet recorded; only the first offers reporting help', async ({ browser }) => {
    test.setTimeout(240_000);
    const run = Date.now();
    const [d1, d2, d3] = pastFridays();
    const ids = [`att-a-${run}`, `att-b-${run}`, `att-c-${run}`] as const;

    const member = await account(browser, `att-member-${run}@example.com`, 'Fictional Morgan Member');
    const coordinator = await account(browser, `att-coord-${run}@example.com`, 'Fictional Casey Coordinator', { width: 390, height: 844 });
    await seedGrant(coordinator.uid);
    for (const [index, date] of [d1, d2, d3].entries()) {
      await seedShift(ids[index], 'Friday kitchen', date, index === 0 ? 2 : 1);
      await seedRegistration(ids[index], member.uid, 'Fictional Morgan Member');
    }
    // The coordinator also cooked on the first Friday: their own row is never theirs to record.
    await seedRegistration(ids[0], coordinator.uid, 'Fictional Casey Coordinator');

    // From the opportunity page, on a phone-sized screen.
    const c = coordinator.page;
    await c.goto(`/volunteer/opportunity/?id=${ids[0]}`);
    await expect(c.locator('[data-opp-attendance]')).toBeVisible({ timeout: 20_000 });
    await c.locator('[data-opp-attendance-link]').click();
    await expect(c.locator('[data-att-step="ready"]')).toBeVisible({ timeout: 20_000 });
    await expect(c.locator('[data-att-opportunity-title]')).toHaveText('Friday kitchen');
    await expect(c.locator('[data-att-opportunity-sponsor]')).toContainText('Kitchen Committee');
    await expect(row(c, member.uid)).toContainText('Fictional Morgan Member');
    await expect(row(c, member.uid)).toContainText('Cook');
    await expect(row(c, member.uid)).toHaveAttribute('data-att-state', 'unrecorded');
    await expect(row(c, coordinator.uid).locator('[data-att-set]').first()).toBeDisabled();
    await expect(row(c, coordinator.uid)).toContainText('You cannot record your own attendance.');
    await expect(count(c, 'registered')).toHaveText('2');
    await expect(count(c, 'unrecorded')).toHaveText('2');
    await expect(c.locator('[data-att-staffing]')).toContainText('2 of 3 places taken');

    await setAttendance(c, member.uid, 'attended');
    await expect(count(c, 'attended')).toHaveText('1');
    await expect(count(c, 'unrecorded')).toHaveText('1');
    const record = await getDocument(`volunteerOpportunities/${ids[0]}/attendance/${member.uid}`);
    expect(record).toMatchObject({ status: 'attended', version: 1, recordedByUid: coordinator.uid });
    expect(Object.keys(record ?? {}).some((key) => /hour|minute|duration/i.test(key))).toBe(false);
    expect(await getDocument(`volunteerOpportunities/${ids[0]}/attendanceAudits/${member.uid}__v1`)).toMatchObject({
      status: 'attended',
      previousStatus: 'unrecorded',
      byUid: coordinator.uid,
    });
    // Registration and staffing are untouched.
    expect(await getDocument(`volunteerOpportunities/${ids[0]}/registrations/${member.uid}`)).toMatchObject({ status: 'confirmed' });
    expect(await getDocument(`volunteerOpportunities/${ids[0]}`)).toMatchObject({ confirmedCount: 2, status: 'open' });

    await openAttendance(c, ids[1]);
    await setAttendance(c, member.uid, 'absent');
    await expect(count(c, 'absent')).toHaveText('1');

    await openAttendance(c, ids[2]);
    await expect(row(c, member.uid)).toHaveAttribute('data-att-state', 'unrecorded');
    expect(await getDocument(`volunteerOpportunities/${ids[2]}/attendance/${member.uid}`)).toBeNull();

    // The member's past commitments.
    const m = member.page;
    await m.goto('/volunteer/mine/');
    const item = (id: string) => m.locator(`[data-mine-list="completed"] [data-mine-item="${id}"]`);
    await expect(item(ids[0]).locator('[data-mine-attendance]')).toHaveAttribute('data-mine-attendance', 'attended', { timeout: 20_000 });
    await expect(item(ids[1]).locator('[data-mine-attendance]')).toHaveAttribute('data-mine-attendance', 'absent');
    await expect(item(ids[1])).toContainText('If this looks wrong, contact the organizer');
    await expect(item(ids[2]).locator('[data-mine-attendance]')).toHaveAttribute('data-mine-attendance', 'unrecorded');
    await expect(m.locator('[data-mine-report]')).toHaveCount(1);
    await expect(item(ids[1]).locator('[data-mine-report]')).toHaveCount(0);
    await expect(item(ids[2]).locator('[data-mine-report]')).toHaveCount(0);

    const report = item(ids[0]).locator('[data-mine-report]');
    await expect(report).not.toHaveAttribute('open', '');
    await report.locator('summary').click();
    await expect(report.locator('[data-report-field="lodge"]')).toHaveText('Lacey Moose Lodge #1907');
    await expect(report.locator('[data-report-field="activity"]')).toHaveText('Friday kitchen');
    await expect(report.locator('[data-report-field="role"]')).toHaveText('Cook');
    await expect(report.locator('[data-report-field="sponsor"]')).toHaveText('Kitchen Committee');
    // No official activity type is suggested; eligibility and type may need confirmation.
    await expect(report.locator('[data-report-eligibility]')).toContainText('Attendance does not decide whether this activity can be reported');
    await expect(report.locator('[data-report-eligibility]')).toContainText('may need confirmation');
    await expect(report).not.toContainText(/Lodge Volunteer Activity|Heart of the Community|suggested activity type/i);
    const description = 'Volunteered as Cook with Friday kitchen for Lacey Moose Lodge #1907.';
    await expect(report.locator('[data-report-description]')).toHaveValue(description);
    await expect(report.locator('[data-report-open]')).toHaveAttribute('href', PORTAL);
    await expect(report.locator('[data-report-guide]')).toHaveAttribute('href', '/learn/volunteer-hours/');

    await report.locator('[data-report-copy]').click();
    await expect(report.locator('[data-report-status]')).toHaveText('Description copied.');
    expect(await m.evaluate(() => navigator.clipboard.readText())).toBe(description);

    await m.evaluate(() => navigator.clipboard.writeText(''));
    const popup = m.waitForEvent('popup');
    await report.locator('[data-report-copy-open]').click();
    const opened = await popup;
    expect(opened.url()).toBe(PORTAL);
    await expect(report.locator('[data-report-status]')).toHaveText('Description copied. Moose International opened in a new tab.');
    expect(await m.evaluate(() => navigator.clipboard.readText())).toBe(description);
    await expect(report).not.toContainText(/submitted|recorded your hours/i);

    // The link from the optional reminder opens the same panel.
    await m.goto(`/volunteer/mine/?report=${ids[0]}`);
    await expect(item(ids[0]).locator('[data-mine-report]')).toHaveAttribute('open', '', { timeout: 20_000 });

    // Still no hours anywhere: the attendance record is unchanged by any of this.
    expect(await getDocument(`volunteerOpportunities/${ids[0]}/attendance/${member.uid}`)).toEqual(record);
  });

  test('a coordinator cannot record before the start, and loses the roster when access ends', async ({ browser }) => {
    test.setTimeout(180_000);
    const run = Date.now();
    const [, , past] = pastFridays();
    const started = `att-started-${run}`;
    const future = `att-future-${run}`;
    const coordinator = await account(browser, `att-c2-${run}@example.com`, 'Fictional Robin Coordinator');
    await seedShift(started, 'Friday kitchen', past, 1);
    await seedShift(future, 'Friday kitchen', '2030-03-15', 1);
    await seedRegistration(started, 'att-member-x', 'Fictional Jordan Private');
    await seedRegistration(future, 'att-member-x', 'Fictional Jordan Private');
    const c = coordinator.page;

    // Interest review and find volunteers access never include attendance.
    await seedGrant(coordinator.uid, ['review-interest', 'find-volunteers']);
    await c.goto(`/account/attendance/?id=${started}`);
    await expect(c.locator('[data-att-step="denied"]')).toBeVisible({ timeout: 20_000 });
    expect(await c.locator('[data-volunteer-attendance]').innerHTML()).not.toContain('Fictional Jordan Private');

    await seedGrant(coordinator.uid);
    await c.goto(`/account/attendance/?id=${future}`);
    await expect(c.locator('[data-att-step="denied"]')).toBeVisible({ timeout: 20_000 });
    await expect(c.locator('[data-att-denied-reason]')).toContainText('once this date has started');

    // A sign-up cancelled before any attendance was recorded never reaches the coordinator.
    await seedRegistration(started, 'att-member-gone', 'Fictional Avery Cancelled', 'cancelled');
    await openAttendance(c, started);
    await expect(row(c, 'att-member-x')).toContainText('Fictional Jordan Private');
    await expect(c.locator('[data-att-row]')).toHaveCount(1);
    expect(await c.locator('[data-volunteer-attendance]').innerHTML()).not.toContain('Fictional Avery Cancelled');

    const cleared = async () => {
      await expect(c.locator('[data-att-step="ready"]')).toBeHidden({ timeout: 20_000 });
      await expect(c.locator('[data-att-row]')).toHaveCount(0);
      expect(await c.locator('[data-volunteer-attendance]').innerHTML()).not.toContain('Fictional Jordan Private');
    };

    // The date moves to another sponsor: the kitchen grant no longer reaches it.
    await mergeDocument(`volunteerOpportunities/${started}`, { groupId: 'local-other-sponsor', updatedAt: stamp() });
    await c.evaluate(() => window.dispatchEvent(new Event('focus')));
    await cleared();
    await mergeDocument(`volunteerOpportunities/${started}`, { groupId: KITCHEN, updatedAt: stamp() });
    await openAttendance(c, started);

    await mergeDocument(`organizationGrants/${coordinator.uid}__${KITCHEN}`, { status: 'revoked', revokedAt: stamp(), updatedAt: stamp() });
    await c.evaluate(() => window.dispatchEvent(new Event('focus')));
    await cleared();
    expect(await getDocument(`volunteerOpportunities/${started}/attendance/att-member-x`)).toBeNull();

    // Switching to another account on the same page clears the roster; that account has no access.
    await seedGrant(coordinator.uid);
    await openAttendance(c, started);
    await signInHere(c, `att-other-${run}@example.com`, 'Fictional Other Account');
    await cleared();
    await expect(c.locator('[data-att-step="denied"]')).toBeVisible({ timeout: 20_000 });
  });
});
