import { expect, test, type Locator } from '@playwright/test';

const PORTAL = 'https://secure.mooseintl.org/MyRecord/VolunteerTime.aspx';
const FALLBACK = 'https://secure.mooseintl.org/MyRecord/';
const GUIDE = '/learn/volunteer-hours/';

async function expectSharedAction(action: Locator, { guideLink }: { guideLink: boolean }) {
  await expect(action).toHaveCount(1);
  const portal = action.locator('[data-volunteer-hours-portal]');
  await expect(portal).toHaveAttribute('href', PORTAL);
  await expect(portal).toHaveAttribute('target', '_blank');
  await expect(portal).toHaveAttribute('rel', 'noopener noreferrer');
  const summary = action.locator('summary');
  await expect(summary).toContainText('Moose Membership app');
  if (await summary.isVisible()) {
    const details = action.locator('details');
    await expect(details).toHaveJSProperty('open', !guideLink);
    if (guideLink) await summary.press('Enter');
    for (const link of await details.getByRole('link').all()) {
      await expect(link).toBeVisible();
      await expect(link).toHaveAccessibleName(/new tab/);
    }
    await expect(details).toContainText('Volunteer Time');
    expect(await action.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  const app = action.locator('[data-volunteer-hours-app]');
  await expect(app).toHaveAttribute('href', 'https://www.mooseintl.org/moose-membership-mobile-app/');
  const stores = action.locator('[data-volunteer-hours-store]');
  await expect(stores).toHaveCount(2);
  await expect(stores.filter({ hasText: 'Google Play' })).toHaveAttribute(
    'href',
    'https://play.google.com/store/apps/details?id=org.mooseintl.moosemembership',
  );
  await expect(stores.filter({ hasText: 'Apple App Store' })).toHaveAttribute(
    'href',
    'https://apps.apple.com/us/app/moose-membership/id1660975214',
  );
  for (const link of [app, stores.first(), stores.last()]) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(link).toContainText('new tab');
  }
  const fallback = action.locator('[data-volunteer-hours-fallback]');
  await expect(fallback).toHaveAttribute('href', FALLBACK);
  await expect(fallback).toHaveAttribute('target', '_blank');
  await expect(fallback).toHaveAttribute('rel', 'noopener noreferrer');

  // Signed-in and loaded-detail shells stay hidden here; hidden elements have no accessible name.
  if (await portal.isVisible()) {
    await expect(portal).toHaveAccessibleName(/Log Volunteer Hours.*opens Moose International in a new tab/);
    await expect(fallback).toHaveAccessibleName(/My Membership Record.*new tab/);
  } else {
    await expect(portal).toHaveText(/Log Volunteer Hours.*opens Moose International in a new tab/);
    await expect(fallback).toHaveText(/My Membership Record.*new tab/);
  }

  await expect(action).toContainText('1907.fyi');
  await expect(action.locator('[data-volunteer-hours-guide]')).toHaveCount(guideLink ? 1 : 0);
  if (guideLink) {
    const guide = action.locator('[data-volunteer-hours-guide]');
    await expect(guide).toHaveAttribute('href', GUIDE);
    await expect(guide).not.toHaveAttribute('target', /.+/);
  }
}

test.describe('volunteer hours guide and Log Volunteer Hours action', () => {
  for (const width of [390, 1440]) {
    test(`guide renders the full action and sources without overflow (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(GUIDE);

      await expect(page.getByRole('heading', { level: 1, name: 'How to log your volunteer hours' })).toBeVisible();
      const action = page.locator('[data-volunteer-hours-action="full"]');
      await expectSharedAction(action, { guideLink: false });
      await expect(action.locator('[data-volunteer-hours-portal]')).toBeVisible();
      await expect(action).toContainText('never sees your user name or password');
      // Article prose link styles must not repaint the button text in the button's own color.
      const install = page.getByRole('link', { name: /installation instructions \(PDF\)/ });
      await expect(install).toHaveAttribute(
        'href',
        'https://www.mooseintl.org/wp-content/uploads/2023/02/Moose-Mobile-App-Instructions.pdf',
      );
      await expect(install.locator('xpath=ancestor::ol[1]/li')).toHaveCount(3);
      const colors = await action
        .locator('[data-volunteer-hours-portal]')
        .evaluate((el) => ({ fg: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }));
      expect(colors.fg).not.toBe(colors.bg);
      await expect(action.locator('xpath=ancestor::*[contains(@class, "prose")]')).toHaveCount(0);

      await expect(page.getByRole('heading', { name: 'Choose an activity type' })).toBeVisible();
      await expect(page.getByRole('heading', { name: /Activities the sources don.t address/ })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Your window to add or update hours' })).toBeVisible();
      await expect(page.getByRole('heading', { name: /The lodge.s report deadlines/ })).toBeVisible();
      await expect(page.locator('article')).toContainText('Show Volunteer Time History');
      await expect(page.locator('#sources')).toContainText('2026 Fraternal Recognition Program');
      await expect(page.locator('#sources')).toContainText('Revised 12/18/25');

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    });
  }

  test('the volunteer board shows the action once, near the top', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/volunteer/');
    const action = page.locator('[data-volunteer-hours-action="compact"]');
    await expectSharedAction(action, { guideLink: true });
    await expect(page.locator('[data-volunteer-hours-action]')).toHaveCount(1);
    const order = await page.evaluate(() => {
      const hours = document.querySelector('[data-volunteer-hours-action]');
      const ways = document.querySelector('[data-participation-ways]');
      return hours && ways ? hours.compareDocumentPosition(ways) & Node.DOCUMENT_POSITION_FOLLOWING : 0;
    });
    expect(order).toBeTruthy();
  });

  test('My commitments, opportunity detail, and My 1907 do not repeat the action', async ({ page }) => {
    for (const path of ['/volunteer/mine/', '/volunteer/opportunity/?id=missing', '/account/']) {
      await page.goto(path);
      await expect(page.locator('[data-volunteer-hours-action]'), path).toHaveCount(0);
    }
  });

  test('production builds omit demonstration listings and the demonstration feed', async ({ page }) => {
    for (const path of [
      '/volunteer/demonstration-hall-cleanup/',
      '/calendar/demonstration-member-social/',
      '/calendar/demonstration.ics',
    ]) {
      const response = await page.request.get(path);
      expect(response.status(), path).toBe(404);
    }
    await page.goto('/volunteer/');
    await expect(page.locator('#demo-title')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('can’t post requests for help');
    await expect(page.locator('main')).toContainText('Volunteer requests are posted by authorized volunteer organizers');
    await expect(page.locator('[data-volunteer-hours-action]')).toHaveCount(1);
  });

  test('the guide stays in Learn and Heart of the Community and out of homepage shortcuts', async ({ page }) => {
    await page.goto('/learn/');
    await expect(page.locator(`main a[href="${GUIDE}"]`).first()).toBeVisible();

    await page.goto('/');
    const quick = page.locator('section[aria-labelledby="quick-title"]').locator(`a[href="${GUIDE}"]`);
    await expect(quick).toHaveCount(0);
    await expect(page.locator(`a[href="${PORTAL}"]`)).toHaveCount(0);

    await page.goto('/get-involved/committees/heart-of-the-community/');
    await expect(page.locator(`a[href="${GUIDE}"]`).first()).toBeVisible();
  });
});

test.describe('volunteer hours guide without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the action and fallback still work', async ({ page }) => {
    await page.goto(GUIDE);
    const action = page.locator('[data-volunteer-hours-action="full"]');
    await expectSharedAction(action, { guideLink: false });
    await expect(action.locator('[data-volunteer-hours-portal]')).toBeVisible();
  });
});
