import { expect, test } from '@playwright/test';

const VIEWPORTS = [390, 1440] as const;
const THEMES = ['light', 'dark'] as const;

test.describe('practical member education and committee participation', () => {
  test('Learning Center shows member intro, practical questions, and no unpublished placeholders', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/learn/');

    await expect(page.locator('main')).toContainText(
      "Whether you're attending your first meeting, volunteering for a project or preparing to take on a leadership role",
    );

    const questionHrefs = [
      '/learn/membership-rights-and-responsibilities/',
      '/meetings/written-new-business/',
      '/get-involved/committees/',
      '/learn/committee-leadership/',
      '/learn/officer-training/',
      '/learn/managing-your-moose-membership/',
      '/learn/printable-reference-guides/',
    ];
    for (const href of questionHrefs) {
      await expect(page.locator(`main a[href="${href}"]`).first()).toBeVisible();
    }

    await expect(page.locator('main')).not.toContainText('Not yet published');
    for (const group of ['membership', 'meetings', 'committees-officers', 'finances', 'site-help']) {
      await expect(page.locator(`main [data-topic-group="${group}"]`)).toBeVisible();
    }
    for (const slug of ['lodge-finances', 'understanding-financial-reports', 'financial-review-guide']) {
      await expect(page.locator(`main [data-topic-group="finances"] a[href="/learn/${slug}/"]`)).toBeVisible();
    }
    await expect(page.locator('main a[href$="-quick-reference/"]')).toHaveCount(0);
  });

  test('the six event, fundraising, service, charities, concerns and glossary guides are listed in their themes', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/learn/');
    const placements: Array<[string, string]> = [
      ['membership', 'moose-glossary'],
      ['membership', 'moose-charities-and-mission'],
      ['meetings', 'raising-member-concerns'],
      ['committees-officers', 'planning-lodge-events'],
      ['committees-officers', 'organizing-community-service'],
      ['finances', 'lodge-fundraising'],
    ];
    for (const [group, slug] of placements) {
      await expect(page.locator(`main [data-topic-group="${group}"] a[href="/learn/${slug}/"]`), slug).toHaveCount(1);
    }

    await page.goto('/get-involved/');
    const service = page.locator('main a[href="/learn/organizing-community-service/"]');
    await expect(service).toHaveCount(1);
    await service.click();
    await expect(page.locator('h1')).toHaveText('Organizing a community service project');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow).toBe(false);
  });

  test('member pages lead with useful answers and present proposals as proposals', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const backlog = /This site has not (?:yet )?(?:verified|confirmed)|awaiting confirmation|illustrations? only/i;
    for (const path of [
      '/get-involved/committees/',
      '/learn/committee-startup-guide/',
      '/meetings/written-new-business/',
      '/learn/officer-responsibilities/',
      '/meetings/general-membership-meetings/',
      '/learn/new-member-orientation/',
      '/meetings/quorum-requirements/',
      '/learn/social-quarters/',
      '/get-involved/',
      '/resources/',
    ]) {
      await page.goto(path);
      await expect(page.locator('main'), path).not.toContainText(backlog);
    }

    await page.goto('/get-involved/committees/');
    const proposed = page.locator('main').getByText('aims to support kitchen operations, coordinate volunteers');
    await expect(proposed).toBeVisible();
    await expect(page.locator('main')).toContainText('A proposal becomes a committee only when the lodge establishes it.');
    await expect(page.locator('main a[href="/learn/committee-startup-guide/#a-proposed-kitchen-committee"]')).toBeVisible();

    await page.goto('/meetings/written-new-business/');
    await expect(page.locator('main')).toContainText('Members can bring New Business forward.');
    await expect(page.locator('main')).toContainText('ask the President or the Administrator');

    await page.goto('/learn/committee-startup-guide/');
    await expect(page.locator('main')).toContainText('These are proposed responsibilities, not delegated authority.');
    await expect(page.locator('main')).toContainText('Using them does not appoint anyone or give an initiative lodge authority.');
  });

  test('topic lists show only published pages, and the Social Quarters guide is reachable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/meetings/', '/get-involved/']) {
      await page.goto(path);
      await expect(page.locator('main'), path).not.toContainText('Not yet published');
      await expect(page.locator('main'), path).not.toContainText('Draft — open in local development');
    }

    await page.goto('/resources/');
    await expect(page.locator('main')).not.toContainText(/will be linked here|stay offline/i);
    const rules = page.locator('main a[href="/learn/social-quarters/"]').first();
    await expect(rules).toBeVisible();
    await rules.click();
    await expect(page.locator('h1')).toHaveText('Social Quarters rules');
    await expect(page.locator('main')).toContainText('(Rules 11 and 18)');
    await expect(
      page.locator('main a[href="https://www.mooseintl.org/wp-content/uploads/2025/08/2025-Social-Quarters-Rules-Regulations.pdf"]').first(),
    ).toBeVisible();
  });

  const SIX_GUIDES = [
    { path: '/learn/moose-glossary/', h1: 'Moose terms and definitions' },
    { path: '/learn/moose-charities-and-mission/', h1: 'Moose Charities, Mooseheart and Moosehaven' },
    { path: '/learn/raising-member-concerns/', h1: 'Raising and resolving member concerns' },
    { path: '/learn/planning-lodge-events/', h1: 'Planning a lodge event' },
    { path: '/learn/organizing-community-service/', h1: 'Organizing a community service project' },
    { path: '/learn/lodge-fundraising/', h1: 'Planning and accounting for a lodge fundraiser' },
  ];

  for (const theme of THEMES) {
    for (const width of VIEWPORTS) {
      test(`the six new guides and their tables fit without page overflow (${width}px, ${theme})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript((mode) => {
          localStorage.setItem('theme', mode);
        }, theme);
        for (const route of SIX_GUIDES) {
          await page.goto(route.path);
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
          await expect(page.locator('h1')).toHaveText(route.h1);
          const tables = page.locator('main .prose table');
          expect(await tables.count(), route.path).toBeGreaterThan(0);
          expect(await page.locator('main .prose table:not(:has(th))').count(), `${route.path} tables need header cells`).toBe(0);
          await expect(page.locator('main [data-related], main #related, main #sources').first()).toBeAttached();
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(overflow, route.path).toBeLessThanOrEqual(0);
        }
      });
    }
  }

  test('the six new guides print without page overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.emulateMedia({ media: 'print' });
    for (const route of SIX_GUIDES) {
      await page.goto(route.path);
      await expect(page.locator('h1')).toHaveText(route.h1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, route.path).toBeLessThanOrEqual(0);
    }
  });

  for (const theme of THEMES) {
    for (const width of VIEWPORTS) {
      test(`committee leadership, committees, and officer training render cleanly (${width}px, ${theme})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript((mode) => {
          localStorage.setItem('theme', mode);
        }, theme);

        for (const route of [
          { path: '/learn/committee-leadership/', h1: 'What does a committee chair do?' },
          { path: '/get-involved/committees/', h1: 'Which committee fits my interests?' },
          { path: '/learn/officer-training/', h1: 'Understanding Officer Training' },
        ]) {
          await page.goto(route.path);

          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
          const resolved = await page.evaluate(() => ({
            hasDarkClass: document.documentElement.classList.contains('dark'),
            colorScheme: document.documentElement.style.colorScheme,
          }));
          expect(resolved.hasDarkClass).toBe(theme === 'dark');
          expect(resolved.colorScheme).toBe(theme);

          await expect(page.locator('h1')).toHaveText(route.h1);

          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow).toBeLessThanOrEqual(0);
        }
      });
    }
  }
});
