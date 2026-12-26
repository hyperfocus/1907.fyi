import { expect, test, type Page } from '@playwright/test';
import { expectTextContrast } from './contrast';

const committeeIds = [
  'membership',
  'application-review',
  'financial-review',
  'moose-charities',
  'activities',
  'heart-of-the-community',
  'communications',
  'moose-legion',
  'loss-prevention',
  'government-relations',
  'ritual',
];

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe('committee directory', () => {
  test('search and interest filters narrow the list and sync the URL', async ({ page }) => {
    await page.goto('/get-involved/committees/');
    const cards = page.locator('[data-committee-card]');
    const status = page.locator('[data-committee-status]');
    await expect(cards).toHaveCount(11);
    await expect(status).toHaveText('Showing all 11 committees');

    await page.getByRole('radio', { name: 'Keep the lodge safe' }).check();
    await expect(page.locator('[data-committee-card]:visible')).toHaveCount(1);
    await expect(page.locator('[data-committee-card="loss-prevention"]')).toBeVisible();
    await expect(page).toHaveURL(/interest=safety/);

    await page.getByRole('radio', { name: 'Show all' }).check();
    await page.getByLabel('Search committees').fill('newsletter');
    await expect(page.locator('[data-committee-card]:visible')).toHaveCount(1);
    await expect(page.locator('[data-committee-card="communications"]')).toBeVisible();
    await expect(status).toHaveText('Showing 1 of 11 committees');
    await expect(page).toHaveURL(/q=newsletter/);

    await page.getByLabel('Search committees').fill('zzzz');
    await expect(page.locator('[data-committee-empty]')).toBeVisible();
    await page.getByRole('button', { name: 'Show all committees' }).click();
    await expect(page.locator('[data-committee-card]:visible')).toHaveCount(11);
    await expect(page.getByLabel('Search committees')).toBeFocused();
  });

  test('restores filters from the URL', async ({ page }) => {
    await page.goto('/get-involved/committees/?interest=records');
    await expect(page.getByRole('radio', { name: 'Review records carefully' })).toBeChecked();
    await expect(page.locator('[data-committee-card]:visible')).toHaveCount(2);
  });

  test('interest filters work from the keyboard', async ({ page }) => {
    await page.goto('/get-involved/committees/');
    await page.getByRole('radio', { name: 'Show all' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-committee-card]:visible')).not.toHaveCount(11);
  });
});

test.describe('committee profiles', () => {
  test('every committee has an addressable profile with labeled, cited statements', async ({ page }) => {
    for (const id of committeeIds) {
      const response = await page.goto(`/get-involved/committees/${id}/`);
      expect(response?.status(), id).toBe(200);
      await expect(page.locator(`[data-committee-profile="${id}"]`)).toBeVisible();
      await expect(page.locator('h1')).toContainText('Committee');
      await expect(page.locator('#requirements ~ div [data-citation]').first()).toContainText('General Laws §');
      await expect(page.locator('#sources')).toBeVisible();
    }
  });

  test('Loss Prevention shows both Trustee structures', async ({ page }) => {
    await page.goto('/get-involved/committees/loss-prevention/');
    await expect(page.locator('[data-model="three-trustees"]')).toContainText('One Year Trustee chairs');
    await expect(page.locator('[data-model="one-trustee"]')).toContainText('two members appointed by the President');
  });

  test('Application Review explains where the handbook differs', async ({ page }) => {
    await page.goto('/get-involved/committees/application-review/');
    const difference = page.getByRole('region', { name: 'Where the sources differ' });
    await expect(difference).toContainText('Follow the General Laws');
    await expect(page.getByRole('region', { name: 'At Lacey Moose Lodge #1907' })).toContainText('Committee rosters, chairs and assignments are not published here');
  });

  test('a directory card leads to its profile and the profile links onward', async ({ page }) => {
    await page.goto('/get-involved/committees/');
    await page.getByRole('link', { name: 'Ritual', exact: true }).click();
    await expect(page).toHaveURL(/\/get-involved\/committees\/ritual\/$/);
    await page.getByRole('link', { name: /Previous committee/ }).click();
    await expect(page).toHaveURL(/government-relations\/$/);
    await page.getByRole('link', { name: 'Committees', exact: true }).first().click();
    await expect(page).toHaveURL(/\/get-involved\/committees\/$/);
  });
});

test.describe('organization chart', () => {
  test('tracing a role highlights its connections and lists them', async ({ page }) => {
    await page.goto('/learn/organization/');
    await page.getByLabel('Trace a role').selectOption('chaplain');
    const summary = page.locator('[data-trace-summary]');
    await expect(summary).toContainText('Chaplain');
    await expect(summary).toContainText('Serves on Financial Review, but not as its chair');
    await expect(page.locator('[data-org-chart] [data-node="chaplain"]')).toHaveAttribute('data-trace', 'self');
    await expect(page.locator('[data-org-chart] [data-node="financial-review"]')).toHaveAttribute('data-trace', 'related');
    await expect(page.locator('[data-org-chart] [data-node="ritual"]')).toHaveAttribute('data-trace', 'dim');
    await summary.getByRole('link', { name: 'Financial Review' }).click();
    await expect(page).toHaveURL(/#org-financial-review$/);
  });

  test('the Trustee structure switch shows only the chosen rules', async ({ page }) => {
    await page.goto('/learn/organization/');
    const chart = page.locator('[data-org-chart]');
    await expect(page.getByRole('radio', { name: 'Three Trustees' })).toBeChecked();
    await expect(chart.locator('[data-model="three-trustees"]').first()).toBeVisible();
    await expect(chart.locator('[data-model="one-trustee"]').first()).toBeHidden();
    await page.getByRole('radio', { name: 'Show both' }).check();
    await expect(chart.locator('[data-model="three-trustees"]').first()).toBeVisible();
    await expect(chart.locator('[data-model="one-trustee"]').first()).toBeVisible();
    await page.getByRole('radio', { name: 'One Trustee' }).check();
    await expect(chart.locator('[data-model="three-trustees"]').first()).toBeHidden();
    await expect(chart.locator('[data-model="one-trustee"]').first()).toBeVisible();
    await page.getByLabel('Trace a role').selectOption('loss-prevention');
    await expect(page.locator('[data-trace-summary]')).not.toContainText('One Year Trustee');
  });

  test('every relationship on the chart also appears in the directory at both ends', async ({ page }) => {
    await page.goto('/learn/organization/');
    const data = JSON.parse((await page.locator('[data-org-data]').textContent()) ?? '{}') as {
      relationships: { id: string; from: string; to: string }[];
    };
    expect(data.relationships.length).toBeGreaterThan(20);
    const chartIds = await page
      .locator('[data-org-chart] [data-relationship], [data-org-chart] [data-relationships]')
      .evaluateAll((elements) =>
        elements.flatMap((element) => ((element as HTMLElement).dataset.relationship ?? (element as HTMLElement).dataset.relationships ?? '').split(' ')),
      );
    for (const relation of data.relationships) {
      expect(chartIds, relation.id).toContain(relation.id);
      for (const end of [relation.from, relation.to]) {
        await expect(page.locator(`#org-${end} [data-relationship="${relation.id}"]`), `${relation.id} at ${end}`).toHaveCount(1);
      }
    }
  });

  for (const width of [390, 1440]) {
    test(`fits a ${width}px viewport in both themes`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
        await page.goto('/learn/organization/');
        await expect(page.locator('[data-org-chart]')).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await page.goto('/get-involved/committees/financial-review/');
        await expectNoHorizontalOverflow(page);
      }
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`keeps organization chart text at WCAG AA contrast in ${theme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/learn/organization/');
      await expect(page.locator('[data-org-chart] .org-chip').first()).toBeVisible();
      await expectTextContrast(page, '[data-org-chart]', `organization chart ${theme}`);
      await expectTextContrast(page, '[data-governance-overview]', `governance overview ${theme}`);
    });
  }

  test('keeps organization chart text at WCAG AA contrast while tracing a role', async ({ page }) => {
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/learn/organization/');
      await page.getByLabel('Trace a role').selectOption('president');
      await expect(page.locator('[data-org-chart]')).toHaveAttribute('data-tracing', '');
      await expect(page.locator('[data-org-chart] .org-chip[data-trace="on"]').first()).toBeVisible();
      await expectTextContrast(page, '[data-org-chart]', `organization chart tracing ${theme}`);
    }
  });

  test('keeps organization chart text at WCAG AA contrast in print', async ({ page }) => {
    await page.goto('/learn/organization/');
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('[data-org-chart]')).toBeVisible();
    await expectTextContrast(page, '[data-org-chart]', 'organization chart print');
  });
});

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 720 } });

  test('the chart, directory and every committee card are readable', async ({ page }) => {
    await page.goto('/learn/organization/');
    await expect(page.locator('[data-org-chart]')).toBeVisible();
    await expect(page.locator('[data-org-controls]')).toBeHidden();
    await expect(page.locator('[data-org-chart] [data-model="three-trustees"]').first()).toBeVisible();
    await expect(page.locator('[data-org-chart] [data-model="one-trustee"]').first()).toBeVisible();
    await expect(page.locator('[data-directory-node]')).toHaveCount(26);
    await expectNoHorizontalOverflow(page);

    await page.goto('/get-involved/committees/');
    await expect(page.locator('[data-committee-card]:visible')).toHaveCount(11);
    await expect(page.locator('[data-committee-controls]')).toBeHidden();
    await expectNoHorizontalOverflow(page);
  });
});
