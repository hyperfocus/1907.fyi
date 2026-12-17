import { isPubliclyVisible } from '../announcements/visibility';
import { formatWhen, isUpcoming } from '../dates';
import { announcementDetailHref, getAnnouncement } from '../firebase/announcements';
import { eventDetailHref, getCalendarEvent } from '../firebase/calendar-events';
import { getVolunteerOpportunity, opportunityDetailHref } from '../firebase/volunteer-opportunities';
import type { ArticleCatalogEntry, ResolvedSavedItem, SavedItemDoc } from './types';

export async function resolveSavedItem(
  item: SavedItemDoc,
  articleCatalog: ReadonlyMap<string, ArticleCatalogEntry>,
): Promise<ResolvedSavedItem> {
  const base = {
    id: item.id,
    type: item.type,
    sourceId: item.sourceId,
    occurrenceId: item.occurrenceId ?? null,
    savedAt: item.savedAt,
  };

  try {
    switch (item.type) {
      case 'article': {
        const article = articleCatalog.get(item.sourceId);
        if (!article) {
          return {
            ...base,
            available: false,
            title: 'Saved article',
            href: null,
            detail: null,
            unavailableReason: 'This article is no longer published on the site.',
          };
        }
        return {
          ...base,
          available: true,
          title: article.title,
          href: article.href,
          detail: article.section,
          unavailableReason: null,
        };
      }
      case 'calendar': {
        const event = await getCalendarEvent(item.sourceId);
        if (!event || (event.status !== 'published' && event.status !== 'cancelled')) {
          return {
            ...base,
            available: false,
            title: 'Saved calendar event',
            href: null,
            detail: null,
            unavailableReason: 'This calendar event is unavailable, unpublished, or archived.',
          };
        }
        const occurrence = item.occurrenceId || event.startDate;
        return {
          ...base,
          available: true,
          title: event.title,
          href: eventDetailHref(event.id, occurrence),
          detail:
            event.status === 'cancelled'
              ? `Cancelled · ${formatWhen(occurrence, event.startTime ?? undefined)}`
              : formatWhen(
                  occurrence,
                  event.startTime ?? undefined,
                  event.endDate ?? undefined,
                  event.endTime ?? undefined,
                ),
          unavailableReason: null,
        };
      }
      case 'volunteer': {
        const opportunity = await getVolunteerOpportunity(item.sourceId);
        if (
          !opportunity ||
          opportunity.status === 'draft' ||
          opportunity.status === 'archived'
        ) {
          return {
            ...base,
            available: false,
            title: 'Saved volunteer opportunity',
            href: null,
            detail: null,
            unavailableReason: 'This volunteer opportunity is unavailable or archived.',
          };
        }
        return {
          ...base,
          available: true,
          title: opportunity.title,
          href: opportunityDetailHref(opportunity.id),
          detail: formatWhen(
            opportunity.startDate,
            opportunity.startTime ?? undefined,
            opportunity.endDate ?? undefined,
            opportunity.endTime ?? undefined,
          ),
          unavailableReason: null,
        };
      }
      case 'announcement': {
        const announcement = await getAnnouncement(item.sourceId);
        if (!announcement || !isPubliclyVisible(announcement)) {
          return {
            ...base,
            available: false,
            title: 'Saved announcement',
            href: null,
            detail: null,
            unavailableReason: 'This announcement is unpublished, expired, or archived.',
          };
        }
        return {
          ...base,
          available: true,
          title: announcement.title,
          href: announcementDetailHref(announcement.id),
          detail: announcement.origin === 'lodge-official' ? 'Official lodge notice' : 'Independent notice',
          unavailableReason: null,
        };
      }
      default:
        return {
          ...base,
          available: false,
          title: 'Saved item',
          href: null,
          detail: null,
          unavailableReason: 'Unsupported saved item.',
        };
    }
  } catch {
    return {
      ...base,
      available: false,
      title: 'Saved item',
      href: null,
      detail: null,
      unavailableReason: 'This saved item could not be loaded.',
    };
  }
}

export function upcomingEventNote(startDate: string, cancelled: boolean): string {
  if (cancelled) return 'Cancelled';
  return isUpcoming(startDate) ? 'Upcoming' : 'Past';
}
