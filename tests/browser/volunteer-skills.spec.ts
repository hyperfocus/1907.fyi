import { expect, test, type Browser, type Page } from '@playwright/test';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

/**
 * Milestone 3A: the Volunteer Skills Registry with fictional emulator accounts only. Database outcomes
 * are read over the emulator's REST API with owner access; the page is driven as a member would.
 */

const PROJECT_ID = BROWSER_EMULATOR_PROJECT_ID;
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';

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

const profilePath = (uid: string) => `users/${uid}/volunteerSkills/profile`;
const contactPath = (uid: string) => `users/${uid}/volunteerSkills/contact`;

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
  await page.waitForFunction(() => window.__1907AuthSession?.status === 'ready' && window.__1907AuthSession.signedIn);
  return page.evaluate(() => window.__1907TestAuth!.getAuthSession().user!.uid);
}

async function signOut(page: Page) {
  await page.evaluate(async () => {
    await window.__1907TestAuth!.signOutCurrentUser();
  });
}

/** Opens the skills page signed in as a fictional member; returns the member's uid. */
async function openSkillsAs(page: Page, email: string, name: string): Promise<string> {
  await page.goto('/account/skills/');
  await waitForSession(page);
  const uid = await signInHere(page, email, name);
  await expect(page.locator('[data-skills-step="ready"]')).toBeVisible({ timeout: 15_000 });
  return uid;
}

const status = (page: Page) => page.locator('[data-skills-status]');

async function chooseSkill(page: Page, category: string, skill: string, level?: string) {
  const section = page.locator(`[data-skills-category="${category}"]`);
  if (!(await section.evaluate((node) => (node as HTMLDetailsElement).open))) await section.locator('summary').click();
  await page.locator(`#skill-${skill}`).check();
  if (level) await page.locator(`[data-skills-level="${skill}"]`).selectOption(level);
}

async function openSection(page: Page, name: string) {
  const section = page.locator(`[data-skills-section="${name}"]`);
  if (!(await section.evaluate((node) => (node as HTMLDetailsElement).open))) await section.locator('summary').click();
}

/** The acceptance member's basic profile: carpentry, maintenance and cooking on weekends, by email. */
async function fillAcceptanceProfile(page: Page) {
  await chooseSkill(page, 'building', 'carpentry', 'experienced');
  await chooseSkill(page, 'building', 'general-repairs', 'some');
  await chooseSkill(page, 'kitchen', 'cooking');
  await openSection(page, 'experience');
  await page.locator('#skills-experience').fill('Framed and finished two sheds; cook for family gatherings of about 30.');
  await openSection(page, 'preferences');
  await page.locator('input[name="activity"][value="building"]').check();
  await page.locator('input[name="activity"][value="kitchen"]').check();
  await page.locator('input[name="serviceScope"][value="lodge"]').check();
  await page.locator('input[name="commitment"][value="one-time"]').check();
  await page.locator('input[name="commitment"][value="occasional"]').check();
  await openSection(page, 'availability');
  await page.locator('input[name="availability"][value="weekend-mornings"]').check();
  await page.locator('input[name="availability"][value="weekend-afternoons"]').check();
  await page.locator('#skills-contact-email').check();
  await page.locator('#skills-preferred').selectOption('email');
}

async function saveAndExpect(page: Page, text: string) {
  await page.locator('[data-skills-save]').click();
  await expect(status(page)).toContainText(text, { timeout: 15_000 });
}

async function createProfile(page: Page) {
  await fillAcceptanceProfile(page);
  await page.locator('#skills-consent').check();
  await saveAndExpect(page, 'Saved. Your skills profile is active');
}

async function arm(page: Page, fault: { operation: 'load' | 'save' | 'status' | 'withdraw'; mode: 'before-write' | 'after-write' | 'pause'; reconcile?: 'fail' }) {
  await page.evaluate((value) => window.__1907TestAuth!.armVolunteerSkillsFaultForTests!(value), fault);
}

async function waitPaused(page: Page) {
  await page.waitForFunction(() => window.__1907TestAuth!.volunteerSkillsPausedForTests!(), undefined, { timeout: 15_000 });
}

async function releasePause(page: Page) {
  await page.evaluate(() => window.__1907TestAuth!.releaseVolunteerSkillsPauseForTests!());
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

/** An organizer in its own context creates an open opportunity; the member then signs up. */
async function createOpportunity(browser: Browser, stamp: number): Promise<string> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/account/');
  await waitForSession(page);
  const uid = await signInHere(page, `skills-organizer-${stamp}@example.com`, 'Skills Organizer');
  await setRole(uid, 'volunteer-organizer');
  await page.evaluate(async () => {
    await window.__1907TestAuth!.refreshAuthProfile();
  });
  await page.waitForFunction(() => window.__1907AuthSession?.role === 'volunteer-organizer', undefined, { timeout: 15_000 });
  const id = await page.evaluate(async (title) => {
    const api = window.__1907TestAuth!;
    const created = await api.createVolunteerOpportunity!(
      {
        title,
        description: 'Fictional example used to test the skills registry.',
        kind: 'preparation',
        origin: 'independent',
        startDate: '2027-11-06',
        endDate: null,
        timeKnown: false,
        startTime: null,
        endTime: null,
        location: null,
        timezone: 'America/New_York',
        skills: null,
        volunteersRequested: 2,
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
        roles: [{ name: 'Helper', capacity: 2 }],
      },
      api.getAuthSession().user!.uid,
    );
    return created.id;
  }, `Skills registry workday ${stamp}`);
  await context.close();
  return id;
}

test.describe('volunteer skills registry', () => {
  test.beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error('Browser tests require Auth and Firestore emulator hosts.');
    }
    expect(process.env.PUBLIC_FIREBASE_PROJECT_ID).toBe(BROWSER_EMULATOR_PROJECT_ID);
  });

  test('Share Your Skills appears on Get Involved, the volunteer board and My 1907, and is never required', async ({ page }) => {
    const invitation = "Have a skill or experience you'd be willing to share? Let us know how you might be able to help.";
    await page.goto('/get-involved/');
    const getInvolved = page.locator('#main [data-share-skills-entry]');
    await expect(getInvolved).toContainText('Share Your Skills');
    await expect(getInvolved).toContainText(invitation);
    await expect(getInvolved.locator('a[href="/account/skills/"]')).toBeVisible();

    await page.goto('/volunteer/');
    await expect(page.locator('[data-volunteer-subnav] a[href="/account/skills/"]')).toHaveText('Share Your Skills');
    await expect(page.locator('[data-volunteer-subnav] [data-share-skills-entry]')).toContainText(invitation);

    const stamp = Date.now();
    await page.goto('/account/');
    await waitForSession(page);
    await signInHere(page, `skills-entry-${stamp}@example.com`, 'Fictional Entry');
    await expect(page.locator('[data-my1907-member-actions] a[href="/account/skills/"]')).toHaveText('Share Your Skills');
    await expect(page.locator('[data-my1907-skills-status]')).toHaveText('Not participating', { timeout: 15_000 });
    await expect(page.locator('[data-my1907-skills-action]')).toHaveText('Create a profile');
    // Quick access stays right under the greeting.
    const tops = await page.evaluate(() =>
      ['[data-my1907-actions]', '#my1907-commitments-title'].map((selector) => document.querySelector(selector)!.getBoundingClientRect().top),
    );
    expect(tops[0]).toBeLessThan(tops[1]!);

    await page.locator('[data-my1907-skills-action]').click();
    await expect(page).toHaveURL(/\/account\/skills\/$/);
    await expect(page.locator('#main')).toContainText(invitation);
    await expect(page.locator('[data-skills-step="ready"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-skills-consent-block]')).toBeVisible();
    await expect(page.locator('#skills-consent')).not.toBeChecked();
    await expect(page.locator('[data-skills-participation]')).toBeHidden();
  });

  test('acceptance: create, reopen, update contact, pause, resume and withdraw, privately', async ({ page, browser }) => {
    test.setTimeout(150_000);
    const stamp = Date.now();
    const opportunityId = await createOpportunity(browser, stamp);
    const uid = await openSkillsAs(page, `skills-accept-${stamp}@example.com`, 'Fictional Carpenter');
    await page.evaluate(
      async ({ id, member }) => {
        await window.__1907TestAuth!.registerForOpportunity!(id, member, 'Fictional Carpenter', 'helper');
      },
      { id: opportunityId, member: uid },
    );
    const registrationPath = `volunteerOpportunities/${opportunityId}/registrations/${uid}`;
    const registration = await getDocument(registrationPath);
    expect(registration).toMatchObject({ uid, status: 'confirmed' });

    // Nothing chosen and no agreement: plain-language errors, nothing saved.
    await page.locator('[data-skills-save]').click();
    await expect(page.locator('[data-skills-summary]')).toContainText('Skills: Choose at least one skill');
    await expect(page.locator('[data-skills-summary]')).toContainText('Agreement: Check the box');
    expect(await getDocument(profilePath(uid))).toBeNull();

    await fillAcceptanceProfile(page);
    await expect(page.locator('[data-skills-category="building"] [data-skills-category-count]')).toHaveText('2 chosen');
    await expect(page.locator('[data-skills-regulated]')).toContainText('does not authorize anyone to do regulated work');
    await page.locator('#skills-consent').check();
    await saveAndExpect(page, 'Saved. Your skills profile is active and private to you.');

    const created = await getDocument(profilePath(uid));
    expect(created).toMatchObject({
      uid,
      status: 'active',
      revision: 1,
      consentVersion: 'skills-2026-12-22',
      skills: { carpentry: 'experienced', 'general-repairs': 'some', cooking: 'unstated' },
      activities: expect.arrayContaining(['building', 'kitchen']),
      serviceScope: 'lodge',
      commitments: ['one-time', 'occasional'],
      availability: ['weekend-mornings', 'weekend-afternoons'],
    });
    expect(typeof created?.consentedAt).toBe('string');
    expect(await getDocument(contactPath(uid))).toMatchObject({ email: true, website: false, phone: false, phoneNumber: null, preferredChannel: 'email', revision: 1 });

    // Reopen: saved values return, consent is not asked again, participation is Active.
    await page.reload();
    await expect(page.locator('[data-skills-step="ready"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#skill-carpentry')).toBeChecked();
    await expect(page.locator('[data-skills-level="carpentry"]')).toHaveValue('experienced');
    await expect(page.locator('#skills-experience')).toHaveValue(/Framed and finished/);
    await expect(page.locator('input[name="availability"][value="weekend-mornings"]')).toBeChecked();
    await expect(page.locator('[data-skills-state-label]')).toHaveText('Active');
    await expect(page.locator('[data-skills-consent-block]')).toBeHidden();
    await expect(page.locator('[data-skills-save]')).toHaveText('Save changes');

    // Update contact preferences: add phone and prefer it.
    await page.locator('#skills-contact-phone').check();
    await page.locator('#skills-phone').fill('(360) 555-0187');
    await page.locator('#skills-preferred').selectOption('phone');
    await saveAndExpect(page, 'Saved. Your changes are stored.');
    expect(await getDocument(contactPath(uid))).toMatchObject({ phone: true, phoneNumber: '(360) 555-0187', preferredChannel: 'phone', revision: 2 });
    expect((await getDocument(profilePath(uid)))?.consentedAt).toBe(created?.consentedAt);

    // Another member cannot read the profile or the contact choices.
    const otherContext = await browser.newContext();
    const other = await otherContext.newPage();
    await other.goto('/account/skills/');
    await waitForSession(other);
    await signInHere(other, `skills-other-${stamp}@example.com`, 'Fictional Other');
    const denied = await other.evaluate(async (member) => {
      try {
        await window.__1907TestAuth!.getVolunteerSkills!(member);
        return 'read';
      } catch (error) {
        return String((error as { code?: string }).code ?? error);
      }
    }, uid);
    expect(denied).toContain('permission-denied');
    await expect(other.locator('#skill-carpentry')).not.toBeChecked();
    await otherContext.close();

    // Pause, then resume; My 1907 shows the state.
    await page.locator('[data-skills-pause]').click();
    await expect(status(page)).toContainText('Paused.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toMatchObject({ status: 'paused', revision: 3 });
    await expect(page.locator('[data-skills-state-label]')).toHaveText('Paused');
    await page.goto('/account/');
    await expect(page.locator('[data-my1907-skills-status]')).toHaveText('Paused', { timeout: 15_000 });
    await page.locator('[data-my1907-skills-action]').click();
    await expect(page.locator('[data-skills-resume]')).toBeVisible({ timeout: 15_000 });
    await page.locator('[data-skills-resume]').click();
    await expect(status(page)).toContainText('Resumed.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toMatchObject({ status: 'active', revision: 4 });

    // Withdraw needs confirmation; Keep my profile changes nothing.
    await page.locator('[data-skills-withdraw]').click();
    await expect(page.locator('[data-skills-withdraw-confirm]')).toBeVisible();
    await page.locator('[data-skills-withdraw-no]').click();
    await expect(page.locator('[data-skills-withdraw-confirm]')).toBeHidden();
    expect(await getDocument(profilePath(uid))).not.toBeNull();
    await page.locator('[data-skills-withdraw]').click();
    await page.locator('[data-skills-withdraw-yes]').click();
    await expect(status(page)).toContainText('Withdrawn. Your skills profile and contact choices were deleted.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toBeNull();
    expect(await getDocument(contactPath(uid))).toBeNull();
    await expect(page.locator('#skill-carpentry')).not.toBeChecked();
    await expect(page.locator('#skills-phone')).toHaveValue('');
    await expect(page.locator('[data-skills-consent-block]')).toBeVisible();
    // The volunteer sign-up is untouched.
    expect(await getDocument(registrationPath)).toEqual(registration);
    await page.goto('/account/');
    await expect(page.locator('[data-my1907-skills-status]')).toHaveText('Not participating', { timeout: 15_000 });
  });

  test('saves survive double submits, lost responses and unavailable checks without duplicates', async ({ page }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const uid = await openSkillsAs(page, `skills-faults-${stamp}@example.com`, 'Fictional Faults');
    await fillAcceptanceProfile(page);
    await page.locator('#skills-consent').check();

    // Interrupted before the write: nothing saved, entries kept.
    await arm(page, { operation: 'save', mode: 'before-write' });
    await page.locator('[data-skills-save]').click();
    await expect(status(page)).toContainText('Nothing was saved.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toBeNull();
    await expect(page.locator('#skill-carpentry')).toBeChecked();

    // Written, but the response and the check both lost: unconfirmed, never “Saved”.
    await arm(page, { operation: 'save', mode: 'after-write', reconcile: 'fail' });
    await page.locator('[data-skills-save]').click();
    await expect(status(page)).toContainText('We could not confirm whether your change was saved.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toMatchObject({ revision: 1 });
    await expect(page.locator('#skill-carpentry')).toBeChecked();
    // Retrying the same change finds the earlier write instead of repeating it.
    await saveAndExpect(page, 'Saved. Your skills profile is active');
    expect(await getDocument(profilePath(uid))).toMatchObject({ revision: 1 });

    // Lost response, but the check succeeds: reported as saved once.
    await page.locator('#skills-availability-note').fill('Not in January.');
    await arm(page, { operation: 'save', mode: 'after-write' });
    await saveAndExpect(page, 'Saved. Your changes are stored.');
    expect(await getDocument(profilePath(uid))).toMatchObject({ revision: 2, availabilityNote: 'Not in January.' });

    // Double submit while a save is pending: one write.
    await page.locator('#skills-availability-note').fill('Not in February.');
    await arm(page, { operation: 'save', mode: 'pause' });
    await page.locator('[data-skills-save]').click();
    await waitPaused(page);
    await expect(page.locator('[data-skills-save]')).toBeDisabled();
    await page.locator('[data-skills-save]').click({ force: true });
    await page.locator('form[data-skills-form]').evaluate((form) => (form as HTMLFormElement).requestSubmit());
    await releasePause(page);
    await expect(status(page)).toContainText('Saved. Your changes are stored.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toMatchObject({ revision: 3, availabilityNote: 'Not in February.' });

    // Text that looks like a license number is refused before saving.
    await openSection(page, 'experience');
    await page.locator('#skills-qualifications').fill('Electrician license 4471234');
    await page.locator('[data-skills-save]').click();
    await expect(page.locator('#skills-qualifications-error')).toContainText('may include a license');
    expect(await getDocument(profilePath(uid))).toMatchObject({ revision: 3, qualifications: null });
    // The page says plainly not to enter such numbers, and that the check is limited.
    await expect(page.locator('[data-skills-sensitive-notice]')).toContainText('Do not enter license, certificate');
    await expect(page.locator('[data-skills-sensitive-notice]')).toContainText('cannot recognize every one');
  });

  test('a failed read is never shown as no profile, and Try again recovers', async ({ page }) => {
    const stamp = Date.now();
    const uid = await openSkillsAs(page, `skills-read-${stamp}@example.com`, 'Fictional Reader');
    await createProfile(page);
    await signOut(page);
    await expect(page.locator('[data-skills-step="signed-out"]')).toBeVisible();
    await arm(page, { operation: 'load', mode: 'before-write' });
    await signInHere(page, `skills-read-${stamp}@example.com`, 'Fictional Reader');
    await expect(page.locator('[data-skills-step="error"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-skills-step="ready"]')).toBeHidden();
    await expect(page.locator('[data-skills-consent-block]')).toBeHidden();
    await page.locator('[data-skills-retry]').click();
    await expect(page.locator('[data-skills-step="ready"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#skill-carpentry')).toBeChecked();
    expect(await getDocument(profilePath(uid))).toMatchObject({ revision: 1 });
  });

  test('account switches, sign-out and lost authorization never show or save another account’s profile', async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = Date.now();
    const emailA = `skills-switch-a-${stamp}@example.com`;
    const emailB = `skills-switch-b-${stamp}@example.com`;
    const uidA = await openSkillsAs(page, emailA, 'Fictional Switch A');
    await createProfile(page);

    // A read for A still pending when B signs in: B sees only B's (empty) form.
    await signOut(page);
    await arm(page, { operation: 'load', mode: 'pause' });
    await signInHere(page, emailA, 'Fictional Switch A');
    await waitPaused(page);
    const uidB = await signInHere(page, emailB, 'Fictional Switch B');
    await expect(page.locator('[data-skills-step="ready"]')).toBeVisible({ timeout: 15_000 });
    await releasePause(page);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
    await expect(page.locator('#skill-carpentry')).not.toBeChecked();
    await expect(page.locator('[data-skills-participation]')).toBeHidden();
    await expect(page.locator('[data-skills-email-address]')).toContainText(emailB);

    // A save for B still pending when A signs in: no success for A, and A's form shows A's profile.
    await chooseSkill(page, 'technology', 'photography');
    await page.locator('#skills-consent').check();
    await arm(page, { operation: 'save', mode: 'pause' });
    await page.locator('[data-skills-save]').click();
    await waitPaused(page);
    await signInHere(page, emailA, 'Fictional Switch A');
    await expect(page.locator('#skill-carpentry')).toBeChecked({ timeout: 15_000 });
    await releasePause(page);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
    await expect(status(page)).not.toContainText('Saved');
    await expect(page.locator('#skill-photography')).not.toBeChecked();
    expect(await getDocument(profilePath(uidB))).toBeNull();
    expect(await getDocument(profilePath(uidA))).toMatchObject({ revision: 1 });
    expect(Object.keys((await getDocument(profilePath(uidA)))?.skills as object)).not.toContain('photography');

    // Sign-out during a pending pause: the page clears and nothing reports success.
    await arm(page, { operation: 'status', mode: 'pause' });
    await page.locator('[data-skills-pause]').click();
    await waitPaused(page);
    await signOut(page);
    await expect(page.locator('[data-skills-step="signed-out"]')).toBeVisible();
    await releasePause(page);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
    await expect(status(page)).not.toContainText('Paused.');
    await expect(page.locator('#skill-carpentry')).not.toBeChecked();
    expect(await getDocument(profilePath(uidA))).toMatchObject({ status: 'active', revision: 1 });

    // Lost authorization on the same account clears the page; restoring it loads the profile again.
    await signInHere(page, emailA, 'Fictional Switch A');
    await expect(page.locator('#skill-carpentry')).toBeChecked({ timeout: 15_000 });
    await setRole(uidA, 'not-a-role');
    await page.waitForFunction(() => window.__1907AuthSession?.status === 'error', undefined, { timeout: 15_000 });
    await expect(page.locator('[data-skills-step="ready"]')).toBeHidden();
    await expect(page.locator('#skill-carpentry')).not.toBeChecked();
    await setRole(uidA, 'member');
    await page.evaluate(async () => {
      await window.__1907TestAuth!.refreshAuthProfile();
    });
    await expect(page.locator('#skill-carpentry')).toBeChecked({ timeout: 15_000 });
  });

  test('a change from another window is a conflict that keeps the entries until the saved version is loaded', async ({ browser }) => {
    const stamp = Date.now();
    const context = await browser.newContext();
    const first = await context.newPage();
    const email = `skills-conflict-${stamp}@example.com`;
    const uid = await openSkillsAs(first, email, 'Fictional Conflict');
    await createProfile(first);
    const second = await context.newPage();
    await second.goto('/account/skills/');
    await expect(second.locator('#skill-carpentry')).toBeChecked({ timeout: 15_000 });
    await second.locator('#skills-other').fill('Sign painting');
    await saveAndExpect(second, 'Saved. Your changes are stored.');

    await first.locator('#skills-other').fill('Knife sharpening');
    await first.locator('[data-skills-save]').click();
    await expect(first.locator('[data-skills-conflict]')).toContainText('changed in another window', { timeout: 15_000 });
    await expect(first.locator('#skills-other')).toHaveValue('Knife sharpening');
    expect(await getDocument(profilePath(uid))).toMatchObject({ revision: 2, otherSkills: 'Sign painting' });
    await first.locator('[data-skills-load-saved]').click();
    await expect(first.locator('#skills-other')).toHaveValue('Sign painting', { timeout: 15_000 });
    await expect(first.locator('[data-skills-conflict]')).toBeHidden();
    await context.close();
  });

  test('after withdrawal and re-creation elsewhere, stale saves, pauses and withdrawals leave the new profile alone', async ({ browser }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const context = await browser.newContext();
    const first = await context.newPage();
    const uid = await openSkillsAs(first, `skills-recreate-${stamp}@example.com`, 'Fictional Recreate');
    await createProfile(first);
    const oldId = (await getDocument(profilePath(uid)))?.profileId;
    const staleSave = await context.newPage();
    const staleStatus = await context.newPage();
    for (const page of [staleSave, staleStatus]) {
      await page.goto('/account/skills/');
      await expect(page.locator('#skill-carpentry')).toBeChecked({ timeout: 15_000 });
    }

    // Withdraw and create again in the first window: the new profile is also at revision 1.
    await first.locator('[data-skills-withdraw]').click();
    await first.locator('[data-skills-withdraw-yes]').click();
    await expect(status(first)).toContainText('Withdrawn.', { timeout: 15_000 });
    await chooseSkill(first, 'kitchen', 'baking');
    await first.locator('#skills-other').fill('Second profile');
    await first.locator('#skills-consent').check();
    await saveAndExpect(first, 'Saved. Your skills profile is active');
    const recreated = await getDocument(profilePath(uid));
    expect(recreated).toMatchObject({ revision: 1, otherSkills: 'Second profile', status: 'active' });
    expect(recreated?.profileId).not.toBe(oldId);
    const newId = recreated?.profileId;

    // A window still showing the first profile at revision 1 cannot save over the second.
    await staleSave.locator('#skills-other').fill('Stale edit');
    await staleSave.locator('[data-skills-save]').click();
    await expect(staleSave.locator('[data-skills-conflict]')).toContainText('A different skills profile was saved', { timeout: 15_000 });
    await expect(staleSave.locator('#skills-other')).toHaveValue('Stale edit');
    await expect(staleSave.locator('[data-skills-load-saved]')).toHaveText('Load the saved version');

    // Nor pause it.
    await staleStatus.locator('[data-skills-pause]').click();
    await expect(staleStatus.locator('[data-skills-conflict]')).toContainText('A different skills profile was saved', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toMatchObject({ profileId: newId, revision: 1, status: 'active', otherSkills: 'Second profile' });

    // Nor withdraw it: the page reports the newer profile and shows it.
    await staleStatus.locator('[data-skills-withdraw]').click();
    await staleStatus.locator('[data-skills-withdraw-yes]').click();
    await expect(status(staleStatus)).toContainText('A newer skills profile was saved in another window', { timeout: 15_000 });
    await expect(staleStatus.locator('#skills-other')).toHaveValue('Second profile');
    expect(await getDocument(profilePath(uid))).toMatchObject({ profileId: newId, revision: 1, otherSkills: 'Second profile' });
    expect(await getDocument(contactPath(uid))).toMatchObject({ profileId: newId, revision: 1 });

    // The stale save window loads the saved version and can then edit it normally.
    await staleSave.locator('[data-skills-load-saved]').click();
    await expect(staleSave.locator('#skills-other')).toHaveValue('Second profile', { timeout: 15_000 });
    await staleSave.locator('#skills-other').fill('Second profile, edited');
    await saveAndExpect(staleSave, 'Saved. Your changes are stored.');
    expect(await getDocument(profilePath(uid))).toMatchObject({ profileId: newId, revision: 2, otherSkills: 'Second profile, edited' });
    await context.close();
  });

  test('withdrawn elsewhere: entries are kept and can be saved as a new profile with fresh consent', async ({ browser }) => {
    test.setTimeout(90_000);
    const stamp = Date.now();
    const context = await browser.newContext();
    const editing = await context.newPage();
    const uid = await openSkillsAs(editing, `skills-keep-${stamp}@example.com`, 'Fictional Keep');
    await createProfile(editing);
    const oldId = (await getDocument(profilePath(uid)))?.profileId;
    const other = await context.newPage();
    await other.goto('/account/skills/');
    await expect(other.locator('#skill-carpentry')).toBeChecked({ timeout: 15_000 });
    await other.locator('[data-skills-withdraw]').click();
    await other.locator('[data-skills-withdraw-yes]').click();
    await expect(status(other)).toContainText('Withdrawn.', { timeout: 15_000 });

    await editing.locator('#skills-other').fill('Unsaved work');
    await editing.locator('[data-skills-save]').click();
    await expect(editing.locator('[data-skills-conflict]')).toContainText('withdrawn in another window', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toBeNull();
    await expect(editing.locator('[data-skills-load-saved]')).toHaveText('Keep my entries as a new profile');
    await editing.locator('[data-skills-load-saved]').click();
    await expect(status(editing)).toContainText('Your entries are kept.');
    await expect(editing.locator('#skills-other')).toHaveValue('Unsaved work');
    await expect(editing.locator('#skill-carpentry')).toBeChecked();
    await expect(editing.locator('[data-skills-consent-block]')).toBeVisible();
    await expect(editing.locator('[data-skills-participation]')).toBeHidden();
    await editing.locator('#skills-consent').check();
    await saveAndExpect(editing, 'Saved. Your skills profile is active');
    const saved = await getDocument(profilePath(uid));
    expect(saved).toMatchObject({ revision: 1, otherSkills: 'Unsaved work' });
    expect(saved?.profileId).not.toBe(oldId);
    await context.close();
  });

  test('an unconfirmed withdrawal retried after re-creation, and repeated withdrawals, never delete a newer profile', async ({ browser }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const context = await browser.newContext();
    const first = await context.newPage();
    const uid = await openSkillsAs(first, `skills-ambiguous-${stamp}@example.com`, 'Fictional Ambiguous');
    await createProfile(first);

    // Deleted, but the response and the check are lost.
    await arm(first, { operation: 'withdraw', mode: 'after-write', reconcile: 'fail' });
    await first.locator('[data-skills-withdraw]').click();
    await first.locator('[data-skills-withdraw-yes]').click();
    await expect(status(first)).toContainText('We could not confirm whether your change was saved.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toBeNull();

    // Another window creates a new profile.
    const second = await context.newPage();
    await second.goto('/account/skills/');
    await expect(second.locator('[data-skills-step="ready"]')).toBeVisible({ timeout: 15_000 });
    await chooseSkill(second, 'kitchen', 'baking');
    await second.locator('#skills-other').fill('Created after');
    await second.locator('#skills-consent').check();
    await saveAndExpect(second, 'Saved. Your skills profile is active');
    const created = await getDocument(profilePath(uid));

    // Retrying the first withdrawal leaves the new profile alone and shows it.
    await first.locator('[data-skills-withdraw]').click();
    await first.locator('[data-skills-withdraw-yes]').click();
    await expect(status(first)).toContainText('This profile had already been withdrawn.', { timeout: 15_000 });
    await expect(first.locator('#skills-other')).toHaveValue('Created after');
    expect(await getDocument(profilePath(uid))).toEqual(created);

    // Repeated withdrawal requests: a double submit while pending, then the same request from a stale window.
    const stale = await context.newPage();
    await stale.goto('/account/skills/');
    await expect(stale.locator('#skill-baking')).toBeChecked({ timeout: 15_000 });
    await arm(second, { operation: 'withdraw', mode: 'pause' });
    await second.locator('[data-skills-withdraw]').click();
    await second.locator('[data-skills-withdraw-yes]').click();
    await waitPaused(second);
    await expect(second.locator('[data-skills-withdraw-yes]')).toBeDisabled();
    await second.locator('[data-skills-withdraw-yes]').click({ force: true });
    await releasePause(second);
    await expect(status(second)).toContainText('Withdrawn.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toBeNull();
    await stale.locator('[data-skills-withdraw]').click();
    await stale.locator('[data-skills-withdraw-yes]').click();
    await expect(status(stale)).toContainText('Withdrawn.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toBeNull();
    expect(await getDocument(contactPath(uid))).toBeNull();
    await context.close();
  });

  test('switching accounts during a pending withdrawal never touches or shows the other account’s profile', async ({ page }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const emailA = `skills-wswitch-a-${stamp}@example.com`;
    const emailB = `skills-wswitch-b-${stamp}@example.com`;
    const uidB = await openSkillsAs(page, emailB, 'Fictional Withdraw B');
    await chooseSkill(page, 'technology', 'photography');
    await page.locator('#skills-consent').check();
    await saveAndExpect(page, 'Saved. Your skills profile is active');
    const profileB = await getDocument(profilePath(uidB));

    const uidA = await signInHere(page, emailA, 'Fictional Withdraw A');
    await expect(page.locator('[data-skills-step="ready"]')).toBeVisible({ timeout: 15_000 });
    await createProfile(page);
    const profileA = await getDocument(profilePath(uidA));
    await arm(page, { operation: 'withdraw', mode: 'pause' });
    await page.locator('[data-skills-withdraw]').click();
    await page.locator('[data-skills-withdraw-yes]').click();
    await waitPaused(page);
    await signInHere(page, emailB, 'Fictional Withdraw B');
    await expect(page.locator('#skill-photography')).toBeChecked({ timeout: 15_000 });
    await releasePause(page);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));

    // The request resumed under B's sign-in, so the rules refused it: neither profile changed.
    expect(await getDocument(profilePath(uidA))).toEqual(profileA);
    expect(await getDocument(profilePath(uidB))).toEqual(profileB);
    await expect(status(page)).not.toContainText('Withdrawn');
    await expect(page.locator('#skill-photography')).toBeChecked();
    await expect(page.locator('#skill-carpentry')).not.toBeChecked();
    await expect(page.locator('[data-skills-state-label]')).toHaveText('Active');
    await expect(page.locator('[data-skills-email-address]')).toContainText(emailB);

    // Back as A, the profile is shown and withdrawal works; B's stays.
    await signInHere(page, emailA, 'Fictional Withdraw A');
    await expect(page.locator('#skill-carpentry')).toBeChecked({ timeout: 15_000 });
    await page.locator('[data-skills-withdraw]').click();
    await page.locator('[data-skills-withdraw-yes]').click();
    await expect(status(page)).toContainText('Withdrawn.', { timeout: 15_000 });
    expect(await getDocument(profilePath(uidA))).toBeNull();
    expect(await getDocument(profilePath(uidB))).toEqual(profileB);
  });

  test('works on a phone in light and dark themes and with the keyboard alone', async ({ page }) => {
    test.setTimeout(90_000);
    const stamp = Date.now();
    await page.setViewportSize({ width: 390, height: 844 });
    const uid = await openSkillsAs(page, `skills-mobile-${stamp}@example.com`, 'Fictional Mobile');
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await openSection(page, 'preferences');
      await expectNoHorizontalOverflow(page);
    }

    // Keyboard: open a category, check a skill, agree and save without the mouse.
    const kitchen = page.locator('[data-skills-category="kitchen"] summary');
    await kitchen.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-skills-category="kitchen"]')).toHaveAttribute('open', '');
    await page.keyboard.press('Tab');
    await expect(page.locator('#skill-cooking')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.locator('#skill-cooking')).toBeChecked();
    await expect(page.locator('[data-skills-level="cooking"]')).toBeVisible();
    await page.locator('#skills-consent').focus();
    await page.keyboard.press('Space');
    await page.locator('[data-skills-save]').focus();
    await page.keyboard.press('Enter');
    await expect(status(page)).toContainText('Saved. Your skills profile is active', { timeout: 15_000 });
    expect(await getDocument(profilePath(uid))).toMatchObject({ skills: { cooking: 'unstated' } });

    await page.setViewportSize({ width: 1280, height: 900 });
    await expectNoHorizontalOverflow(page);
    await page.locator('[data-skills-withdraw]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-skills-withdraw-confirm]')).toBeFocused();
  });
});
