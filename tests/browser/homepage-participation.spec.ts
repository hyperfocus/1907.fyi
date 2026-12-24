import { expect, test } from '@playwright/test';

const WIDTHS = [360, 390, 768, 1440] as const;
const THEMES = ['light', 'dark'] as const;

test.describe('homepage moose cleanup and member participation guide', () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`homepage shows exactly one visible hero moose with no overflow (${width}px, ${theme})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript((mode) => {
          localStorage.setItem('theme', mode);
        }, theme);

        await page.goto('/');

        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const resolved = await page.evaluate(() => ({
          hasDarkClass: document.documentElement.classList.contains('dark'),
          colorScheme: document.documentElement.style.colorScheme,
        }));
        expect(resolved.hasDarkClass).toBe(theme === 'dark');
        expect(resolved.colorScheme).toBe(theme);

        const marks = page.locator('main .moose-mark');
        await expect(marks).toHaveCount(1);
        await expect(marks.first()).toBeVisible();

        const box = await marks.first().boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThan(60);
        expect(box!.height).toBeGreaterThan(60);

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
      });
    }
  }

  test('Learning Center lists the member participation guide with one consistent title and no duplicate card links', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/learn/');

    const links = page.locator('main section[aria-labelledby="guides-title"] a[href="/learn/membership-rights-and-responsibilities/"]');
    await expect(links).toHaveCount(1);
    await expect(links.first()).toContainText('What can I do as a lodge member?');
    await expect(page.locator('main')).not.toContainText('Membership rights and responsibilities');
  });

  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`member participation article is readable with no overflow (${width}px, ${theme})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript((mode) => {
          localStorage.setItem('theme', mode);
        }, theme);

        await page.goto('/learn/membership-rights-and-responsibilities/');

        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const resolved = await page.evaluate(() => ({
          hasDarkClass: document.documentElement.classList.contains('dark'),
          colorScheme: document.documentElement.style.colorScheme,
        }));
        expect(resolved.hasDarkClass).toBe(theme === 'dark');
        expect(resolved.colorScheme).toBe(theme);

        await expect(page.locator('h1')).toHaveText('What can I do as a lodge member?');

        const expectedHrefs = [
          '/meetings/general-membership-meetings/',
          '/meetings/parliamentary-procedure/',
          '/meetings/motions-and-voting/',
          '/meetings/written-new-business/',
          '/volunteer/',
          '/get-involved/committees/',
          '/get-involved/community-service/',
        ];
        for (const href of expectedHrefs) {
          await expect(page.locator(`article a[href="${href}"]`).first()).toBeVisible();
        }

        // Editorial metadata stays collapsed by default.
        const details = page.locator('main details').first();
        if ((await details.count()) > 0) {
          await expect(details).not.toHaveAttribute('open', '');
        }

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
      });
    }
  }
});
