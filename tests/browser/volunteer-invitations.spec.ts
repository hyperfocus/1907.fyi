import { expect, test, type Browser, type Page } from '@playwright/test';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

/**
 * Milestone 3B acceptance with fictional emulator accounts only: a coordinator with find volunteers
 * access searches for cooks from a Friday shift, invites two, one signs up and one declines, a member
 * withdraws and disappears from search, and revoking access ends search. Database outcomes are read
 * over the emulator REST API with owner access.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const KITCHEN = 'local-kitchen';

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

async function getDocument(docPath: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(documentUrl(docPath), { headers: { Authorization: 'Bearer owner' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Failed to get ${docPath}: ${response.status}`);
  const payload = (await response.json()) as { fields?: Record<string, unknown> };
  return Object.fromEntries(Object.entries(payload.fields ?? {}).map(([key, value]) => [key, decode(value)]));
}

const stamp = (date = new Date()) => ({ timestampValue: date.toISOString() });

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

async function seedGrant(uid: string, overrides: Record<string, unknown> = {}) {
  await patchDocument(`organizationGrants/${uid}__${KITCHEN}`, {
    uid,
    groupId: KITCHEN,
    capabilities: ['find-volunteers'],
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

/** An open Friday kitchen shift needing two cooks and one server, sponsored by the Kitchen Committee. */
async function seedShift(id: string, title: string, startDate: string) {
  await patchDocument(`volunteerOpportunities/${id}`, {
    title,
    description: 'Fictional example: cook and serve Friday dinner.',
    kind: 'preparation',
    origin: 'independent',
    startDate,
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '20:00',
    location: 'Lodge kitchen',
    timezone: 'America/Los_Angeles',
    skills: null,
    volunteersRequested: 3,
    confirmedCount: 0,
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
    roles: {
      cook: { name: 'Cook', description: null, capacity: 2, order: 0 },
      server: { name: 'Server', description: null, capacity: 1, order: 1 },
    },
    roleConfirmed: {},
    registrationClosesAt: stamp(new Date(Date.now() + 60 * 86_400_000)),
    hasRegistrationHistory: false,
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

async function signOut(page: Page) {
  await page.evaluate(async () => {
    await window.__1907TestAuth!.signOutCurrentUser();
  });
  await page.waitForFunction(() => !window.__1907AuthSession?.signedIn);
}

async function newPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  return page;
}

type Sharing = { lodge: boolean; community: boolean };

/**
 * Creates a member's skills profile through the production store, as the skills page does. `agree`
 * is the separate organizer-search agreement; `pause` pauses the profile afterwards.
 */
async function member(page: Page, email: string, name: string, options: { level: string; sharing: Sharing; agree: boolean; pause?: boolean }) {
  await page.goto('/account/');
  await waitForSession(page);
  const uid = await signInHere(page, email, name);
  // My 1907 has read this account's own skills status, so Firestore is using the new credentials.
  await expect(page.locator('[data-my1907-skills-status]')).toHaveText('Not participating', { timeout: 15_000 });
  await page.evaluate(
    async ({ owner, level, sharing, agree, pause }) => {
      const api = window.__1907TestAuth!;
      const profileId = api.newSkillsProfileId!();
      await api.saveVolunteerSkills!(owner, {
        input: {
          skills: { cooking: level as 'some', 'food-prep': 'some' },
          otherSkills: null,
          experience: 'Fictional: private notes that organizers must never see.',
          qualifications: null,
          activities: ['kitchen'],
          serviceScope: 'lodge',
          commitments: ['one-time'],
          availability: ['weekday-evenings'],
          availabilityNote: null,
          contact: { website: true, email: false, phone: false, phoneNumber: null, preferredChannel: 'website' },
          sharing,
        },
        profileId,
        expectedRevision: 0,
        attemptId: api.newSkillsAttemptId!(),
        consent: true,
        sharingConsent: agree,
      });
      if (pause) {
        await api.setVolunteerSkillsStatus!(owner, { status: 'paused', profileId, expectedRevision: 1, attemptId: api.newSkillsAttemptId!() });
      }
    },
    { owner: uid, ...options, pause: Boolean(options.pause) },
  );
  await signOut(page);
  return uid;
}

async function openFinder(page: Page, opportunityId: string) {
  await page.goto(`/account/find-volunteers/?id=${encodeURIComponent(opportunityId)}`);
  await expect(page.locator('[data-finder-step="ready"]')).toBeVisible({ timeout: 20_000 });
}

async function searchCooks(page: Page) {
  await page.locator('#finder-skill').selectOption('cooking');
  await page.locator('[data-finder-search]').click();
  await expect(page.locator('[data-finder-results-status]')).toContainText('checked', { timeout: 15_000 });
}

const row = (page: Page, uid: string) => page.locator(`[data-finder-row="${uid}"]`);
const staffing = (page: Page, label: string) => page.locator(`[data-finder-staffing-row="${label}"] td`);

test.describe('authorized skills search and private invitations (3B)', () => {
  test.beforeAll(async () => {
    if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error('Browser tests require Auth and Firestore emulator hosts.');
    }
    expect(process.env.PUBLIC_ORGANIZATION_OPERATIONS).toBe('true');
    await seedKitchen();
  });

  test('a coordinator finds and invites two cooks; one signs up, one declines; withdrawal and revocation take effect', async ({ browser }) => {
    test.setTimeout(240_000);
    const run = Date.now();
    const friday = `inv-friday-${run}`;
    const saturday = `inv-saturday-${run}`;
    await seedShift(friday, `Friday Night Kitchen ${run}`, '2027-03-19');
    await seedShift(saturday, `Saturday Breakfast ${run}`, '2027-03-20');

    const setup = await newPage(browser);
    const cookA = await member(setup, `inv-a-${run}@example.com`, 'Fictional Alex Cook', { level: 'experienced', sharing: { lodge: true, community: false }, agree: true });
    const cookB = await member(setup, `inv-b-${run}@example.com`, 'Fictional Blair Cook', { level: 'some', sharing: { lodge: true, community: false }, agree: true });
    const cookC = await member(setup, `inv-c-${run}@example.com`, 'Fictional Casey Cook', { level: 'learning', sharing: { lodge: true, community: false }, agree: true });
    // A 3A profile that never agreed to organizer search, and a paused one that did.
    const private3a = await member(setup, `inv-3a-${run}@example.com`, 'Fictional Private Cook', { level: 'professional', sharing: { lodge: false, community: false }, agree: false });
    const paused = await member(setup, `inv-p-${run}@example.com`, 'Fictional Paused Cook', { level: 'experienced', sharing: { lodge: true, community: false }, agree: true, pause: true });
    expect(await getDocument(`volunteerDiscovery/${private3a}`)).toBeNull();
    expect(await getDocument(`volunteerDiscovery/${paused}`)).toBeNull();

    // The coordinator: an ordinary member account with find volunteers access for the Kitchen Committee.
    const coordinator = await newPage(browser);
    await coordinator.goto('/account/');
    await waitForSession(coordinator);
    const coordUid = await signInHere(coordinator, `inv-coord-${run}@example.com`, 'Fictional Coordinator');
    await seedGrant(coordUid);

    await coordinator.goto(`/volunteer/opportunity/?id=${friday}`);
    await expect(coordinator.locator('[data-opp-find]')).toBeVisible({ timeout: 20_000 });
    await coordinator.locator('[data-opp-find-link]').click();
    await expect(coordinator.locator('[data-finder-step="ready"]')).toBeVisible({ timeout: 20_000 });
    await expect(staffing(coordinator, 'Cook')).toHaveText(['Cook', '2', '0', '0', '2']);

    await searchCooks(coordinator);
    for (const uid of [cookA, cookB, cookC]) await expect(row(coordinator, uid)).toBeVisible();
    for (const uid of [private3a, paused]) await expect(row(coordinator, uid)).toHaveCount(0);
    // Self-reported fields only: never the private notes, email or account details.
    const resultsText = await coordinator.locator('[data-finder-results]').innerText();
    expect(resultsText).not.toContain('private notes');
    expect(resultsText).not.toContain('@example.com');

    await row(coordinator, cookA).locator('input[data-finder-select]').check();
    await row(coordinator, cookB).locator('input[data-finder-select]').check();
    await coordinator.locator('[data-finder-role]').selectOption('cook');
    await coordinator.locator('[data-finder-message]').fill('We could use your help on the grill.');
    await coordinator.locator('[data-finder-preview]').click();
    await expect(coordinator.locator('[data-finder-preview-text]')).toContainText('An invitation does not sign anyone up or hold a place.');
    await expect(coordinator.locator('[data-finder-preview-text]')).toContainText('Suggested role: Cook');
    await coordinator.locator('[data-finder-send]').click();
    await expect(coordinator.locator('[data-finder-send-result="invited"]')).toHaveCount(2, { timeout: 15_000 });
    await expect(staffing(coordinator, 'Cook')).toHaveText(['Cook', '2', '0', '2', '2']);
    // Capacity is unchanged: invitations hold nothing.
    expect(await getDocument(`volunteerOpportunities/${friday}`)).toMatchObject({ confirmedCount: 0, status: 'open' });
    expect(await getDocument(`volunteerInvitations/${friday}__${cookA}`)).toMatchObject({ status: 'pending', roleId: 'cook', invitedByUid: coordUid });

    // The first cook sees the invitation in My 1907 and signs up through the usual confirmation.
    const a = await newPage(browser);
    await a.goto('/account/');
    await waitForSession(a);
    await signInHere(a, `inv-a-${run}@example.com`, 'Fictional Alex Cook');
    await expect(a.locator('[data-my1907-invitations-status]')).toHaveText('1 pending', { timeout: 20_000 });
    await a.locator('[data-my1907-invitations] a').click();
    await expect(a.locator(`[data-invitations-pending] [data-invitation="${friday}"]`)).toContainText('We could use your help on the grill.');
    await a.locator(`[data-invitation-review="${friday}"]`).click();
    await expect(a.locator('[data-opp-role-note]')).toContainText('Your invitation suggested Cook', { timeout: 20_000 });
    await expect(a.locator('[data-opp-role-option="cook"]')).toBeChecked();
    await a.locator('[data-opp-volunteer]').click();
    await expect(a.locator('[data-opp-reg-message]')).toContainText("You're signed up as Cook", { timeout: 15_000 });
    expect(await getDocument(`volunteerInvitations/${friday}__${cookA}`)).toMatchObject({ status: 'registered', version: 2 });
    expect(await getDocument(`volunteerOpportunities/${friday}`)).toMatchObject({ confirmedCount: 1, roleConfirmed: { cook: 1 } });

    // The second cook declines; nothing else is recorded.
    const b = await newPage(browser);
    await b.goto('/account/invitations/');
    await waitForSession(b);
    await signInHere(b, `inv-b-${run}@example.com`, 'Fictional Blair Cook');
    await b.locator(`[data-invitation-decline="${friday}"]`).click();
    await expect(b.locator(`[data-invitations-history] [data-invitation="${friday}"]`)).toHaveAttribute('data-invitation-status', 'declined', { timeout: 15_000 });
    expect(await getDocument(`volunteerInvitations/${friday}__${cookB}`)).toMatchObject({ status: 'declined' });
    expect(await getDocument(`volunteerOpportunities/${friday}/registrations/${cookB}`)).toBeNull();

    // The organizer view is accurate, with staffing kept apart from invitations.
    await openFinder(coordinator, friday);
    await expect(coordinator.locator(`[data-finder-invitation="${cookA}"]`)).toHaveAttribute('data-finder-invitation-status', 'registered');
    await expect(coordinator.locator(`[data-finder-invitation="${cookB}"]`)).toHaveAttribute('data-finder-invitation-status', 'declined');
    await expect(staffing(coordinator, 'Cook')).toHaveText(['Cook', '2', '1', '0', '1']);

    // A member who withdraws disappears from search at once.
    const c = await newPage(browser);
    await c.goto('/account/');
    await waitForSession(c);
    await signInHere(c, `inv-c-${run}@example.com`, 'Fictional Casey Cook');
    await c.evaluate(async (owner) => {
      const api = window.__1907TestAuth!;
      const record = await api.getVolunteerSkills!(owner);
      await api.withdrawVolunteerSkills!(owner, record!.profile.profileId);
    }, cookC);
    expect(await getDocument(`volunteerDiscovery/${cookC}`)).toBeNull();
    await searchCooks(coordinator);
    await expect(row(coordinator, cookC)).toHaveCount(0);
    await expect(row(coordinator, cookA)).toBeVisible();

    // Revoking access ends search: the next attempt is refused and everything found is cleared.
    await seedGrant(coordUid, { status: 'revoked', revokedAt: stamp(), version: 2 });
    await coordinator.locator('[data-finder-search]').click();
    await expect(coordinator.locator('[data-finder-step="denied"]')).toBeVisible({ timeout: 15_000 });
    await expect(coordinator.locator('[data-finder-row]')).toHaveCount(0);
    await openFinder(coordinator, friday).catch(() => undefined);
    await expect(coordinator.locator('[data-finder-step="denied"]')).toBeVisible({ timeout: 15_000 });
    await coordinator.goto(`/volunteer/opportunity/?id=${friday}`);
    await expect(coordinator.locator('[data-opp-title]')).toBeVisible({ timeout: 20_000 });
    await expect(coordinator.locator('[data-opp-find]')).toBeHidden();

    // The unrelated Saturday shift is untouched.
    expect(await getDocument(`volunteerOpportunities/${saturday}`)).toMatchObject({ confirmedCount: 0, status: 'open' });
    expect(await getDocument(`volunteerInvitations/${saturday}__${cookA}`)).toBeNull();

    for (const page of [setup, coordinator, a, b, c]) await page.context().close();
  });

  test('permission loss during a search, and an account switch, clear the page; members without access are refused', async ({ browser }) => {
    test.setTimeout(180_000);
    const run = Date.now();
    const friday = `inv-lifecycle-${run}`;
    await seedShift(friday, `Lifecycle Kitchen ${run}`, '2027-04-16');
    const setup = await newPage(browser);
    const cook = await member(setup, `inv-l-${run}@example.com`, 'Fictional Lee Cook', { level: 'some', sharing: { lodge: true, community: false }, agree: true });
    await setup.context().close();

    const page = await newPage(browser);
    await page.goto(`/account/find-volunteers/?id=${friday}`);
    await waitForSession(page);
    const coordUid = await signInHere(page, `inv-lc-${run}@example.com`, 'Fictional Lifecycle Coordinator');
    await expect(page.locator('[data-finder-step="denied"]')).toBeVisible({ timeout: 20_000 });
    await seedGrant(coordUid);
    await openFinder(page, friday);
    await searchCooks(page);
    await expect(row(page, cook)).toBeVisible();

    // Access is revoked while a search is in flight: its answer never reaches the page.
    await page.evaluate(() => window.__1907TestAuth!.armVolunteerInvitationFaultForTests!({ operation: 'search', mode: 'pause' }));
    await page.locator('[data-finder-search]').click();
    await page.waitForFunction(() => window.__1907TestAuth!.volunteerInvitationPausedForTests!(), undefined, { timeout: 15_000 });
    await seedGrant(coordUid, { status: 'revoked', revokedAt: stamp(), version: 2 });
    await page.evaluate(() => window.__1907TestAuth!.releaseVolunteerInvitationPauseForTests!());
    await expect(page.locator('[data-finder-step="denied"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-finder-row]')).toHaveCount(0);

    // Restored access, then an account switch: the earlier account's results disappear at once.
    await seedGrant(coordUid, { version: 3 });
    await openFinder(page, friday);
    await searchCooks(page);
    await expect(row(page, cook)).toBeVisible();
    await signOut(page);
    await expect(page.locator('[data-finder-row]')).toHaveCount(0);
    await expect(page.locator('[data-finder-step="signed-out"]')).toBeVisible();
    await signInHere(page, `inv-l-${run}@example.com`, 'Fictional Lee Cook');
    await expect(page.locator('[data-finder-step="denied"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-finder-row]')).toHaveCount(0);
    // The member has no invitations, so My 1907 shows no invitation line.
    await page.goto('/account/');
    await expect(page.locator('[data-my1907-skills]')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-my1907-invitations]')).toBeHidden();
    await page.context().close();
  });

  test('an answer stays "Accepted" through cancellation and sign-up again while staffing follows sign-ups; moving the sponsor moves nothing', async ({ browser }) => {
    test.setTimeout(240_000);
    const run = Date.now();
    const friday = `inv-answer-${run}`;
    await seedShift(friday, `Answer Kitchen ${run}`, '2027-05-14');
    const setup = await newPage(browser);
    const cook = await member(setup, `inv-r-${run}@example.com`, 'Fictional Robin Cook', { level: 'some', sharing: { lodge: true, community: false }, agree: true });
    await setup.context().close();

    const coordinator = await newPage(browser);
    await coordinator.goto('/account/');
    await waitForSession(coordinator);
    const coordUid = await signInHere(coordinator, `inv-rc-${run}@example.com`, 'Fictional Answer Coordinator');
    await seedGrant(coordUid);
    await openFinder(coordinator, friday);
    await searchCooks(coordinator);
    await row(coordinator, cook).locator('input[data-finder-select]').check();
    await coordinator.locator('[data-finder-role]').selectOption('cook');
    await coordinator.locator('[data-finder-preview]').click();
    await coordinator.locator('[data-finder-send]').click();
    await expect(coordinator.locator('[data-finder-send-result="invited"]')).toHaveCount(1, { timeout: 15_000 });

    // The member accepts by signing up, then cancels through the usual cancellation.
    const memberPage = await newPage(browser);
    await memberPage.goto('/account/');
    await waitForSession(memberPage);
    await signInHere(memberPage, `inv-r-${run}@example.com`, 'Fictional Robin Cook');
    await memberPage.goto(`/volunteer/opportunity/?id=${friday}&role=cook`);
    await expect(memberPage.locator('[data-opp-role-option="cook"]')).toBeChecked({ timeout: 20_000 });
    await memberPage.locator('[data-opp-volunteer]').click();
    await expect(memberPage.locator('[data-opp-reg-message]')).toContainText("You're signed up as Cook", { timeout: 15_000 });
    await memberPage.locator('[data-opp-cancel-registration]').click();
    await expect(memberPage.locator('[data-opp-reg-message]')).toContainText('cancelled', { timeout: 15_000 });
    expect(await getDocument(`volunteerOpportunities/${friday}/registrations/${cook}`)).toMatchObject({ status: 'cancelled' });
    expect(await getDocument(`volunteerInvitations/${friday}__${cook}`)).toMatchObject({ status: 'registered', version: 2 });

    // The organizer sees the answer as history, and staffing from the registrations: nobody confirmed, nothing pending.
    await openFinder(coordinator, friday);
    const sent = coordinator.locator(`[data-finder-invitation="${cook}"]`);
    await expect(sent).toHaveAttribute('data-finder-invitation-status', 'registered');
    await expect(sent).toContainText('Accepted');
    await expect(coordinator.locator('[data-finder-outcome-note]')).toContainText('current sign-ups are the Confirmed numbers');
    await expect(staffing(coordinator, 'Cook')).toHaveText(['Cook', '2', '0', '0', '2']);

    // The member's history says the same, and points to current sign-ups.
    await memberPage.goto('/account/invitations/');
    const mine = memberPage.locator(`[data-invitations-history] [data-invitation="${friday}"]`);
    await expect(mine).toHaveAttribute('data-invitation-status', 'registered', { timeout: 20_000 });
    await expect(mine).toContainText('Accepted');
    await expect(memberPage.locator('[data-invitations-outcome-note]')).toContainText('not whether you are signed up now');

    // Signing up again counts once more in staffing; the answer is unchanged.
    await memberPage.goto(`/volunteer/opportunity/?id=${friday}`);
    await memberPage.locator('[data-opp-role-option="cook"]').check({ timeout: 20_000 });
    await memberPage.locator('[data-opp-volunteer]').click();
    await expect(memberPage.locator('[data-opp-reg-message]')).toContainText("You're signed up as Cook", { timeout: 15_000 });
    expect(await getDocument(`volunteerInvitations/${friday}__${cook}`)).toMatchObject({ status: 'registered', version: 2 });
    await openFinder(coordinator, friday);
    await expect(staffing(coordinator, 'Cook')).toHaveText(['Cook', '2', '1', '0', '1']);

    // An organizer moves the date to another sponsor, warned what happens to its invitations.
    const organizer = await newPage(browser);
    organizer.on('dialog', (dialog) => void dialog.accept());
    await organizer.goto('/account/');
    await waitForSession(organizer);
    const organizerUid = await signInHere(organizer, `inv-ro-${run}@example.com`, 'Fictional Answer Organizer');
    const roleSet = await fetch(`${documentUrl(`users/${organizerUid}`)}?updateMask.fieldPaths=role&updateMask.fieldPaths=updatedAt`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { role: { stringValue: 'volunteer-organizer' }, updatedAt: stamp() } }),
    });
    expect(roleSet.ok).toBe(true);
    await organizer.evaluate(async () => {
      await window.__1907TestAuth?.refreshAuthProfile();
    });
    await organizer.waitForFunction(() => window.__1907AuthSession?.role === 'volunteer-organizer', undefined, { timeout: 15_000 });
    await organizer.goto('/admin/volunteers/');
    await expect(organizer.locator('#volunteer-admin-status')).toContainText('Ready', { timeout: 15_000 });
    await organizer.locator(`[data-opportunity-id="${friday}"]`).click();
    await expect(organizer.locator('#vo-id')).toHaveValue(friday, { timeout: 15_000 });
    await expect(organizer.locator('#vo-groupId')).toHaveValue(KITCHEN);
    await expect(organizer.locator('[data-vo-sponsor-change]')).toBeHidden();
    await organizer.locator('#vo-groupId').selectOption('activities');
    await expect(organizer.locator('[data-vo-sponsor-change]')).toContainText('the earlier group loses access to them');
    await organizer.locator('#vo-save').click();
    await expect(organizer.locator('#volunteer-admin-status')).toContainText('Saved changes', { timeout: 15_000 });
    expect(await getDocument(`volunteerOpportunities/${friday}`)).toMatchObject({ groupId: 'activities', confirmedCount: 1, roleConfirmed: { cook: 1 } });
    await expect(organizer.locator('[data-vo-sponsor-change]')).toBeHidden();

    // Nothing moved: the invitation keeps its group and answer, the sign-up stands, and the member still sees it.
    expect(await getDocument(`volunteerInvitations/${friday}__${cook}`)).toMatchObject({ groupId: KITCHEN, status: 'registered', version: 2 });
    expect(await getDocument(`volunteerOpportunities/${friday}/registrations/${cook}`)).toMatchObject({ status: 'confirmed', roleId: 'cook' });
    await memberPage.goto('/account/invitations/');
    await expect(memberPage.locator(`[data-invitations-history] [data-invitation="${friday}"]`)).toContainText('Accepted', { timeout: 20_000 });

    for (const page of [coordinator, memberPage, organizer]) await page.context().close();
  });
});
