import { expect, test, type Page } from '@playwright/test';

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

const pages = [
  '/meetings/written-new-business/',
  '/meetings/general-membership-meetings/',
  '/learn/officer-responsibilities/',
  '/learn/committee-startup-guide/',
  '/learn/committee-authority/',
  '/learn/committee-leadership/',
  '/get-involved/committees/',
  '/resources/',
  '/volunteer/',
  '/learn/understanding-one-moose/',
  '/learn/women-of-the-moose/',
  '/learn/moose-legion-membership/',
  '/learn/higher-degrees-and-recognition/',
  '/learn/lodge-finances/',
  '/learn/understanding-financial-reports/',
  '/learn/financial-review-guide/',
  '/get-involved/local-volunteer-initiatives/',
];

test.describe('editorial and navigation improvements', () => {
  test('article tables and the One Moose diagram stay inside the text column at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    for (const path of [
      '/learn/understanding-one-moose/',
      '/learn/higher-degrees-and-recognition/',
      '/learn/committee-authority/',
      '/learn/lodge-finances/',
      '/learn/understanding-financial-reports/',
      '/learn/financial-review-guide/',
    ]) {
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(path);
        await expectNoHorizontalOverflow(page);
        const outside = await page.evaluate(() =>
          [...document.querySelectorAll('.prose table')].map((table) => {
            const column = table.closest('.prose')!.getBoundingClientRect();
            return Math.round(table.getBoundingClientRect().right - column.right);
          }),
        );
        expect(outside.length, path).toBeGreaterThan(0);
        for (const amount of outside) expect(amount, path).toBeLessThanOrEqual(1);
      }
    }
    await page.goto('/learn/understanding-one-moose/');
    await expect(page.locator('[data-diagram="one-moose"]')).toBeVisible();
    await expect(page.locator('.prose figure')).toHaveCount(0);
    const dues = page.locator('.prose table').first();
    await expect(dues).toBeVisible();
  });

  for (const width of [360, 390, 768, 1440]) {
    test(`pages fit a ${width}px viewport in light and dark themes`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        for (const path of pages) {
          await page.goto(path);
          await expect(page.locator('h1')).toBeVisible();
          await expectNoHorizontalOverflow(page);
        }
      }
    });
  }

  test('inline links keep the spaces around them', async ({ page }) => {
    for (const path of [...pages, '/', '/account/', '/calendar/', '/updates/', '/get-involved/committees/activities/', '/volunteer/dashboard/']) {
      await page.goto(path);
      const glued = await page.evaluate(() => {
        const found: string[] = [];
        for (const link of document.querySelectorAll('main a')) {
          const before = link.previousSibling;
          const after = link.nextSibling;
          const text = link.textContent ?? '';
          if (before?.nodeType === Node.TEXT_NODE && /[A-Za-z,;:]$/.test(before.textContent ?? '') && /^[A-Za-z]/.test(text)) {
            found.push(`…${(before.textContent ?? '').slice(-20)}|${text}`);
          }
          if (after?.nodeType === Node.TEXT_NODE && /^[A-Za-z(]/.test(after.textContent ?? '') && /[A-Za-z.)]$/.test(text)) {
            found.push(`${text}|${(after.textContent ?? '').slice(0, 20)}…`);
          }
        }
        return found;
      });
      expect(glued, path).toEqual([]);
    }
  });

  test('written New Business explains referral before consideration and whom to ask about delivery', async ({ page }) => {
    await page.goto('/meetings/written-new-business/');
    await expect(page.getByRole('heading', { level: 1, name: 'Written New Business: from idea to Board report' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'The process at a glance' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Referral comes before debate' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Where do I send it?' })).toHaveCount(0);
    const article = page.locator('article');
    await expect(article).toContainText('ask the President or the Administrator');
    await expect(article).not.toContainText('awaiting confirmation');
    await expect(article).toContainText('does not send anything to the lodge');
    await expect(page.locator('[data-diagram="written-new-business"] [data-diagram-graphic]')).toBeVisible();
    await expect(page.locator('[data-diagram="written-new-business"]')).toContainText('Prepare a written proposal');
    await expect(article).toContainText('first referred to the Board of Officers');
    await expect(page.locator('h2#the-process-at-a-glance + ol')).toHaveCount(0);
  });

  test('the authority labels section is compact, explained and keyboard reachable', async ({ page }) => {
    await page.goto('/meetings/written-new-business/');
    const labels = page.locator('[data-authority-labels]');
    await expect(labels.getByRole('heading', { name: 'Where this page’s information comes from' })).toBeVisible();
    await expect(labels.locator('[data-authority-note]')).toHaveCount(3);
    const legend = labels.locator('[data-authority-legend]');
    await expect(legend).toHaveJSProperty('open', false);
    await legend.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(legend).toHaveJSProperty('open', true);
    await expect(legend.locator('dt').first()).toBeVisible();
    const box = await legend.locator('summary').boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(legend).toHaveJSProperty('open', true);
  });

  test('the first meeting page separates referral from consideration', async ({ page }) => {
    await page.goto('/meetings/general-membership-meetings/');
    const article = page.locator('article');
    await expect(article).toContainText('First, referral.');
    await expect(article).toContainText('Then, consideration.');
    await expect(article).not.toContainText('properly before the membership');
  });

  test('the Resource Center explains which document covers what', async ({ page }) => {
    await page.goto('/resources/');
    const guide = page.locator('[data-document-guide]');
    await expect(guide.getByRole('heading', { name: 'Which document covers what?' })).toBeVisible();
    for (const id of ['general-laws', 'bylaws', 'certificate', 'social-quarters', 'kitchen', 'manuals']) {
      await expect(guide.locator(`[data-document="${id}"]`)).toBeVisible();
    }
  });

  test('committees explain the ways to take part and point to the proposed Kitchen Committee', async ({ page }) => {
    await page.goto('/get-involved/committees/');
    await expect(page.getByRole('heading', { level: 2, name: 'Ways to take part' })).toBeVisible();
    const kitchen = page.locator('main a[href="/learn/committee-startup-guide/#a-proposed-kitchen-committee"]');
    await expect(kitchen).toBeVisible();
    await kitchen.click();
    await expect(page.locator('#a-proposed-kitchen-committee')).toBeInViewport();
    await page.goto('/get-involved/committees/activities/');
    await expect(page.locator('a[href="/get-involved/committees/#ways-to-take-part"]')).toBeVisible();
  });

  test('the volunteer board names its sub-pages and marks organizer tools', async ({ page }) => {
    await page.goto('/volunteer/');
    const nav = page.getByRole('navigation', { name: 'Volunteer pages' });
    await expect(nav.getByRole('link', { name: 'My commitments' })).toHaveAttribute('href', '/volunteer/mine/');
    await expect(nav.getByRole('link', { name: 'Committees' })).toHaveAttribute('href', '/get-involved/committees/');
    await expect(nav.getByRole('link', { name: 'Ways to help' })).toHaveAttribute('href', '/get-involved/local-volunteer-initiatives/');
    await expect(page.locator('[data-board-status]')).not.toHaveText('Loading live opportunities…');
    const empty = page.locator('[data-board-empty]');
    await expect(empty.locator('a[href="/get-involved/local-volunteer-initiatives/"]')).toHaveCount(1);
    await expect(empty.locator('a[href="/account/skills/"]')).toHaveCount(1);
    await expect(page.locator('[data-organizer-note]')).toContainText('requires organizer access');
    await expect(page.locator('[data-participation-ways]')).toContainText('not an appointment');
    for (const link of await nav.getByRole('link').all()) {
      const box = await link.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe('editorial pages without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('written New Business, the source key and the document guide render', async ({ page }) => {
    await page.goto('/meetings/written-new-business/');
    await expect(page.getByRole('heading', { level: 2, name: 'The process at a glance' })).toBeVisible();
    await page.goto('/learn/committee-authority/');
    await expect(page.locator('[data-source-key]')).toBeVisible();
    await page.goto('/resources/');
    await expect(page.locator('[data-document-guide]')).toBeVisible();
  });
});
