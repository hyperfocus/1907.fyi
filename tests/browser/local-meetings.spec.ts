import { expect, test } from '@playwright/test';

test.describe('shared membership meeting schedule', () => {
  test('homepage shows one schedule block and opens the guide', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const schedules = page.locator('[data-membership-meeting-schedule]');
    await expect(schedules).toHaveCount(1);

    const schedule = schedules.first();
    await expect(schedule.getByRole('heading', { name: 'General membership meetings' })).toBeVisible();
    await expect(schedule.locator('[data-meeting-schedule-qualification]')).toHaveCount(0);
    await expect(schedule).not.toContainText(/Reported local schedule|before traveling/);
    await expect(schedule.locator('[data-meeting-session="first-tuesday"]')).toContainText('7:00 p.m.');
    await expect(schedule.locator('[data-meeting-session="third-tuesday"]')).toContainText(
      'Board starts at 7:00 p.m.',
    );
    await expect(schedule.locator('[data-meeting-session="third-tuesday"]')).toContainText(
      'Confirm the membership meeting start time',
    );
    await expect(schedule.getByText('305 North Main Street (Route 9)')).toBeVisible();

    const intro = page.getByText('Find your next meeting, bring an idea to the lodge, or lend a hand in Lacey.');
    const details = schedule.locator('[data-meeting-details-link]');
    await expect(details).toBeVisible();
    await expect(details).toHaveAttribute('href', '/meetings/general-membership-meetings/');

    const introBox = await intro.boundingBox();
    const scheduleBox = await schedule.boundingBox();
    const learnCta = page.getByRole('main').getByRole('link', { name: 'Learning Center', exact: true });
    await expect(learnCta).toBeVisible();
    const learnBox = await learnCta.boundingBox();
    expect(introBox && scheduleBox && learnBox).toBeTruthy();
    expect((introBox?.y ?? 0) + (introBox?.height ?? 0)).toBeLessThan(scheduleBox?.y ?? 0);
    expect((scheduleBox?.y ?? 0) + (scheduleBox?.height ?? 0)).toBeLessThan(learnBox?.y ?? 0);

    await details.click();
    await expect(page).toHaveURL(/\/meetings\/general-membership-meetings\/$/);
  });

  test('Meetings index and guide each render the schedule once without a self-link on the guide', async ({
    page,
  }) => {
    await page.goto('/meetings/');
    await expect(page.locator('[data-membership-meeting-schedule]')).toHaveCount(1);
    await expect(page.locator('[data-meeting-details-link]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Your first general membership meeting' })).toBeVisible();

    await page.goto('/meetings/general-membership-meetings/');
    await expect(page.locator('[data-membership-meeting-schedule]')).toHaveCount(1);
    await expect(page.locator('[data-meeting-details-link]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Your first general membership meeting' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'When can I speak?' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'How do I bring an idea?' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Do I have to be there in person to vote?' })).toBeVisible();
    await expect(page.locator('#sources')).toContainText('Robert’s Rules of Order Newly Revised, 12th edition');
    await expect(page.locator('#sources')).toContainText('Frequently Asked Questions');
    await expect(page.locator('#sources a[href="https://robertsrules.com/"]')).toBeVisible();
    await expect(
      page.locator('#sources a[href="https://robertsrules.com/frequently-asked-questions/"]'),
    ).toBeVisible();
  });

  test('calendar shows the regular schedule apart from posted dates, in member language', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/calendar/');
    const regular = page.locator('[data-calendar-regular-schedule]');
    await expect(regular.locator('[data-membership-meeting-schedule]')).toHaveCount(1);
    await expect(regular.locator('[data-meeting-session="first-tuesday"]')).toContainText('7:00 p.m.');
    await expect(regular.locator('[data-meeting-session="third-tuesday"]')).toContainText('Confirm the membership meeting start time');
    await expect(regular).toContainText('regular meeting pattern');
    await expect(regular.locator('[data-meeting-details-link]')).toHaveAttribute('href', '/meetings/general-membership-meetings/');

    const status = page.locator('[data-live-status]');
    await expect(status).not.toHaveText('Checking for published lodge events…', { timeout: 15_000 });
    await expect(status).not.toContainText(/Firestore|Drafts stay private|occurrence/);
    await expect(page.locator('main')).not.toContainText('Lodge dates appear here when they are posted.');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow).toBe(false);
  });

  test('homepage has no empty Upcoming filler', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#events-title')).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('link', { name: 'Calendar', exact: true })).toBeVisible();
  });

  test('narrow layout keeps the schedule readable with the install banner visible', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.evaluate(() => {
      const banner = document.getElementById('install-banner');
      if (banner) banner.hidden = false;
    });

    const schedule = page.locator('[data-membership-meeting-schedule]');
    await expect(schedule).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow).toBe(false);

    const details = schedule.locator('[data-meeting-details-link]');
    await details.focus();
    await expect(details).toBeFocused();
  });
});
