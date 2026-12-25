import { occurrencesFor, type Schedulable } from '../calendar';
import type { CalendarEventDoc } from './types';
import { publicSourceText } from './validate';

export function eventDetailHref(eventId: string, occurrenceDate?: string): string {
  const params = new URLSearchParams({ id: eventId });
  if (occurrenceDate) params.set('date', occurrenceDate);
  return `/calendar/event/?${params.toString()}`;
}

export function eventToSchedulable(event: CalendarEventDoc): Schedulable {
  return {
    id: event.id,
    title: event.title,
    description: event.description,
    category: event.category,
    startDate: event.startDate,
    startTime: event.timeKnown && event.startTime ? event.startTime : undefined,
    endTime: event.timeKnown && event.endTime ? event.endTime : undefined,
    location: event.location ?? undefined,
    href: eventDetailHref(event.id),
    demonstration: false,
    repeats: event.repeats,
    repeatUntil: event.repeatUntil ?? undefined,
    weekday: event.weekday ?? undefined,
    ordinalWeek: event.ordinalWeek ?? undefined,
    exceptionDates: event.exceptionDates ?? [],
    official: event.origin === 'lodge-official' || event.category === 'official',
    origin: event.origin,
    sourceTitle: publicSourceText(event) ?? event.sourceType ?? undefined,
    sourceUrl: event.sourceUrl ?? undefined,
    status: event.status === 'cancelled' ? 'cancelled' : event.status,
    cancellationNotice: event.cancellationNotice ?? undefined,
  };
}

/** Every dated occurrence of the given events, in any status. */
export function occurrencesFromEvents(events: CalendarEventDoc[]) {
  return events.flatMap((event) =>
    occurrencesFor(eventToSchedulable(event)).map((occurrence) => ({
      ...occurrence,
      href: eventDetailHref(event.id, occurrence.occurrenceDate),
    })),
  );
}

export function publicOccurrencesFromEvents(events: CalendarEventDoc[]) {
  return occurrencesFromEvents(events.filter((event) => event.status === 'published' || event.status === 'cancelled'));
}
