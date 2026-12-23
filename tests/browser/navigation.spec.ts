import { expect, test } from '@playwright/test';

test.describe('site navigation', () => {
  for (const width of [320, 360, 390]) {
    test(`mobile bottom bar fits and opens a compact More menu (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/');

      const bar = page.getByRole('navigation', { name: 'Mobile' });
      await expect(bar.locator('a, button')).toHaveText(['Home', 'Calendar', 'Learn', 'Get Involved', 'More']);
      const labelsFit = await bar.locator('[data-bottom-nav-label]').evaluateAll((labels) =>
        labels.every((label) => {
          const cell = label.closest('li')!.getBoundingClientRect();
          const box = label.getBoundingClientRect();
          return box.left >= cell.left - 0.5 && box.right <= cell.right + 0.5;
        }),
      );
      expect(labelsFit).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

      await page.locator('#open-more').click();
      const menu = page.locator('#more-menu');
      await expect(menu).toBeVisible();
      await expect(menu.locator('[data-more-nav] a')).toHaveText(['Announcements', 'Meetings', 'Resources', 'About', 'Install the app']);
      await menu.getByRole('link', { name: 'Announcements' }).click();
      await expect(page).toHaveURL(/\/updates\/$/);
      await expect(page.locator('h1')).toHaveText('Announcements');
    });
  }

  test('Get Involved is current on the volunteer board, and More is current on Announcements', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/volunteer/');
    const bar = page.getByRole('navigation', { name: 'Mobile' });
    await expect(bar.getByRole('link', { name: 'Get Involved' })).toHaveAttribute('aria-current', 'page');
    await page.goto('/updates/');
    await expect(page.locator('#open-more')).toHaveAttribute('aria-current', 'page');
  });

  test('desktop uses the same labels', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('navigation', { name: 'Primary' }).locator('a')).toHaveText([
      'Calendar',
      'Learn',
      'Get Involved',
      'Announcements',
      'Meetings',
      'Resources',
      'About',
    ]);
  });

  test('Get Involved leads with Committees, Volunteer Opportunities and Share Your Skills', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/get-involved/');
    const cards = page.locator('[data-get-involved-primary] h2');
    await expect(cards).toHaveText(['Committees', 'Volunteer Opportunities', 'Share Your Skills']);
    await expect(page.locator('[data-get-involved="committees"] a')).toHaveAttribute('href', '/get-involved/committees/');
    await expect(page.locator('[data-get-involved="volunteer"] a')).toHaveAttribute('href', '/volunteer/');
    await expect(page.locator('[data-get-involved="skills"] a')).toHaveAttribute('href', '/account/skills/');
  });
});
