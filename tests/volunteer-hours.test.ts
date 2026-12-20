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
    expect(reporting.externalRel).toBe('noopener noreferrer');
    expect(reporting.actionLabel).toBe('Log Volunteer Hours');
    expect(reporting.newTabNotice).toMatch(/new tab/);
    expect(reporting.guideHref).toBe('/learn/volunteer-hours/');
  });

  it('states the credential and submission boundary', () => {
    expect(reporting.signInNote).toContain('never sees your user name or password');
    expect(reporting.signInNote).toContain('does not record or submit hours');
  });

  it('keeps the Moose International record URLs in one module', () => {
    const offenders = walk('src')
      .filter((file) => !file.endsWith(path.join('lib', 'volunteer-hours.ts')))
      .filter((file) => /secure\.mooseintl\.org/i.test(read(file)));
    expect(offenders).toEqual([]);
  });

  it('renders the action only through the shared component on the agreed pages', () => {
    const users = walk('src/pages').filter((file) => read(file).includes('VolunteerHoursAction'));
    expect(users.map((file) => file.split(path.sep).join('/')).sort()).toEqual([
      'src/pages/account/index.astro',
      'src/pages/volunteer/index.astro',
      'src/pages/volunteer/mine/index.astro',
      'src/pages/volunteer/opportunity/index.astro',
    ]);
    expect(read('src/pages/volunteer/[slug].astro')).not.toContain('VolunteerHoursAction');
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

  it('does not invent an individual deadline or a partnership', () => {
    expect(article).toContain('The sources set no deadline for individual members.');
    expect(article).toContain('This is an illustration only. It does not describe an actual partnership or event.');
    expect(article).toContain('A sign-up or a scheduled shift is not the same thing.');
    expect(article).not.toMatch(/must log (your )?hours (by|within)/i);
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
