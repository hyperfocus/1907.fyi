import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import { articleSchema, resourceSchema } from '../src/lib/schemas';
import { learningTopics, resourceGroups } from '../src/lib/site';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');
const officialUrl = 'https://www.mooseintl.org/wp-content/uploads/2025/08/2025-Social-Quarters-Rules-Regulations.pdf';

describe('Social Quarters rules guide', () => {
  const { data, content } = matter(read('src/content/articles/social-quarters.md'));

  it('is a valid, published, verified Learning Center article', () => {
    expect(articleSchema.safeParse(data).success).toBe(true);
    expect(data.draft).toBe(false);
    expect(data.verifiedDate).toBe('2026-12-22');
    expect(data.authority).toBe('moose-international');
    expect(learningTopics.some((topic) => topic.slug === 'social-quarters')).toBe(true);
  });

  it('cites the August 2025 edition at its official address', () => {
    expect(data.sources).toEqual([expect.objectContaining({ publisher: 'Moose International', url: officialUrl })]);
    expect(data.sources[0].title).toContain('Revised August 2025');
    expect(content).toContain('revised in August 2025');
    expect(content).toContain(officialUrl);
  });

  it('cites every one of the 18 rules and the closing provisions', () => {
    const cited = new Set<number>();
    for (const match of content.matchAll(/\(Rules? (\d+)(?: and (\d+))?\)/g)) {
      cited.add(Number(match[1]));
      if (match[2]) cited.add(Number(match[2]));
    }
    expect([...cited].sort((a, b) => a - b)).toEqual(Array.from({ length: 18 }, (_, index) => index + 1));
    expect(content).toContain('entitled to a hearing before the Board of Officers (closing provisions)');
  });

  it('leaves minors, hours and dress code to the Board without inventing local choices', () => {
    const table = content.slice(content.indexOf('## What the Board of Officers decides'));
    for (const row of ['| 9 |', '| 13 |', '| 14 |']) expect(table).toContain(row);
    expect(data.authorityNotes.find((note: { level: string }) => note.level === 'lodge-bylaws')?.summary).toMatch(/Rule 9.*Rule 13.*Rule 14/);
    expect(content).not.toMatch(/\b\d{1,2}(?::\d{2})?\s?(?:a\.m\.|p\.m\.|am|pm)\b/i);
    expect(content).not.toMatch(/minors (?:are|may be) admitted (?:until|after|before)|dress code (?:is|requires|bans)/i);
  });

  it('does not reproduce the official document', () => {
    expect(content).not.toContain('It shall be the duty of the Board of Officers');
    expect(content).not.toContain('shall be according to guidelines established by the Board of Officers');
  });
});

describe('Social Quarters resource', () => {
  const { data, content } = matter(read('src/content/resources/social-quarters-rules.md'));

  it('links the official document in its own Resource Center group', () => {
    expect(resourceSchema.safeParse(data).success).toBe(true);
    expect(data.draft).toBe(false);
    expect(data.category).toBe('social-quarters');
    expect(data.externalUrl).toBe(officialUrl);
    expect(resourceGroups.map((group) => group.id)).toContain('social-quarters');
    expect(content).toContain('/learn/social-quarters/');
  });

  it('is linked from the document guide and new member orientation', () => {
    const guide = read('src/components/ResourceDocumentGuide.astro');
    expect(guide).toContain(officialUrl);
    expect(guide).toContain('href="/learn/social-quarters/"');
    expect(read('src/content/articles/new-member-orientation.md')).toContain('(/learn/social-quarters/)');
  });
});

describe('Resource Center', () => {
  it('hides groups with no published resource instead of listing gaps', () => {
    const page = read('src/pages/resources/index.astro');
    expect(page).not.toContain('EmptyState');
    expect(page).not.toMatch(/will be linked here|not yet available|stay offline/i);
    for (const group of resourceGroups) expect(Object.keys(group).sort()).toEqual(['id', 'title']);
  });

  it('has no placeholder that asks for a local bylaws document', () => {
    expect(existsSync(path.join(root, 'src/content/resources/lodge-bylaws.md'))).toBe(false);
  });
});

describe('three-Trustee structure', () => {
  it('leads with the three-Trustee rules where the structure matters', () => {
    const officers = read('src/content/articles/officer-responsibilities.md');
    expect(officers).toContain('Lacey Moose Lodge #1907 has three Trustees.');
    expect(officers).toContain('The One Year Trustee chairs that committee (§§40.1–40.3, pp. 69–70).');
    expect(read('src/content/committees/loss-prevention.md')).toContain('Lacey Moose Lodge #1907 has three Trustees, so the One Year Trustee chairs.');
    const quorum = read('src/content/articles/quorum-requirements.md');
    expect(quorum).toContain('Lacey Moose Lodge #1907 has three Trustees, so these are its numbers:');
    expect(quorum).toContain('| Board of Officers | 5 elected officers |');
    expect(quorum).toContain('| Membership | 7 qualified members |');
    expect(read('src/components/organization/OrganizationExplorer.astro')).toContain("checked={trustee === 'three-trustees'}");
  });

  it('no longer says the Trustee structure is unconfirmed', () => {
    const files = readdirSync(path.join(root, 'src/content/articles')).map((name) => `src/content/articles/${name}`);
    for (const file of [...files, 'src/content/committees/loss-prevention.md', 'src/components/organization/OrganizationExplorer.astro']) {
      expect(read(file), file).not.toMatch(/(?:has not|not) (?:been )?confirmed which (?:Trustee )?structure|which structure Lacey/i);
    }
  });
});

describe('local bylaws', () => {
  it('explains bylaws generically without requesting or announcing a local document', () => {
    const published = readdirSync(path.join(root, 'src/content/articles'))
      .map((name) => `src/content/articles/${name}`)
      .filter((file) => matter(read(file)).data.draft === false);
    for (const file of [...published, 'src/components/ResourceDocumentGuide.astro', 'src/lib/site.ts', 'src/lib/content.ts']) {
      const text = read(file);
      expect(text, file).not.toMatch(/(?:has|have) no (?:local )?bylaws|no bylaws of its own|bylaws are not available/i);
      expect(text, file).not.toMatch(/(?:ask|from) the administrator[^.\n]*bylaws|bylaws will be linked|the lodge bylaws set/i);
    }
    expect(read('src/components/ResourceDocumentGuide.astro')).toContain('Each lodge adopts bylaws consistent with the laws of The Moose.');
  });
});
