import { formatSchedule } from './schedule.js';
import { looksLikeElectionContent } from './shared/election-filter.js';
import { sanitizeNotificationHref } from './shared/types.js';
import { clampText } from './time.js';

export function volunteerHref(id: string): string | null {
  return sanitizeNotificationHref(`/volunteer/opportunity/?id=${encodeURIComponent(id)}`);
}

/** My commitments, opening the reporting panel for this date. */
export function hoursReportHref(id: string): string | null {
  return sanitizeNotificationHref(`/volunteer/mine/?report=${encodeURIComponent(id)}`);
}

export function eventHref(id: string, occurrenceId: string | null): string | null {
  const params = new URLSearchParams({ id });
  if (occurrenceId) params.set('date', occurrenceId);
  return sanitizeNotificationHref(`/calendar/event/?${params.toString()}`);
}

export function announcementHref(id: string): string | null {
  return sanitizeNotificationHref(`/updates/announcement/?id=${encodeURIComponent(id)}`);
}

export function calendarReviewHref(id: string): string | null {
  return sanitizeNotificationHref(`/admin/calendar/?edit=${encodeURIComponent(id)}`);
}

export function volunteerReviewHref(id: string): string | null {
  return sanitizeNotificationHref(`/admin/volunteers/?edit=${encodeURIComponent(id)}`);
}

/** Matches savedItemDocumentId in src/lib/saved/types.ts for calendar bookmarks. */
export function calendarSavedItemId(sourceId: string, occurrenceId: string | null): string {
  return occurrenceId ? `calendar_${sourceId}_${occurrenceId}` : `calendar_${sourceId}`;
}

export function publicTitle(value: unknown): string {
  return clampText(value, 120);
}

export function blockedCopy(...parts: Array<string | null | undefined>): boolean {
  return looksLikeElectionContent(...parts);
}

export function reminderCopy(
  kind: 'volunteer' | 'event',
  title: string,
  start: Date,
  timeKnown: boolean,
): { title: string; body: string } {
  const when = formatSchedule(start, timeKnown);
  if (kind === 'volunteer') {
    return {
      title: 'Volunteer reminder',
      body: timeKnown ? `${title} starts ${when}.` : `${title} is on ${when}.`,
    };
  }
  return {
    title: 'Saved event reminder',
    body: timeKnown ? `${title} starts ${when}.` : `${title} is on ${when}.`,
  };
}

export function cancellationCopy(kind: 'volunteer' | 'event', title: string, notice: string): { title: string; body: string } {
  const lead = kind === 'volunteer' ? 'Volunteer opportunity cancelled' : 'Saved event cancelled';
  const body = notice ? `${title} was cancelled. ${notice}` : `${title} was cancelled.`;
  return { title: lead, body: clampText(body, 320) };
}

/** The one optional note after attendance is recorded. It never says hours were recorded or sent. */
export function hoursReportCopy(title: string): { title: string; body: string } {
  return {
    title: 'Volunteer hours',
    body: clampText(
      `Thanks for helping with ${title}. If this activity can be reported, you can record the hours you worked with Moose International. Whether it counts, and which activity type applies, may need confirmation.`,
      320,
    ),
  };
}

export function draftReviewCopy(kind: 'calendar' | 'volunteer', title: string): { title: string; body: string } {
  if (kind === 'calendar') {
    return {
      title: 'Calendar draft ready for review',
      body: clampText(`${title} is waiting for editorial review.`, 320),
    };
  }
  return {
    title: 'Volunteer draft ready for review',
    body: clampText(`${title} is waiting for organizer review.`, 320),
  };
}

export function scheduleChangeCopy(title: string, start: Date, timeKnown: boolean): { title: string; body: string } {
  const when = formatSchedule(start, timeKnown);
  return {
    title: 'Schedule change',
    body: timeKnown ? `${title} is now scheduled for ${when}.` : `${title} has a new date (${when}).`,
  };
}
