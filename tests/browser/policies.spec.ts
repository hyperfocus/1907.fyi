import { expect, test, type Page } from '@playwright/test';

async function expectPolicyPage(page: Page, path: string, heading: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  await expect(page.locator('a[href="mailto:support@1907.fyi"]')).toBeVisible();
  await expect(page.locator('main, [data-pagefind-body], article').first()).toBeVisible();
  // Policy pages are static Markdown; they must not depend on Firebase or auth UI.
  await expect(page.locator('[data-account-sign-in]')).toHaveCount(0);
  await expect(page.locator('[data-google-sign-in-notice]')).toHaveCount(0);
}

test.describe('privacy and terms (signed out)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('direct visits, homepage and footer links stay readable without authentication', async ({
    page,
  }) => {
    await expectPolicyPage(page, '/about/privacy/', 'Privacy Policy');
    await expect(page.getByRole('heading', { name: 'Google sign-in and your profile' })).toBeVisible();
    await expect(page.locator('a[href="https://policies.google.com/privacy"]')).toBeVisible();

    await expectPolicyPage(page, '/about/terms/', 'Terms of Service');
    await expect(page.locator('.prose a[href="/about/privacy/"]').first()).toBeVisible();
    await expect(page.locator('.prose a[href="/about/editorial-standards/"]').first()).toBeVisible();

    await page.goto('/');
    const homeAccountCopy = page.locator('#main p').filter({ hasText: 'Browse without signing in' });
    await expect(homeAccountCopy.locator('a[href="/about/privacy/"]')).toBeVisible();
    await expect(homeAccountCopy.locator('a[href="/about/terms/"]')).toBeVisible();
    await homeAccountCopy.locator('a[href="/about/privacy/"]').click();
    await expect(page).toHaveURL(/\/about\/privacy\/$/);

    await page.goto('/');
    await page.locator('#main p').filter({ hasText: 'Browse without signing in' }).locator('a[href="/about/terms/"]').click();
    await expect(page).toHaveURL(/\/about\/terms\/$/);

    await page.goto('/');
    const footer = page.locator('footer');
    await expect(footer.locator('a[href="/about/privacy/"]')).toBeVisible();
    await expect(footer.locator('a[href="/about/terms/"]')).toBeVisible();
    await expect(footer.locator('a[href="/install/"]')).toHaveCount(0);

    const privacyFooter = footer.locator('a[href="/about/privacy/"]');
    const termsFooter = footer.locator('a[href="/about/terms/"]');
    await expect(privacyFooter).toHaveAttribute('aria-label', 'Privacy Policy');
    await expect(termsFooter).toHaveAttribute('aria-label', 'Terms of Service');

    const privacyBox = await privacyFooter.boundingBox();
    const termsBox = await termsFooter.boundingBox();
    expect(privacyBox).toBeTruthy();
    expect(termsBox).toBeTruthy();
    expect((privacyBox?.width ?? 0) + (termsBox?.width ?? 0)).toBeLessThan(390);

    await termsFooter.focus();
    await expect(termsFooter).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/about\/terms\/$/);

    await page.goto('/about/');
    await expect(page.locator('#main a[href="/about/privacy/"]').filter({ hasText: 'Privacy Policy' }).first()).toBeVisible();
    await expect(page.locator('#main a[href="/about/terms/"]').filter({ hasText: 'Terms of Service' }).first()).toBeVisible();

    await page.goto('/account/');
    const notice = page.locator('[data-google-sign-in-notice]:visible');
    await expect(notice).toHaveCount(1);
    await expect(notice.locator('a[href="/about/privacy/"]')).toBeVisible();
    await expect(notice.locator('a[href="/about/terms/"]')).toBeVisible();
    await expect(
      page.locator('[data-account-signed-out]:not([hidden]) [data-account-sign-in], [data-account-unconfigured]:not([hidden])').first(),
    ).toBeVisible();
  });

  test('dark mode keeps policy links and contact readable', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('theme', 'dark');
    });
    await page.goto('/about/privacy/');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
    await expect(page.locator('a[href="mailto:support@1907.fyi"]')).toBeVisible();

    await page.goto('/');
    await expect(page.locator('html')).toHaveClass(/dark/);
    const homeAccountCopy = page.locator('#main p').filter({ hasText: 'Browse without signing in' });
    await expect(homeAccountCopy.locator('a[href="/about/privacy/"]')).toBeVisible();
    await expect(homeAccountCopy.locator('a[href="/about/terms/"]')).toBeVisible();
    await expect(page.locator('footer a[href="/about/terms/"]')).toBeVisible();
  });
});
