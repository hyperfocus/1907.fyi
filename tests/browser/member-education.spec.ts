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
    ];
    for (const href of questionHrefs) {
      await expect(page.locator(`main a[href="${href}"]`).first()).toBeVisible();
    }

    await expect(page.locator('main')).not.toContainText('Not yet published');
    await expect(page.locator('main')).not.toContainText('Printable reference guides');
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
