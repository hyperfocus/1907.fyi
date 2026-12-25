import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

function frontmatter(file: string) {
  const text = readFileSync(file, 'utf8');
  return text.split(/^---\r?$/m)[1] ?? '';
}

function markdownIn(directory: string) {
  return existsSync(directory)
    ? readdirSync(directory)
        .filter((name) => name.endsWith('.md'))
        .map((name) => path.join(directory, name))
    : [];
}

const applicationCollections = ['announcements', 'events', 'volunteers'];

describe('demonstration fixtures', () => {
  const fixtures = ['events', 'volunteers'].flatMap((collection) =>
    markdownIn(path.join(root, 'tests/fixtures/content', collection)),
  );

  it('keeps demonstration records as isolated test fixtures', () => {
    expect(fixtures.length).toBeGreaterThan(0);
    for (const file of fixtures) expect(frontmatter(file), path.relative(root, file)).toMatch(/^demonstration: true\r?$/m);
  });

  it('keeps every fixture in draft', () => {
    const published = fixtures.filter((file) => !/^draft: true\r?$/m.test(frontmatter(file)));
    expect(published.map((file) => path.relative(root, file))).toEqual([]);
  });

  it('keeps demonstration and template records out of the application content', () => {
    const files = applicationCollections.flatMap((collection) => markdownIn(path.join(root, 'src/content', collection)));
    const leftovers = files.filter(
      (file) => /^(demonstration|template)-/.test(path.basename(file)) || /^demonstration: true\r?$/m.test(frontmatter(file)),
    );
    expect(leftovers.map((file) => path.relative(root, file))).toEqual([]);
  });

  it('keeps authoring templates outside the content collections', () => {
    for (const template of ['announcements/lodge-announcement.md', 'events/community-event.md', 'volunteers/volunteer-opportunity.md']) {
      expect(existsSync(path.join(root, 'content-templates', template)), template).toBe(true);
    }
  });

  it('no longer generates a demonstration calendar feed or demonstration form', () => {
    expect(existsSync(path.join(root, 'src/pages/calendar/demonstration.ics.ts'))).toBe(false);
    expect(existsSync(path.join(root, 'src/components/DemoForm.astro'))).toBe(false);
  });

  it('redirects retired demonstration URLs', () => {
    const firebase = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    const redirects: { source?: string; regex?: string; destination: string; type: number }[] = firebase.hosting.redirects;
    const target = (url: string) =>
      redirects.find(
        (rule) => rule.source === url || (rule.regex !== undefined && new RegExp(rule.regex).test(url)),
      );
    expect(target('/calendar/demonstration.ics')).toMatchObject({ destination: '/calendar/', type: 301 });
    for (const slug of ['member-social', 'house-committee', 'officers-listing']) {
      expect(target(`/calendar/demonstration-${slug}/`)).toMatchObject({ destination: '/calendar/', type: 301 });
    }
    for (const slug of ['hall-cleanup', 'kitchen-setup', 'raffle-table', 'food-drive', 'banner-project', 'facility-check', 'general-help', 'cancelled-request']) {
      expect(target(`/volunteer/demonstration-${slug}/`)).toMatchObject({ destination: '/volunteer/', type: 301 });
    }
    expect(target('/volunteer/mine/')).toBeUndefined();
  });
});
