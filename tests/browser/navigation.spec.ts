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
      await expect(menu.locator('[data-more-nav] a')).toHaveText(['Our Lodge', 'Meetings', 'Resources', 'Updates', 'About', 'Install the app']);
      await menu.getByRole('link', { name: 'Updates' }).click();
      await expect(page).toHaveURL(/\/updates\/$/);
      await expect(page.locator('h1')).toHaveText('Updates');
    });
  }

  test('Get Involved is current on the volunteer board, and More is current on Updates', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/volunteer/');
    const bar = page.getByRole('navigation', { name: 'Mobile' });
    await expect(bar.getByRole('link', { name: 'Get Involved' })).toHaveAttribute('aria-current', 'page');
    await page.goto('/updates/');
    await expect(page.locator('#open-more')).toHaveAttribute('aria-current', 'page');
  });

  test('desktop More supports keyboard access, dismissal and the Updates history', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await expect(nav.getByRole('link')).toHaveText([
      'Calendar',
      'Our Lodge',
      'Learn',
      'Meetings',
      'Get Involved',
      'Resources',
    ]);
    const more = nav.locator('summary');
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(nav.locator('details a')).toHaveText(['Updates', 'About']);
    await page.keyboard.press('Tab');
    await expect(nav.getByRole('link', { name: 'Updates' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(nav.locator('details a').first()).toBeHidden();
    await expect(more).toBeFocused();
    await more.click();
    await nav.getByRole('link', { name: 'Updates' }).click();
    await expect(page).toHaveURL(/\/updates\/$/);
    await expect(page.locator('footer a[href="/updates/"]')).toBeVisible();
    await more.click();
    await expect(nav.getByRole('link', { name: 'Updates' })).toHaveAttribute('aria-current', 'page');
    await page.locator('main h1').click();
    await expect(nav.locator('details a').first()).toBeHidden();
  });

  test('Our Lodge connects mobile members to the board, Chapter and Legion', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/');
    await page.locator('#open-more').click();
    await page.locator('#more-menu').getByRole('link', { name: 'Our Lodge' }).click();
    await expect(page.locator('h1')).toHaveText('Our Lodge');
    await expect(page.locator('#open-more')).toHaveAttribute('aria-current', 'page');
    for (const route of [
      '/learn/leadership-directory/',
      '/learn/officer-responsibilities/',
      '/learn/organization/',
      '/meetings/board-of-officers-meetings/',
      '/learn/officer-training/',
      '/learn/understanding-one-moose/',
      '/learn/women-of-the-moose/',
      '/learn/moose-legion-membership/',
      '/learn/higher-degrees-and-recognition/',
    ]) {
      await expect(page.locator(`main a[href="${route}"]`)).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.locator('main a[href="/learn/leadership-directory/"]').click();
    await expect(page).toHaveURL(/\/learn\/leadership-directory\/$/);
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
