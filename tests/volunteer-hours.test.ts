import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { articleSchema } from '../src/lib/schemas';
import { learningTopics, quickLinks } from '../src/lib/site';
import { volunteerHoursReporting as reporting } from '../src/lib/volunteer-hours';

const root = path.resolve(import.meta.dirname, '..');
const articlePath = 'src/content/articles/volunteer-hours.md';

function read(relative: string) {
  return readFileSync(path.join(root, relative), 'utf8');
}

function walk(dir: string): string[] {
  return readdirSync(path.join(root, dir)).flatMap((name) => {
    const relative = path.join(dir, name);
    return statSync(path.join(root, relative)).isDirectory() ? walk(relative) : [relative];
  });
}

describe('volunteer hours reporting destinations', () => {
  it('points at Moose International over https and opens safely', () => {
    expect(reporting.portalUrl).toBe('https://secure.mooseintl.org/MyRecord/VolunteerTime.aspx');
    expect(reporting.fallbackUrl).toBe('https://secure.mooseintl.org/MyRecord/');
    expect(reporting.appUrl).toBe('https://www.mooseintl.org/moose-membership-mobile-app/');
    expect(reporting.stores.map(({ url }) => url)).toEqual([
      'https://play.google.com/store/apps/details?id=org.mooseintl.moosemembership',
      'https://apps.apple.com/us/app/moose-membership/id1660975214',
    ]);
    expect(reporting.externalRel).toBe('noopener noreferrer');
    expect(reporting.actionLabel).toBe('Log Volunteer Hours');
    expect(reporting.newTabNotice).toMatch(/new tab/);
    expect(reporting.guideHref).toBe('/learn/volunteer-hours/');
  });

  it('states the credential and submission boundary', () => {
    expect(reporting.signInNote).toContain('never sees your user name or password');
    expect(reporting.signInNote).toContain('does not record or submit hours');
  });

  it('keeps the Moose International record URLs in one code module', () => {
    const contentDir = `${path.sep}content${path.sep}`;
    const offenders = walk('src')
      .filter((file) => !file.endsWith(path.join('lib', 'volunteer-hours.ts')))
      .filter((file) => !file.includes(contentDir))
      .filter((file) => /secure\.mooseintl\.org/i.test(read(file)));
    expect(offenders).toEqual([]);
  });

  it('lets editorial guides link only to known official Moose International sign-in pages', () => {
    const allowed = new Set([
      'https://secure.mooseintl.org/MyRecord/',
      'https://secure.mooseintl.org/MyRecord/VolunteerTime.aspx',
      'https://secure.mooseintl.org/QuickPay/',
      'https://secure.mooseintl.org/mooseonlineapplication/memberprompt.aspx',
    ]);
    const found = walk('src/content').flatMap((file) => read(file).match(/https?:\/\/secure\.mooseintl\.org[^\s)"'\]]*/gi) ?? []);
    expect(found.length).toBeGreaterThan(0);
    for (const url of found) expect(allowed, url).toContain(url);
  });

  it('renders the action through the shared component on the volunteer board only', () => {
    const users = walk('src/pages').filter((file) => read(file).includes('VolunteerHoursAction'));
    expect(users.map((file) => file.split(path.sep).join('/')).sort()).toEqual(['src/pages/volunteer/index.astro']);
    for (const file of [
      'src/pages/account/index.astro',
      'src/pages/volunteer/mine/index.astro',
      'src/pages/volunteer/opportunity/index.astro',
      'src/pages/volunteer/[slug].astro',
      'src/pages/volunteer/dashboard.astro',
    ]) {
      expect(read(file), file).not.toContain('VolunteerHoursAction');
    }
  });

  it('places the action near the top of the volunteer board', () => {
    const board = read('src/pages/volunteer/index.astro');
    const action = board.indexOf('<VolunteerHoursAction');
    expect(action).toBeGreaterThan(-1);
    expect(action).toBeLessThan(board.indexOf('data-participation-ways'));
    expect(board.match(/<VolunteerHoursAction/g)).toHaveLength(1);
  });

  it('links the guide from the Learning Center, the homepage, and the Heart of the Community profile', () => {
    expect(learningTopics.some((topic) => topic.slug === 'volunteer-hours')).toBe(true);
    expect(quickLinks.some((link) => link.href === reporting.guideHref)).toBe(true);
    expect(read('src/content/committees/heart-of-the-community.md')).toMatch(/relatedArticles: \[volunteer-hours,/);
  });
});

describe('volunteer hours guide', () => {
  const article = read(articlePath);
  const frontMatter = article.split('---')[1] ?? '';

  it('is a published, verified Learning Center article that opts into the action', () => {
    expect(frontMatter).toMatch(/^section: learning$/m);
    expect(frontMatter).toMatch(/^draft: false$/m);
    expect(frontMatter).toMatch(/^verifiedDate: "\d{4}-\d{2}-\d{2}"$/m);
    expect(frontMatter).toMatch(/^officialAction: volunteer-hours$/m);
    expect(frontMatter).toMatch(/^authority: moose-international$/m);
    expect(frontMatter).toContain('level: recommended-practice');
  });

  it('cites the official instructions and program information with pages', () => {
    expect(article).toContain(
      'https://www.mooseintl.org/wp-content/uploads/2026/01/2026-Fraternal-Recognition-Program-Volunteer-Hours.pdf',
    );
    expect(article).toContain(
      'https://www.mooseintl.org/wp-content/uploads/2025/12/2025-Fraternal-Recognition-Program-Information.pdf',
    );
    expect(article).toContain('Revised 12/18/25');
    expect(article).toContain('page 69 of 92');
    expect(article).toContain('Moose-initiated Heart of the Community Activity');
    expect(article).toContain('Lodge Volunteer Activity');
  });

  it('separates the pictured member entry window from lodge report deadlines', () => {
    expect(article).toContain('"during the current fiscal quarter or 1 week after" (p. 2)');
    expect(article).toContain('### Your window to add or update hours');
    expect(article).toContain('### The lodge\'s report deadlines');
    expect(article).toContain('These deadlines are for the lodge\'s quarterly Heart of the Community report, not for individual members.');
    expect(article).toContain('The live portal may change');
    expect(article).not.toContain('no deadline for individual members');
    expect(article).not.toMatch(/\b2027\b/);
  });

  it('explains how to reach past records without describing the unseen history screen', () => {
    expect(article).toContain('**Show Volunteer Time History**');
    expect(article).toContain('The instructions don\'t show the history screen itself.');
    expect(article).not.toContain('The instructions don\'t describe a history screen');
  });

  it('presents volunteer hours as one recognition criterion per level', () => {
    expect(article).toContain('Hours alone never earn a level');
    expect(article).toMatch(/\| Moose Preferred \| All 5 criteria \(p\. 2\) \| 10 hours, required as one of the five \|/);
    expect(article).toMatch(/\| Moose Power \| Hold Preferred, plus 5 of 8 criteria \(p\. 3\) \| 50 hours, one of the eight options \|/);
    expect(article).toMatch(/\| Moose Prestige \| Hold Power, plus 7 of 10 criteria \(p\. 5\) \| 100 hours, one of the ten options \|/);
    expect(article).toMatch(/\| Moose Platinum \| Hold Prestige, plus 8 of 10 criteria \(p\. 7\) \| 250 hours, one of the ten options \|/);
  });

  it('does not invent a partnership or treat a sign-up as hours', () => {
    expect(article).toContain('Suppose the lodge organizes a group of members to help at a local food pantry or shelter.');
    expect(article).not.toMatch(/Providence House|partnership with|the lodge partners/i);
    expect(article).toContain('A sign-up or a scheduled shift is not the same thing.');
  });

  it('validates against the article schema', () => {
    const result = articleSchema.safeParse({
      title: 'How to log your volunteer hours',
      description: 'A description long enough to satisfy the schema minimum.',
      section: 'learning',
      category: 'participation',
      pubDate: '2026-12-20',
      updatedDate: '2026-12-20',
      verifiedDate: '2026-12-20',
      draft: false,
      authority: 'moose-international',
      officialAction: 'volunteer-hours',
      sources: [{ title: 'Instructions', url: reporting.portalUrl }],
    });
    expect(result.success).toBe(true);
    expect(articleSchema.safeParse({ ...result.data, officialAction: 'something-else' }).success).toBe(false);
  });
});
