import type { ArticleItem } from './content';

/** Use published article URLs directly. Featuring a guide never publishes a notice. */
export function selectSpotlights(articles: ArticleItem[]) {
  const guides = articles
    .filter(({ entry: { data } }) => !data.draft && data.verifiedDate && data.featured !== false)
    .map(({ href, entry: { data } }) => ({
      href,
      label: data.spotlightLabel ?? data.title,
      featuredOn: data.featuredOn,
      current: data.featured === true,
    }))
    .sort((a, b) => (b.featuredOn ?? '').localeCompare(a.featuredOn ?? '') || a.label.localeCompare(b.label));

  const current = guides.filter((guide) => guide.current);
  if (current.length > 3) {
    throw new Error('Spotlight has room for three guides. Set featured to previous on a guide before adding another.');
  }
  return { current, previous: guides.filter((guide) => !guide.current) };
}
