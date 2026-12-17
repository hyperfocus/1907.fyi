import type { ResolvedSavedItem, SavedItemType } from './types';

/** Stable key for matching a calendar bookmark to one occurrence. */
export function calendarBookmarkKey(
  sourceId: string,
  occurrenceId: string | null | undefined,
): string {
  return occurrenceId ? `${sourceId}:${occurrenceId}` : `${sourceId}:`;
}

/**
 * True only when a calendar bookmark targets this exact occurrence.
 * A bookmark without an occurrence date does not mark every date in the series.
 */
export function isCalendarOccurrenceBookmarked(
  sourceId: string,
  occurrenceDate: string,
  bookmarks: Iterable<{ type: SavedItemType | string; sourceId: string; occurrenceId: string | null }>,
): boolean {
  const expected = calendarBookmarkKey(sourceId, occurrenceDate);
  for (const bookmark of bookmarks) {
    if (bookmark.type !== 'calendar') continue;
    if (calendarBookmarkKey(bookmark.sourceId, bookmark.occurrenceId) === expected) return true;
  }
  return false;
}

/** Replace or append a saved-items page without dropping rows on full refresh. */
export function mergeSavedItemPages(
  existing: readonly ResolvedSavedItem[],
  page: readonly ResolvedSavedItem[],
  append: boolean,
): { items: ResolvedSavedItem[]; ids: Set<string> } {
  if (!append) {
    return {
      items: [...page],
      ids: new Set(page.map((item) => item.id)),
    };
  }

  const ids = new Set(existing.map((item) => item.id));
  const items = [...existing];
  for (const item of page) {
    if (ids.has(item.id)) continue;
    ids.add(item.id);
    items.push(item);
  }
  return { items, ids };
}

export function compareSchedule(
  a: { startDate: string; startTime?: string | null; title?: string },
  b: { startDate: string; startTime?: string | null; title?: string },
): number {
  return (
    a.startDate.localeCompare(b.startDate) ||
    (a.startTime || '').localeCompare(b.startTime || '') ||
    (a.title || '').localeCompare(b.title || '')
  );
}
