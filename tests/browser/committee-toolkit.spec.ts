import { expect, test, type Page } from '@playwright/test';

const GUIDE = '/learn/committee-startup-guide/';
const AUTHORITY = '/learn/committee-authority/';
const LIBRARY = '/learn/committee-templates/';
const PRINT_ALL = '/learn/committee-templates/print/';

const templates = [
  ['committee-charter', 'Committee charter'],
  ['startup-checklist', 'Startup checklist'],
  ['initial-meeting-agenda', 'Initial meeting agenda'],
  ['recurring-meeting-agenda', 'Recurring meeting agenda'],
  ['meeting-notes', 'Meeting notes'],
  ['annual-operating-plan', 'Annual operating plan'],
  ['project-proposal', 'Project proposal'],
  ['action-item-register', 'Action item register'],
  ['monthly-committee-report', 'Monthly committee report'],
  ['written-new-business', 'Written New Business'],
  ['leadership-handoff', 'Leadership handoff'],
] as const;

const committees = [
  'membership',
  'application-review',
  'financial-review',
  'moose-charities',
  'activities',
  'heart-of-the-community',
  'communications',
  'moose-legion',
  'loss-prevention',
  'government-relations',
  'ritual',
];

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe('committee template library', () => {
  test('lists all eleven templates with editable downloads, without an account', async ({ page }) => {
    await page.goto(LIBRARY);
    await expect(page.getByRole('heading', { level: 1, name: 'Committee templates' })).toBeVisible();
    const cards = page.locator('[data-template-card]');
    await expect(cards).toHaveCount(11);
    for (const [slug, title] of templates) {
      const card = page.locator(`[data-template-card="${slug}"]`);
      await expect(card.getByRole('link', { name: title, exact: true })).toHaveAttribute('href', `${LIBRARY}${slug}/`);
      await expect(card.locator('[data-template-download="rtf"]')).toHaveAttribute('download', `${slug}.rtf`);
      await expect(card.locator('[data-template-download="txt"]')).toHaveAttribute('download', `${slug}.txt`);
      await expect(card.getByRole('link', { name: `Word (.rtf) for ${title}`, exact: true })).toBeVisible();
      await expect(card.getByRole('link', { name: `Plain text (.txt) for ${title}`, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('link', { name: 'Print all eleven templates' })).toHaveAttribute('href', PRINT_ALL);
    await expect(page.locator('[data-account-required], [data-sign-in-required]')).toHaveCount(0);
  });

  test('every download is served as an editable document', async ({ page }) => {
    for (const [slug, title] of templates) {
      const rtf = await page.request.get(`${LIBRARY}files/${slug}.rtf`);
      expect(rtf.status(), slug).toBe(200);
      expect(rtf.headers()['content-type']).toMatch(/rtf/);
      const rtfBody = await rtf.text();
      expect(rtfBody.startsWith('{\\rtf1')).toBe(true);
      expect(rtfBody).toContain('Recommended template from 1907.fyi');

      const txt = await page.request.get(`${LIBRARY}files/${slug}.txt`);
      expect(txt.status(), slug).toBe(200);
      expect(txt.headers()['content-type']).toMatch(/text\/plain/);
      const txtBody = await txt.text();
      expect(txtBody.startsWith(title.toUpperCase())).toBe(true);
      expect(txtBody).toContain('not a Moose International form');
    }
  });

  for (const width of [390, 1440]) {
    test(`a template page fits a ${width}px viewport in both themes`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(`${LIBRARY}annual-operating-plan/`);
        await expect(page.getByRole('heading', { level: 1, name: 'Annual operating plan' })).toBeVisible();
        await expect(page.locator('[data-template-notice]')).toContainText('not a Moose International form');
        await expect(page.locator('[data-template-download="rtf"]')).toBeVisible();
        await expect(page.locator('[data-template-table]').first()).toBeAttached();
        await expectNoHorizontalOverflow(page);
        const button = page.locator('[data-template-download="rtf"]');
        const colors = await button.evaluate((el) => ({ fg: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }));
        expect(colors.fg).not.toBe(colors.bg);
      }
    });
  }

  test('wide blank tables scroll inside a labeled region on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${LIBRARY}action-item-register/`);
    const region = page.getByRole('region', { name: 'Action items (blank table to fill in)' });
    await expect(region).toBeVisible();
    await expect(region).toHaveAttribute('tabindex', '0');
    await expect(region.locator('tbody tr')).toHaveCount(12);
    await expect(region.locator('thead th')).toHaveText(['No.', 'Action', 'Owner', 'Opened', 'Due', 'Status']);
  });

  test('templates that could attract confidential material say what to leave out', async ({ page }) => {
    for (const slug of ['meeting-notes', 'monthly-committee-report', 'leadership-handoff']) {
      await page.goto(`${LIBRARY}${slug}/`);
      await expect(page.locator('[data-template-records]')).toContainText('Application Review');
      await expect(page.locator('[data-template-records]')).toContainText('not official minutes');
    }
    await page.goto(`${LIBRARY}committee-charter/`);
    await expect(page.locator('[data-template-records]')).toHaveCount(0);
  });

  test('a template prints without site chrome or download buttons', async ({ page }) => {
    await page.goto(`${LIBRARY}committee-charter/`);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('[data-article-title]')).toHaveText('Committee charter');
    await expect(page.locator('header.sticky')).toBeHidden();
    await expect(page.locator('footer')).toBeHidden();
    await expect(page.locator('[data-template-downloads]')).toBeHidden();
    await expect(page.locator('[data-template-notice]')).toBeVisible();
    await expect(page.locator('[data-template-document] .template-lines').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Authority' })).toBeVisible();
  });

  test('print-all starts each template on a new page', async ({ page }) => {
    await page.goto(PRINT_ALL);
    const sections = page.locator('[data-template-print-all] .template-print-page');
    await expect(sections).toHaveCount(11);
    await page.emulateMedia({ media: 'print' });
    const breaks = await sections.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).breakBefore));
    expect(breaks[0]).not.toBe('page');
    expect(breaks.slice(1).every((value) => value === 'page')).toBe(true);
  });
});

test.describe('committee startup guide', () => {
  test('walks through ten steps and gives labeled examples for all eleven committees', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(GUIDE);
    await expect(page.getByRole('heading', { level: 1, name: 'Committee Startup Guide' })).toBeVisible();
    for (const step of ['1. Understand the purpose and responsibilities', '6. Hold the first meeting', '10. Measure progress']) {
      await expect(page.getByRole('heading', { level: 2, name: step })).toBeVisible();
    }
    const examples = page.locator('[data-committee-example]');
    await expect(examples).toHaveCount(11);
    for (const id of committees) {
      const example = page.locator(`[data-committee-example="${id}"]`);
      await expect(example).toHaveAttribute('id', `example-${id}`);
      await expect(example).toHaveJSProperty('open', false);
      await example.locator('summary').click();
      await expect(example).toHaveJSProperty('open', true);
      await expect(example.locator('[data-statement]').first()).toBeVisible();
      await expect(example.locator(`[data-committee-startup="${id}"] li`).first()).toBeVisible();
      await expect(example.getByText('Suggested practice', { exact: true })).toBeVisible();
      await expect(example.locator(`a[href="/get-involved/committees/${id}/"]`)).toBeVisible();
    }
    await expect(examples.locator('xpath=ancestor::*[contains(@class, "prose")]')).toHaveCount(0);
    await expect(page.locator('article')).toContainText('A proposal becomes a lodge committee only when the lodge establishes it.');
    await expect(page.locator('article')).not.toContainText('has not established');
    await expect(page.locator('article')).not.toContainText('This site has not verified');
    await expect(page.locator('#sources')).toContainText('Administrator’s Manual');
    await expectNoHorizontalOverflow(page);
  });

  test('opens with who it is for, a source key and links to all ten steps and their templates', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(GUIDE);
    const intro = page.locator('[data-startup-intro]');
    await expect(intro.getByRole('heading', { level: 2, name: 'Start here' })).toBeVisible();
    const key = page.locator('[data-source-key]');
    await expect(key.getByRole('heading', { name: 'How to read this guide' })).toBeVisible();
    for (const label of ['General Laws.', 'Official guidance (Handbook).', 'Official guidance (Administrator’s Manual).', 'Suggested practice.']) {
      await expect(key.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(key).toContainText('existing');
    const startTop = await intro.evaluate((el) => el.getBoundingClientRect().top);
    const keyTop = await key.evaluate((el) => el.getBoundingClientRect().top);
    expect(startTop).toBeLessThan(keyTop);

    const steps = page.locator('[data-startup-step]');
    await expect(steps).toHaveCount(10);
    const step7 = steps.nth(6);
    await expect(step7.getByRole('link', { name: /Write an initial operating plan/ })).toHaveAttribute('href', '#7-write-an-initial-operating-plan');
    await expect(step7.locator(`a[href="${LIBRARY}annual-operating-plan/"]`)).toBeVisible();
    await step7.getByRole('link', { name: /Write an initial operating plan/ }).click();
    await expect(page.locator('[id="7-write-an-initial-operating-plan"]')).toBeInViewport();
    const action = page.locator('h2[id="7-write-an-initial-operating-plan"] ~ p.step-action').first();
    await expect(action).toContainText('Annual Operating Plan template');
    await expect(action).toContainText('no separate initial-plan template');

    const tags = page.locator('article .source-tag');
    expect(await tags.count()).toBeGreaterThanOrEqual(25);
    await expect(page.getByRole('heading', { level: 3, name: 'A proposed Kitchen Committee' })).toBeVisible();
    await expect(page.locator('article')).toContainText('It is a local proposal, not one of the eleven standing committees');
    const proposal = page.locator('article p').filter({ hasText: 'The proposed Kitchen Committee aims to support kitchen operations' });
    await expect(proposal).toHaveCount(1);
    await expect(proposal.locator('.source-tag')).toHaveText('Proposed initiative.');
    await expect(key.getByText('Proposed initiative.', { exact: true })).toBeVisible();
    await expect(page.locator('article')).not.toContainText(/Kitchen Committee (?:is|has been) (?:approved|established|authorized)/);
    await expect(page.locator('article')).not.toContainText('has not been established or approved');
    await expectNoHorizontalOverflow(page);
  });

  test('prints every committee example open', async ({ page }) => {
    await page.goto(GUIDE);
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    const states = await page.locator('[data-committee-example]').evaluateAll((nodes) => nodes.map((node) => (node as HTMLDetailsElement).open));
    expect(states.every(Boolean)).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(page.locator('[data-committee-example="membership"]')).toHaveJSProperty('open', false);
  });

  test('every template links back to its guide step', async ({ page }) => {
    await page.goto(`${LIBRARY}annual-operating-plan/`);
    await page.locator(`main a[href="${GUIDE}#7-write-an-initial-operating-plan"]`).first().click();
    await expect(page.locator('[id="7-write-an-initial-operating-plan"]')).toBeInViewport();
    await page.goto(LIBRARY);
    await expect(page.locator('[data-template-card="annual-operating-plan"] [data-template-steps]')).toContainText('Step 7');
  });

  test('every committee profile links to its own example', async ({ page }) => {
    for (const id of ['activities', 'financial-review', 'ritual']) {
      await page.goto(`/get-involved/committees/${id}/`);
      const link = page.locator('[data-committee-toolkit]').getByRole('link', { name: /Committee Startup Guide/ });
      await expect(link).toHaveAttribute('href', `${GUIDE}#example-${id}`);
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${GUIDE}#example-${id}$`));
      await expect(page.locator(`#example-${id}`)).toHaveJSProperty('open', true);
      await expect(page.locator(`#example-${id}`)).toBeInViewport();
    }
  });

  test('the authority guide covers the six kinds of decisions', async ({ page }) => {
    await page.goto(AUTHORITY);
    await expect(page.getByRole('heading', { level: 1, name: 'What can a committee decide?' })).toBeVisible();
    for (const name of [
      '1. Routine planning',
      '2. Work within responsibilities already authorized',
      '3. Recommendations for the Board of Officers',
      '4. Matters for the membership',
      '5. Money and other obligations',
      '6. Activities that need Moose International',
    ]) {
      await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
    }
    await expect(page.locator('article')).toContainText('Approval is not only about money.');
  });
});

test.describe('committee toolkit navigation', () => {
  test('is reachable from the Learning Center, the directory, the organization chart and the chair article', async ({ page }) => {
    await page.goto('/learn/');
    for (const href of [GUIDE, AUTHORITY, LIBRARY]) await expect(page.locator(`main a[href="${href}"]`).first()).toBeVisible();
    for (const path of ['/get-involved/committees/', '/learn/organization/', '/learn/committee-leadership/']) {
      await page.goto(path);
      await expect(page.locator(`main a[href="${GUIDE}"]`).first()).toBeVisible();
    }
    await page.goto('/meetings/written-new-business/');
    await expect(page.locator(`main a[href="${LIBRARY}written-new-business/"]`)).toBeVisible();
  });

  test('the organizer dashboard and organization admin link to the toolkit without reading data', async ({ page }) => {
    await page.goto('/volunteer/dashboard/');
    const dashboard = page.locator('[data-committee-toolkit-links]');
    await expect(dashboard).toBeVisible();
    await expect(dashboard.getByRole('link', { name: 'Committee templates' })).toHaveAttribute('href', LIBRARY);

    await page.goto('/admin/organization/');
    const admin = page.locator('[data-committee-toolkit-links]');
    await expect(admin.locator(`a[href="${GUIDE}"]`)).toHaveCount(1);
    await expect(admin.locator(`a[href="${LIBRARY}"]`)).toHaveCount(1);
  });
});

test.describe('committee templates without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the template and its downloads still render', async ({ page }) => {
    await page.goto(`${LIBRARY}project-proposal/`);
    await expect(page.getByRole('heading', { level: 2, name: 'Approvals needed' })).toBeVisible();
    await expect(page.locator('[data-template-checklist] li')).toHaveCount(10);
    await expect(page.locator('[data-template-checklist]')).toContainText('Membership approval at a special meeting');
    await expect(page.locator('[data-template-checklist]')).toContainText('Chief Compliance Officer dispensation');
    await expect(page.locator('[data-template-download="rtf"]')).toHaveAttribute('href', `${LIBRARY}files/project-proposal.rtf`);
  });

  test('the startup guide steps, source key and examples are usable', async ({ page }) => {
    await page.goto(GUIDE);
    await expect(page.locator('[data-startup-step]')).toHaveCount(10);
    await expect(page.locator('[data-source-key]')).toBeVisible();
    const example = page.locator('[data-committee-example="activities"]');
    await example.locator('summary').click();
    await expect(example.locator('[data-statement]').first()).toBeVisible();
  });
});
