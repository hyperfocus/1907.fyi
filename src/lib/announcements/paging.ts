import type { AnnouncementCategory } from '../schemas';
import { mergeById } from '../volunteers/paging';
import type { AnnouncementDoc } from './types';
import { isPubliclyVisible, sortPublicAnnouncements } from './visibility';

/** Per-request page sizes (Spark-friendly). UI loads further pages only via Load More. */
export const ANNOUNCEMENT_PAGE_SIZE = 100;

/**
 * Merge a newly loaded public page into what is already shown. Rows that are no longer
 * visible at `nowMs` (expired between pages) are dropped; pinned rows stay first.
 */
export function mergePublicAnnouncementPage(
  existing: AnnouncementDoc[],
  incoming: AnnouncementDoc[],
  nowMs = Date.now(),
): AnnouncementDoc[] {
  return sortPublicAnnouncements(mergeById(existing, incoming).filter((item) => isPubliclyVisible(item, nowMs)));
}

export function groupAnnouncementsByCategory(
  items: AnnouncementDoc[],
): Record<AnnouncementCategory, AnnouncementDoc[]> {
  const groups: Record<AnnouncementCategory, AnnouncementDoc[]> = {
    announcement: [],
    education: [],
    community: [],
  };
  for (const item of sortPublicAnnouncements(items)) {
    groups[item.category]?.push(item);
  }
  return groups;
}

export function loadedAnnouncementsNote(loadedCount: number, hasMore: boolean): string {
  const noun = loadedCount === 1 ? 'announcement' : 'announcements';
  return hasMore
    ? `Showing ${loadedCount} live ${noun}. Load more to see older ones.`
    : `Showing ${loadedCount} live ${noun}.`;
}
