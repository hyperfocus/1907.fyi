import { sortOccurrences, type CalendarOccurrence } from '../calendar';
import { publicOccurrencesFromEvents } from '../firebase/calendar-events';
import type { CalendarEventDoc } from '../events/types';

/** How many of each kind a committee page lists before pointing to the full calendar, board or Announcements. */
export const RELATED_ACTIVITY_LIMITS = { events: 5, announcements: 3, volunteers: 20 } as const;

/** Upcoming dates of a group's published or cancelled events, soonest first. */
export function upcomingEventOccurrences(
  events: CalendarEventDoc[],
  today: string,
  limit: number = RELATED_ACTIVITY_LIMITS.events,
): CalendarOccurrence[] {
  return sortOccurrences(publicOccurrencesFromEvents(events).filter((item) => item.occurrenceDate >= today)).slice(0, limit);
}

export interface RelatedActivityCounts {
  events: number | null;
  announcements: number | null;
  volunteers: number | null;
}

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * One status line for a committee's related activity. `null` means that list could not load.
 * When nothing is posted the line says so once, rather than one empty placeholder per list.
 */
export function relatedActivitySummary(counts: RelatedActivityCounts): string {
  const parts: string[] = [];
  if (counts.events) parts.push(countPhrase(counts.events, 'upcoming event date', 'upcoming event dates'));
  if (counts.announcements) parts.push(countPhrase(counts.announcements, 'current announcement', 'current announcements'));
  if (counts.volunteers) parts.push(countPhrase(counts.volunteers, 'open volunteer date', 'open volunteer dates'));
  const failed = Object.values(counts).some((value) => value === null);
  const loaded = parts.length
    ? `${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]}.`
    : failed
      ? ''
      : 'Nothing from this group is on the calendar, in announcements or on the volunteer board right now.';
  const note = failed ? 'Some items could not load; the links below list everything the lodge has published.' : '';
  return [loaded, note].filter(Boolean).join(' ');
}
