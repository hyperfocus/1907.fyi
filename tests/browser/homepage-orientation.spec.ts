import { expect, test } from '@playwright/test';

/** Viewports requested for the homepage hero and orientation review (PR #19). */
const widths = [320, 360, 390, 412, 768, 1440] as const;

async function setTheme(page: import('@playwright/test').Page, theme: 'light' | 'dark') {
  await page.addInitScript((mode) => {
    localStorage.setItem('theme', mode);
  }, theme);
}

async function hideInstallBanner(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    const banner = document.getElementById('install-banner');
    if (banner) banner.hidden = true;
  });
}

test.describe('homepage hero and new member entry', () => {
  for (const width of widths) {
    test(`hero headline sits on two lines without overflow at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
      await page.goto('/');

      const h1 = page.getByRole('heading', { level: 1, name: 'Your Lodge. Your Membership.' });
      await expect(h1).toBeVisible();

      const lines = await h1.evaluate((el) => {
        const style = getComputedStyle(el);
        const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
        return Math.round(el.getBoundingClientRect().height / lineHeight);
      });
      expect(lines).toBe(2);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    });
  }

  test('moose artwork and landscape band are decorative and do not cover the headline', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const moose = page.locator('.home-hero-moose');
    await expect(moose).toHaveAttribute('aria-hidden', 'true');
    const mooseBox = await moose.boundingBox();
    const h1Box = await page.getByRole('heading', { level: 1 }).boundingBox();
    expect(mooseBox && h1Box).toBeTruthy();
    // The moose sits in the kicker row, so its bottom edge stays above the headline.
    expect((mooseBox?.y ?? 0) + (mooseBox?.height ?? 0)).toBeLessThanOrEqual((h1Box?.y ?? 0) + 1);

    // Phones hide the band so the schedule stays high.
    await expect(page.locator('.home-landscape')).toBeHidden();
  });

  test('phones show the reported schedule above the fold, with the entry point after it', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const schedule = page.locator('[data-membership-meeting-schedule]');
    await expect(schedule).toHaveCount(1);
    const scheduleBox = await schedule.boundingBox();
    expect(scheduleBox?.y ?? Infinity).toBeLessThan(420);

    const entry = page.locator('.new-member-entry');
    await expect(entry).toBeVisible();
    const entryBox = await entry.boundingBox();
    expect(entryBox?.y ?? 0).toBeGreaterThan((scheduleBox?.y ?? 0) + (scheduleBox?.height ?? 0) - 1);

    const heading = entry.getByRole('heading', { name: 'New to the Moose?' });
    await expect(heading).toBeVisible();
    const link = entry.getByRole('link', { name: /Start here/ });
    await expect(link).toHaveAttribute('href', '/learn/new-member-orientation/');
  });

  test('the new member entry point is reachable by keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const details = page.locator('[data-meeting-details-link]');
    await details.focus();
    await expect(details).toBeFocused();

    const startHere = page.locator('.new-member-entry').getByRole('link', { name: /Start here/ });
    await startHere.focus();
    await expect(startHere).toBeFocused();
    await startHere.press('Enter');
    await expect(page).toHaveURL(/\/learn\/new-member-orientation\/$/);
  });

  test('meeting details stay clear of the sticky header and bottom navigation on phones', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await hideInstallBanner(page);

    const details = page.locator('[data-meeting-details-link]');
    // Center the link so fixed chrome at the top and bottom cannot be the element under its midpoint.
    await details.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(150);
    const hit = await details.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { hit: Boolean(top && (top === el || el.contains(top))), tag: top?.tagName ?? null, id: top?.id ?? null };
    });
    expect(hit, JSON.stringify(hit)).toMatchObject({ hit: true });
  });

  test('light and dark themes use theme-aware headline colors', async ({ page }) => {
    await setTheme(page, 'light');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const lightColor = await page.locator('h1').evaluate((el) => getComputedStyle(el).color);

    await setTheme(page, 'dark');
    await page.reload();
    const darkColor = await page.locator('h1').evaluate((el) => getComputedStyle(el).color);

    expect(lightColor).not.toEqual(darkColor);
  });
});

test.describe('orientation article and Learning Center entry point', () => {
  test('orientation page has one heading, the new sections, and a single source note set', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/learn/new-member-orientation/');

    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1, name: 'New Member Orientation' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Where should I start?' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'What should I expect at my first meeting?' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Get to know your lodge' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Try one thing in your first month' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Make 1907.fyi work for you' })).toBeVisible();

    const start = page.locator('aside[aria-label="Practical starting points"]');
    await expect(start.getByRole('link')).toHaveCount(8);
    await expect(start.getByRole('link', { name: 'Manage my membership, dues and card' })).toHaveAttribute(
      'href',
      '/learn/managing-your-moose-membership/',
    );
    await expect(start.getByRole('link', { name: 'Find my next meeting' })).toHaveAttribute('href', '/meetings/');
    await expect(start.getByRole('link', { name: 'Explore committees' })).toHaveAttribute(
      'href',
      '/get-involved/committees/',
    );

    const body = page.locator('article');
    await expect(body).toContainText('does not replace official enrollment');
    await expect(
      body.getByRole('link', { name: 'Moose New Member Orientation Program' }).first(),
    ).toHaveAttribute('href', 'https://www.mooseintl.org/new-member-orientation-program/');
    await expect(body).not.toContainText(/Lacey Lodge (?:currently )?(?:holds|schedules) (?:an|a separate) orientation/i);
    await expect(body.getByRole('link', { name: 'My 1907' })).toHaveAttribute('href', '/account/');
    await expect(body.getByRole('link', { name: 'Your first general membership meeting' }).first()).toHaveAttribute(
      'href',
      '/meetings/general-membership-meetings/',
    );
    await expect(body).toContainText('PDF page 7, question 3');

    const sources = page.locator('#sources');
    await expect(sources).toContainText('Moose New Member Orientation Program, May 2022');
    await expect(sources).toContainText('PDF pages 2, 7, 9, and 11');
  });

  test('orientation page avoids horizontal overflow on phones and wide screens', async ({ page }) => {
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/learn/new-member-orientation/');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `overflow at ${width}px`).toBeLessThanOrEqual(1);
    }
  });

  test('Learning Center offers the same new member entry point', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/learn/');

    const entry = page.locator('.new-member-entry');
    await expect(entry).toHaveCount(1);
    await expect(entry.getByRole('link', { name: /Start here/ })).toHaveAttribute(
      'href',
      '/learn/new-member-orientation/',
    );
  });
});
