import { expect, test } from '@playwright/test';

test('a chart link reaches a profile and filtering keeps the jump list in sync', async ({ page }) => {
  await page.goto('/learn/organization/');
  await page.getByRole('radio', { name: 'Chart', exact: true }).check();
  const links = page.locator('.organization a[href*="/committees/#"]');
  await expect(links).toHaveCount(11);
  await links.filter({ hasText: 'Loss Prevention' }).click();
  await expect(page.locator('#loss-prevention')).toBeVisible();
  const task = page.locator('#committee-task');
  await task.selectOption({ label: 'Plan events' });
  await expect(page.locator('#activities')).toBeVisible();
  await expect(page.locator('#loss-prevention')).toBeHidden();
  await expect(page.locator('[data-committee-directory] nav a:visible')).toHaveCount(1);
  await task.selectOption('');
  await expect(page.locator('section[data-task]:visible')).toHaveCount(11);
});

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 720 } });

  test('the structure and all profiles are readable on a small screen', async ({ page }) => {
    await page.goto('/learn/organization/');
    await expect(page.locator('.organization')).toBeVisible();
    await page.goto('/get-involved/committees/');
    await expect(page.locator('section[data-task]:visible')).toHaveCount(11);
    await expect(page.locator('#committee-task')).toBeHidden();
  });
});
