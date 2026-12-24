import type { AnnouncementEntry, ArticleItem, Listed } from './content';

type Featurable = ArticleItem | Listed<AnnouncementEntry>;

export type SpotlightKind = 'guide' | 'update';

/**
 * Use published URLs directly. Featuring a guide or a website update never publishes a notice. Spotlight holds three
 * items, and at most one of them may be an update. An update follows guides selected on the same date so board and
 * election guides keep the first places, above the mobile navigation bar.
 */
export function selectSpotlights(articles: ArticleItem[], updates: Listed<AnnouncementEntry>[] = []) {
  const entries: { item: Featurable; kind: SpotlightKind }[] = [
    ...articles.map((item) => ({ item, kind: 'guide' as const })),
    ...updates.map((item) => ({ item, kind: 'update' as const })),
  ];
  const items = entries
    .filter(({ item: { entry: { data } } }) => !data.draft && data.verifiedDate && data.featured !== false)
    .map(({ item: { href, entry: { data } }, kind }) => ({
      href,
      label: data.spotlightLabel ?? data.title,
      featuredOn: data.featuredOn,
      current: data.featured === true,
      kind,
    }))
    .sort(
      (a, b) =>
        (b.featuredOn ?? '').localeCompare(a.featuredOn ?? '') ||
        Number(a.kind === 'update') - Number(b.kind === 'update') ||
        a.label.localeCompare(b.label),
    );

  const current = items.filter((item) => item.current);
  if (current.length > 3) {
    throw new Error('Spotlight has room for three items. Set featured to previous on one before adding another.');
  }
  if (current.filter((item) => item.kind === 'update').length > 1) {
    throw new Error('Spotlight has room for one website update. Set featured to previous on the older update.');
  }
  return { current, previous: items.filter((item) => !item.current) };
}
