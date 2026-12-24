import { expect, test } from '@playwright/test';

const guides = [
  '/learn/officer-responsibilities/',
  '/learn/how-members-may-discuss-lodge-elections/',
  '/updates/volunteer-skills-registry/',
];

for (const width of [320, 390, 1280]) {
  test(`Spotlight links and Updates history are accessible at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    const panel = page.getByRole('region', { name: 'In the spotlight' });
    await expect(panel).toBeVisible();
    const links = panel.locator('li a');
    await expect(links).toHaveCount(guides.length);
    for (const [index, href] of guides.entries()) {
      const link = links.nth(index);
      await expect(link).toHaveAttribute('href', href);
      const box = await link.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }
    if (width === 390) {
      const bar = await page.getByRole('navigation', { name: 'Mobile' }).boundingBox();
      const electionGuide = await links.nth(1).boundingBox();
      expect(electionGuide!.y + electionGuide!.height).toBeLessThanOrEqual(bar!.y);
    }
    await panel.getByRole('link', { name: 'All updates' }).click();
    await expect(page).toHaveURL(/\/updates\/$/);
    const history = page.getByRole('region', { name: 'Previously featured' });
    await expect(history.getByRole('link', { name: 'How this site labels information' })).toBeVisible();
    await expect(history.locator('a[href="/learn/how-to-use-this-site/"]')).toBeVisible();
    await expect(history.locator('a[href="/learn/understanding-one-moose/"]')).toBeVisible();
    await expect(history.locator('a[href*="officer-responsibilities"]')).toHaveCount(0);
    await expect(history.locator('a[href*="volunteer-skills-registry"]')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'In the spotlight' }).locator('li a')).toHaveCount(guides.length);
    await history.getByRole('link', { name: 'How to use this site' }).click();
    await expect(page).toHaveURL(/\/learn\/how-to-use-this-site\/$/);
  });
}

test.describe('static spotlight', () => {
  test.use({ javaScriptEnabled: false });
  test('guides work without Firebase or JavaScript', async ({ page }) => {
    for (const href of guides) {
      await page.goto('/');
      const link = page.getByRole('region', { name: 'In the spotlight' }).locator(`a[href="${href}"]`);
      await link.focus();
      await link.press('Enter');
      expect(new URL(page.url()).pathname).toBe(href);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    }
  });
});
