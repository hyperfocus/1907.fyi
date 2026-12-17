import { expect, test } from '@playwright/test';

test.describe('article reading experience', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('collapses metadata and TOC by default; expands details; keeps install in More', async ({
    page,
  }) => {
    await page.goto('/about/editorial-standards/');

    const details = page.locator('[data-article-details]');
    const panel = page.locator('[data-article-details-panel]');
    await expect(details).toBeVisible();
    await expect(details).not.toHaveAttribute('open', '');
    await expect(panel).toBeHidden();
    await expect(page.getByText('Print this page')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Print' })).toBeVisible();

    const toc = page.locator('[data-article-toc]');
    await expect(toc).toBeVisible();
    await expect(toc).not.toHaveAttribute('open', '');
    await expect(page.getByRole('navigation', { name: 'On this page' })).toBeHidden();

    await details.locator('summary').click();
    await expect(details).toHaveAttribute('open', '');
    await expect(panel).toBeVisible();
    await expect(panel.getByText('Published', { exact: true })).toBeVisible();
    await expect(panel.getByText('Last verified', { exact: true })).toBeVisible();
    await expect(panel.getByText('1907.fyi Editors')).toBeVisible();

    await toc.locator('summary').click();
    await expect(toc).toHaveAttribute('open', '');
    await expect(
      page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'Independence' }),
    ).toBeVisible();

    await expect(page.locator('footer a[href="/install/"]')).toHaveCount(0);
    await expect(page.locator('footer a[href="/about/privacy/"]')).toBeVisible();
    await expect(page.locator('footer a[href="/about/terms/"]')).toBeVisible();

    await page.getByRole('button', { name: 'More' }).click();
    await expect(page.getByRole('link', { name: /Install the app/i })).toBeVisible();
  });

  test('Sources toolbar jumps to the sources section', async ({ page }) => {
    await page.goto('/learn/new-member-orientation/');

    const sourcesLink = page.locator('[data-article-sources-link]');
    await expect(sourcesLink).toBeVisible();
    await sourcesLink.click();
    await expect(page.locator('#sources')).toBeVisible();
    await expect(page).toHaveURL(/#sources/);
  });

  test('print media shows title and metadata while hiding interactive tools', async ({ page }) => {
    await page.goto('/about/editorial-standards/');

    const details = page.locator('[data-article-details]');
    await expect(details).not.toHaveAttribute('open', '');

    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(details).toHaveAttribute('open', '');

    await page.emulateMedia({ media: 'print' });

    await expect(page.locator('[data-article-title]')).toBeVisible();
    await expect(page.locator('[data-article-title]')).toContainText('Editorial standards');
    await expect(page.locator('[data-article-description]')).toBeVisible();
    const panel = page.locator('[data-article-details-panel]');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Published');
    await expect(panel).toContainText('Authority');
    await expect(page.locator('#sources, [data-article-sources-link]').first()).toBeHidden();
    await expect(page.getByRole('button', { name: 'Print' })).toBeHidden();
    await expect(page.locator('[data-article-toc]')).toBeHidden();
    await expect(page.locator('[data-article-details] > summary')).toBeHidden();
    await expect(page.locator('header.sticky')).toBeHidden();
    await expect(page.locator('footer')).toBeHidden();

    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(details).not.toHaveAttribute('open', '');
  });
});
