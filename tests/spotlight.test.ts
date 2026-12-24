import { describe, expect, it } from 'vitest';
import type { ArticleItem } from '../src/lib/content';
import { articleSchema } from '../src/lib/schemas';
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

describe('homepage Spotlight and Updates history', () => {
  it('keeps the same guide link and label when an editor moves it into history', () => {
    const metadata = { spotlightLabel: 'Short title', featuredOn: '2026-12-24' };
    const first = selectSpotlights([article('guide', metadata)]);
    expect(first.previous).toHaveLength(0);
    expect(first.current[0]).toMatchObject({ href: '/learn/guide/', label: 'Short title' });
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
    ])).toEqual({ current: [], previous: [] });
  });

  it('requires an explicit editorial choice if more than three guides are active', () => {
    expect(() => selectSpotlights(['one', 'two', 'three', 'four'].map((slug) => article(slug)))).toThrow(/three guides/);
  });
});
