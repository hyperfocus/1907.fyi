import { expect, test, type Page } from '@playwright/test';
import { expectTextContrast } from './contrast';

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function expectReadableDiagram(page: Page, id: string) {
  const diagram = page.locator(`[data-diagram="${id}"]`);
  await expect(diagram).toBeVisible();
  const clipped = await diagram.evaluate((element) => {
    const nodes = [...element.querySelectorAll<HTMLElement>('.diagram-node, .org-tier, p, li, a')];
    return nodes.some((node) => node.scrollWidth - node.clientWidth > 1 && getComputedStyle(node).overflow !== 'visible');
  });
  expect(clipped, id).toBe(false);
}

async function expectVisibleFlowchart(page: Page, id: string) {
  const graphic = page.locator(`[data-diagram="${id}"] [data-diagram-graphic="${id}"], [data-governance-overview] [data-diagram-graphic="${id}"]`).first();
  await expect(graphic).toBeVisible();
  const visibleSvg = graphic.locator('.diagram-svg').filter({ visible: true }).locator('svg');
  await expect(visibleSvg).toHaveCount(1);
  await expect(visibleSvg.locator('path.marker, polygon, rect').first()).toBeVisible();
  const size = await visibleSvg.evaluate((svg) => ({
    client: svg.getBoundingClientRect().width,
    intrinsic: (svg as SVGSVGElement).viewBox.baseVal.width,
  }));
  expect(size.client, id).toBeLessThanOrEqual(size.intrinsic + 2);
}

const intended = [
  { path: '/learn/organization/', id: 'lodge-governance' },
  { path: '/meetings/written-new-business/', id: 'written-new-business' },
  { path: '/meetings/general-membership-meetings/', id: 'membership-meeting' },
  { path: '/learn/committee-authority/', id: 'committee-decision' },
  { path: '/learn/lodge-finances/', id: 'financial-oversight' },
  { path: '/learn/financial-review-guide/', id: 'financial-review' },
  { path: '/learn/understanding-one-moose/', id: 'one-moose' },
  { path: '/volunteer/', id: 'volunteer-participation' },
  { path: '/learn/volunteer-hours/', id: 'volunteer-participation' },
];

test.describe('educational diagrams', () => {
  test('each diagram renders on its intended page with sources and relationships', async ({ page }) => {
    await page.goto('/learn/organization/');
    await expect(page.locator('[data-diagram="lodge-governance"]')).toBeVisible();
    await expectVisibleFlowchart(page, 'lodge-governance');
    await expect(page.locator('[data-governance-overview]')).toContainText('The President appoints committee chairs');
    await expect(page.locator('[data-org-chart]')).toContainText('Participates, votes and approves lodge business');
    await expect(page.locator('[data-org-chart]')).toContainText('Not every position is elected in the same manner');
    await expect(page.locator('[data-org-chart]')).toContainText('Plan, recommend and carry out authorized work');
    await expect(page.locator('[data-connector="membership-elects"]')).toBeVisible();
    await expect(page.locator('[data-connector="board-reports"]')).toBeVisible();
    await expect(page.locator('[data-org-chart] [data-diagram-sources], [data-org-chart] .org-governance-sources')).toContainText('§§35.5, 42.1–42.2');

    await page.goto('/meetings/written-new-business/');
    const written = page.locator('[data-diagram="written-new-business"]');
    await expect(written.getByRole('heading', { name: 'Written New Business' })).toBeVisible();
    await expectVisibleFlowchart(page, 'written-new-business');
    await expect(written.locator('.diagram-svg').filter({ visible: true }).locator('polygon')).toHaveCount(1);
    await expect(written).toContainText('Membership decision');
    await expect(written).toContainText('required?');
    await expect(written).toContainText('A Board report does not guarantee approval or a vote on a particular date.');
    await expect(page.getByRole('heading', { level: 2, name: 'The process at a glance' })).toBeVisible();
    await expect(page.locator('article')).toContainText('The diagram above is the sequence.');

    await page.goto('/meetings/general-membership-meetings/');
    await expect(page.locator('[data-membership-meeting-schedule]')).toBeVisible();
    const meeting = page.locator('[data-diagram="membership-meeting"]');
    await expect(meeting).toContainText('grouped summary of the standard agenda');
    await expectVisibleFlowchart(page, 'membership-meeting');
    await expect(meeting.getByRole('link', { name: 'New Business', exact: true })).toHaveAttribute('href', '/meetings/written-new-business/');
    await expect(meeting).not.toContainText('Next on the agenda');

    await page.goto('/learn/committee-authority/');
    const decision = page.locator('[data-diagram="committee-decision"]');
    await expect(decision).toContainText('What does the committee want to do?');
    await expectVisibleFlowchart(page, 'committee-decision');
    await expect(decision).toContainText('Routine planning');
    await expect(decision).toContainText('Already authorized');
    await expect(decision).toContainText('New or changed activity');
    await expect(decision).toContainText('approved operating plan');
    await expect(page.locator('table')).toContainText('Buying personal property or equipment over $10,000');

    await page.goto('/learn/lodge-finances/');
    const finance = page.locator('[data-diagram="financial-oversight"]');
    await expectVisibleFlowchart(page, 'financial-oversight');
    await expect(finance).toContainText('Treasurer');
    await expect(finance).toContainText('Three Trustees');
    await expect(finance).toContainText('performs its own review');
    await expect(finance).toContainText('Independent monthly review');
    await expect(finance).toContainText('Administrator’s financial report is distinct');
    await expect(finance).toContainText('All three sign the report');

    await page.goto('/learn/financial-review-guide/');
    await expect(page.locator('[data-diagram="financial-review"]')).toContainText('All three sign the report');
    await expect(page.locator('[data-diagram="financial-review"]')).toContainText('within ten days');
    await expect(page.locator('[data-diagram="financial-oversight"]')).toHaveCount(0);

    await page.goto('/learn/understanding-one-moose/');
    const moose = page.locator('[data-diagram="one-moose"]');
    await expectVisibleFlowchart(page, 'one-moose');
    await expect(moose).toContainText('Equal lodge membership rights');
    await expect(moose).toContainText('Eligible women may join');
    await expect(moose).toContainText('Eligible men may join');
    await expect(moose).toContainText('do not provide extra votes');
    await expect(page.locator('.prose figure')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Women of the Moose' }).first()).toBeVisible();

    await page.goto('/volunteer/');
    const board = page.locator('[data-volunteer-board]');
    const diagram = page.locator('[data-diagram="volunteer-participation"]');
    await expect(board).toBeVisible();
    await expect(diagram).toBeVisible();
    await expectVisibleFlowchart(page, 'volunteer-participation');
    const order = await page.evaluate(() => {
      const live = document.querySelector('[data-volunteer-board]');
      const figure = document.querySelector('[data-diagram="volunteer-participation"]');
      return live && figure ? live.compareDocumentPosition(figure) & Node.DOCUMENT_POSITION_FOLLOWING : 0;
    });
    expect(order).toBeTruthy();
    await expect(diagram).toContainText('1907.fyi does not record, submit or confirm official Moose International volunteer hours.');
    await expect(diagram).toContainText('Signing up on 1907.fyi is not required');
    await expect(page.locator('[data-volunteer-hours-action]')).toHaveCount(1);

    await page.goto('/learn/volunteer-hours/');
    await expect(page.locator('[data-diagram="volunteer-participation"]')).toContainText('Moose International');
    await expect(page.locator('[data-volunteer-hours-action="full"]')).toHaveCount(1);
  });

  test('unrelated pages do not show the educational diagrams', async ({ page }) => {
    for (const path of ['/', '/learn/', '/meetings/meeting-agendas/', '/account/', '/learn/officer-responsibilities/']) {
      await page.goto(path);
      await expect(page.locator('[data-diagram]'), path).toHaveCount(0);
    }
    await page.goto('/meetings/meeting-agendas/');
    await expect(page.locator('a[href="/meetings/general-membership-meetings/#membership-meeting-diagram"]')).toBeVisible();
  });

  test('diagrams remain usable at 320px in light and dark themes, including print', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      for (const item of intended) {
        await page.goto(item.path);
        await expectReadableDiagram(page, item.id);
        await expectNoHorizontalOverflow(page);
      }
    }

    await page.goto('/meetings/written-new-business/');
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('[data-diagram="written-new-business"]')).toBeVisible();
    await expect(page.locator('[data-diagram="written-new-business"] [data-diagram-sources]')).toContainText('§42.8');
  });

  test('linked diagram headings stay below the sticky header', async ({ page }) => {
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto('/meetings/written-new-business/#written-new-business-diagram');
      const heading = page.locator('#written-new-business-diagram');
      await expect(heading).toBeVisible();
      const clear = await heading.evaluate((el) => {
        const header = document.querySelector('header.sticky');
        const headingBox = el.getBoundingClientRect();
        const headerBox = header?.getBoundingClientRect();
        return {
          headingTop: headingBox.top,
          headerBottom: headerBox?.bottom ?? 0,
        };
      });
      expect(clear.headingTop, `${viewport.width}px`).toBeGreaterThanOrEqual(clear.headerBottom - 1);

      await page.goto('/meetings/general-membership-meetings/#membership-meeting-diagram');
      const meetingHeading = page.locator('#membership-meeting-diagram');
      await expect(meetingHeading).toBeVisible();
      const meetingClear = await meetingHeading.evaluate((el) => {
        const header = document.querySelector('header.sticky');
        return {
          headingTop: el.getBoundingClientRect().top,
          headerBottom: header?.getBoundingClientRect().bottom ?? 0,
        };
      });
      expect(meetingClear.headingTop, `${viewport.width}px meeting`).toBeGreaterThanOrEqual(meetingClear.headerBottom - 1);
    }
  });

  test('organization chart tracing still works with the governance notes', async ({ page }) => {
    await page.goto('/learn/organization/');
    await page.getByLabel('Trace a role').selectOption('president');
    await expect(page.locator('[data-trace-summary]')).toContainText('President');
    await expect(page.locator('[data-org-chart] [data-node="president"]')).toHaveAttribute('data-trace', 'self');
  });

  test('educational diagram text meets WCAG AA contrast in light, dark and print', async ({ page }) => {
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme, media: 'screen' });
      for (const item of intended) {
        await page.goto(item.path);
        const root = item.id === 'lodge-governance' ? '[data-governance-overview]' : `[data-diagram="${item.id}"]`;
        await expect(page.locator(root)).toBeVisible();
        await expectTextContrast(page, root, `${item.path} ${theme}`);
        if (item.id === 'lodge-governance') {
          await expectTextContrast(page, '[data-org-chart]', `/learn/organization/ chart ${theme}`);
        }
      }
    }

    await page.goto('/learn/organization/');
    await page.emulateMedia({ media: 'print' });
    await expectTextContrast(page, '[data-governance-overview]', 'governance overview print');
    await expectTextContrast(page, '[data-org-chart]', 'organization chart print');
  });
});

test.describe('educational diagrams without JavaScript', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 720 } });

  test('diagrams render as selectable text without scripts', async ({ page }) => {
    await page.goto('/meetings/written-new-business/');
    await expect(page.locator('[data-diagram="written-new-business"]')).toContainText('Prepare a written proposal');
    await page.goto('/learn/organization/');
    await expect(page.locator('[data-org-chart]')).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});
