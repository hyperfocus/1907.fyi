import { describe, expect, it } from 'vitest';
import type { AnnouncementEntry, ArticleItem, Listed } from '../src/lib/content';
import { announcementSchema, articleSchema } from '../src/lib/schemas';
import { selectSpotlights } from '../src/lib/spotlight';

function article(slug: string, overrides: Record<string, unknown> = {}): ArticleItem {
  const data = articleSchema.parse({
    title: 'Member guide',
    description: 'A published Learning Center guide.',
    section: 'learning',
    category: 'orientation',
    authority: 'site-editorial',
    pubDate: '2026-12-16',
    updatedDate: '2026-12-16',
    verifiedDate: '2026-12-16',
    draft: false,
    featured: true,
    ...overrides,
  });
  return { slug, href: `/learn/${slug}/`, entry: { id: slug, data } };
}

function update(slug: string, overrides: Record<string, unknown> = {}): Listed<AnnouncementEntry> {
  const data = announcementSchema.parse({
    title: 'Website update',
    description: 'A reviewed update about the independent website.',
    category: 'announcement',
    origin: 'independent',
    pubDate: '2026-12-24',
    updatedDate: '2026-12-24',
    verifiedDate: '2026-12-24',
    draft: false,
    featured: true,
    featuredOn: '2026-12-24',
    ...overrides,
  });
  return { slug, href: `/updates/${slug}/`, entry: { id: slug, data } };
}

describe('homepage Spotlight and Updates history', () => {
  it('keeps the same guide link and label when an editor moves it into history', () => {
    const metadata = { spotlightLabel: 'Short title', featuredOn: '2026-12-24' };
    const first = selectSpotlights([article('guide', metadata)]);
    expect(first.previous).toHaveLength(0);
    expect(first.current[0]).toMatchObject({ href: '/learn/guide/', label: 'Short title', kind: 'guide' });
    const later = selectSpotlights([
      article('older', { featured: 'previous' }),
      article('guide', { ...metadata, featured: 'previous' }),
    ]);
    expect(later.current).toHaveLength(0);
    expect(later.previous[0]).toEqual({ ...first.current[0], current: false });
    expect(later.previous[1]?.label).toBe('Member guide');
  });

  it('excludes drafts and guides that have no selection, including in preview builds', () => {
    expect(selectSpotlights([
      article('draft', { draft: true }),
      article('retired-draft', { draft: true, featured: 'previous', verifiedDate: undefined }),
      article('ordinary', { featured: undefined }),
    ], [update('draft-update', { draft: true }), update('ordinary-update', { featured: undefined })])).toEqual({
      current: [],
      previous: [],
    });
  });

  it('requires an explicit editorial choice if more than three items are active', () => {
    expect(() => selectSpotlights(['one', 'two', 'three', 'four'].map((slug) => article(slug)))).toThrow(/three items/);
    expect(() =>
      selectSpotlights(['one', 'two', 'three'].map((slug) => article(slug)), [update('registry')]),
    ).toThrow(/three items/);
  });

  it('features one reviewed website update after the guides selected on the same date', () => {
    const { current } = selectSpotlights(
      [
        article('officer-responsibilities', { spotlightLabel: 'Board roles and duties', featuredOn: '2026-12-24' }),
        article('elections', { spotlightLabel: 'Discussing lodge elections', featuredOn: '2026-12-24' }),
      ],
      [update('volunteer-skills-registry', { spotlightLabel: 'Volunteer Skills Registry' })],
    );
    expect(current.map(({ href, kind }) => [href, kind])).toEqual([
      ['/learn/officer-responsibilities/', 'guide'],
      ['/learn/elections/', 'guide'],
      ['/updates/volunteer-skills-registry/', 'update'],
    ]);
  });

  it('allows only one current update and keeps earlier updates in history', () => {
    expect(() => selectSpotlights([], [update('first'), update('second')])).toThrow(/one website update/);
    const { current, previous } = selectSpotlights([], [update('first', { featured: 'previous' }), update('second')]);
    expect(current.map(({ href }) => href)).toEqual(['/updates/second/']);
    expect(previous).toEqual([expect.objectContaining({ href: '/updates/first/', kind: 'update', current: false })]);
  });
});
