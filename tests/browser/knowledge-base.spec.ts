import { expect, test, type Page } from '@playwright/test';

const quickReferences = [
  'meeting-quick-reference',
  'membership-services-quick-reference',
  'motions-and-voting-quick-reference',
  'records-request-quick-reference',
  'special-meeting-quick-reference',
  'volunteer-hours-quick-reference',
  'written-new-business-quick-reference',
];

type Start = { bar: 'Learn' | 'Get Involved' } | { more: 'Meetings' | 'Resources' };

const journeys: { name: string; start: Start; href: string }[] = [
  { name: 'member record and dues guide', start: { bar: 'Learn' }, href: '/learn/managing-your-moose-membership/' },
  { name: 'meeting schedule', start: { more: 'Meetings' }, href: '/meetings/general-membership-meetings/' },
  { name: 'Written New Business', start: { bar: 'Learn' }, href: '/meetings/written-new-business/' },
  { name: 'special meeting', start: { bar: 'Learn' }, href: '/meetings/special-meetings/' },
  { name: 'records inspection', start: { more: 'Meetings' }, href: '/meetings/meeting-minutes/' },
  { name: 'committee startup', start: { bar: 'Learn' }, href: '/learn/committee-startup-guide/' },
  { name: 'volunteer-hours instructions', start: { bar: 'Learn' }, href: '/learn/volunteer-hours/' },
  { name: 'printable hub', start: { bar: 'Learn' }, href: '/learn/printable-reference-guides/' },
];

async function overflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test.describe('knowledge base navigation', () => {
  for (const width of [320, 390]) {
    test(`members reach every key guide from the home page (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      for (const journey of journeys) {
        await page.goto('/');
        const bar = page.getByRole('navigation', { name: 'Mobile' });
        if ('bar' in journey.start) {
          await bar.getByRole('link', { name: journey.start.bar }).click();
        } else {
          await page.locator('#open-more').click();
          await page.locator('#more-menu').getByRole('link', { name: journey.start.more }).click();
        }
        const link = page.locator(`main a[href="${journey.href}"]`).first();
        await expect(link, journey.name).toBeVisible();
        await link.click();
        await expect(page, journey.name).toHaveURL(new RegExp(`${journey.href}$`));
        await expect(page.locator('h1'), journey.name).toBeVisible();
        expect(await overflow(page), journey.name).toBeLessThanOrEqual(0);
      }
    });
  }

  test('the Learning Center groups guides into themes without listing quick references', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/learn/');
    const jump = page.getByRole('navigation', { name: 'Guide themes' });
    await expect(jump.locator('a')).toHaveText([
      'Membership',
      'Meetings & participation',
      'Committee & officer guidance',
      'Lodge finances & oversight',
      'Site help & printable references',
    ]);
    await expect(page.locator('main a[href$="-quick-reference/"]')).toHaveCount(0);
    for (const slug of ['membership-changes', 'sponsoring-a-new-member', 'moose-member-benefits']) {
      await expect(page.locator(`[data-topic-group="membership"] a[href="/learn/${slug}/"]`)).toBeVisible();
    }
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await page.goto('/learn/printable-reference-guides/');
    for (const slug of quickReferences) {
      await expect(page.locator(`main a[href="/learn/${slug}/"]`).first()).toBeVisible();
    }
  });

  test('the Resource Center groups documents and marks directories', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/resources/');
    const cards = page.locator('main li[data-resource-kind]');
    await expect(cards).toHaveCount(25);
    for (const [group, slug] of [
      ['general-laws', 'women-of-the-moose-general-laws'],
      ['handbooks', 'moose-legion-code'],
      ['training', 'one-moose-faq'],
      ['training', 'moose-legion-and-higher-degrees'],
      ['forms', 'heart-of-the-community-reporting'],
      ['training', 'fraternal-recognition-program'],
    ]) {
      await expect(page.locator(`main section#${group} a[href="/resources/${slug}/"]`).first()).toBeVisible();
    }
    await expect(page.locator('main li[data-resource-kind="directory"]')).toHaveCount(3);
    for (const slug of ['official-forms', 'officer-handbooks', 'training-resources']) {
      await expect(page.locator(`main li[data-resource-kind="directory"] a[href="/resources/${slug}/"]`)).toBeVisible();
    }
    const hrefs = await cards.locator('a').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    await expect(page.locator('main a[href="/resources/moose-international-general-laws/"]').first()).toBeVisible();
    await expect(page.locator('main a[href="/resources/social-quarters-rules/"]').first()).toBeVisible();
    await expect(page.locator('#which-document')).toBeAttached();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test('My 1907 offers a Moose International services shortcut without asking for Moose credentials', async ({ page }) => {
    await page.goto('/account/');
    await expect(page.locator('main a[href="/learn/managing-your-moose-membership/"]').first()).toBeAttached();
    await expect(page.locator('main input[name*="moose" i], main input[autocomplete="username"]')).toHaveCount(0);
  });
});

test.describe('quick reference print layout', () => {
  for (const slug of quickReferences) {
    test(`${slug} prints compactly on US Letter`, async ({ page }) => {
      await page.goto(`/learn/${slug}/`);
      await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
      await page.emulateMedia({ media: 'print' });

      const article = page.locator('article[data-print-compact]');
      await expect(article).toBeVisible();
      await expect(page.locator('h1')).toBeVisible();
      await expect(page.locator('[data-article-details-panel]')).toContainText('Last verified');
      await expect(page.locator('[data-article-details-panel]')).toContainText('Authority');
      await expect(page.locator('[data-authority-labels]')).toBeVisible();
      await expect(page.locator('main aside').last()).toContainText('independent educational and community resource');
      await expect(page.locator('#sources')).toBeVisible();
      await expect(page.locator('[data-related]')).toBeHidden();
      await expect(page.locator('[data-authority-legend]')).toBeHidden();
      await expect(page.locator('header.sticky, nav').first()).toBeHidden();

      const sourceUrls = await page.locator('#sources a[href^="http"]').evaluateAll((links) =>
        links.map((link) => ({ href: link.getAttribute('href'), after: getComputedStyle(link, '::after').content })),
      );
      expect(sourceUrls.length).toBeGreaterThan(0);
      for (const { href, after } of sourceUrls) expect(after).toContain(href);
      const returnUrl = await article.evaluate((el) => getComputedStyle(el, '::after').content);
      expect(returnUrl).toContain(`/learn/${slug}/`);

      const clipped = await page.evaluate(() =>
        [...document.querySelectorAll('article table, #sources li')].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
      );
      expect(clipped).toBe(0);

      const pdf = await page.pdf({ format: 'Letter', printBackground: false, preferCSSPageSize: true });
      const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) ?? []).length;
      test.info().annotations.push({ type: 'pages', description: `${slug}: ${pages}` });
      expect(pages).toBeGreaterThan(0);
      expect(pages).toBeLessThanOrEqual(1);
    });
  }
});
