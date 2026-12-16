import { addDays, addMonths, formatDate, formatMonth } from './dates';
import { expandRecurrence } from './events/recurrence';
import type { EventOrigin, FirestoreRepeatInterval, OrdinalWeek, Weekday } from './events/types';
import type { EventCategory, RepeatInterval, VolunteerStatus } from './schemas';

export interface Schedulable {
  id: string;
  title: string;
  description: string;
  category: EventCategory;
  startDate: string;
  startTime?: string;
  endTime?: string;
  location?: string;
  href: string;
  demonstration: boolean;
  repeats: RepeatInterval | FirestoreRepeatInterval;
  repeatUntil?: string;
  weekday?: Weekday;
  ordinalWeek?: OrdinalWeek;
  exceptionDates?: string[];
  official: boolean;
  origin?: EventOrigin;
  sourceTitle?: string;
  sourceUrl?: string;
  status?: VolunteerStatus | 'cancelled' | 'published' | 'draft' | 'archived';
  cancellationNotice?: string;
  volunteersRequested?: number;
  confirmedCount?: number;
}

export interface CalendarOccurrence {
  id: string;
  occurrenceDate: string;
  title: string;
  description: string;
  category: EventCategory;
  startTime?: string;
  endTime?: string;
  location?: string;
  href: string;
  official: boolean;
  demonstration: boolean;
  origin?: EventOrigin;
  sourceTitle?: string;
  sourceUrl?: string;
  status?: VolunteerStatus | 'cancelled' | 'published' | 'draft' | 'archived';
  cancellationNotice?: string;
  volunteersRequested?: number;
  confirmedCount?: number;
}

export interface MonthGroup {
  key: string;
  label: string;
  cells: Array<{ iso: string } | null>;
  items: CalendarOccurrence[];
}

const expansionLimit = 24;

export function expandDates(
  startDate: string,
  repeats: RepeatInterval | FirestoreRepeatInterval,
  repeatUntil?: string,
  options?: {
    weekday?: Weekday;
    ordinalWeek?: OrdinalWeek;
    exceptionDates?: readonly string[];
  },
): string[] {
  if (repeats === 'monthly-weekday') {
    return expandRecurrence({
      startDate,
      repeats,
      repeatUntil,
      weekday: options?.weekday,
      ordinalWeek: options?.ordinalWeek,
      exceptionDates: options?.exceptionDates,
    }).slice(0, expansionLimit);
  }
  if (repeats === 'none' || !repeatUntil) return [startDate];
  const dates = [startDate];
  let step = 1;
  while (dates.length < expansionLimit) {
    const cursor = repeats === 'weekly' ? addDays(startDate, 7 * step) : addMonths(startDate, step);
    if (cursor > repeatUntil) break;
    dates.push(cursor);
    step += 1;
  }
  const skipped = new Set(options?.exceptionDates ?? []);
  return dates.filter((date) => !skipped.has(date));
}

export function occurrencesFor(item: Schedulable): CalendarOccurrence[] {
  return expandDates(item.startDate, item.repeats, item.repeatUntil, {
    weekday: item.weekday,
    ordinalWeek: item.ordinalWeek,
    exceptionDates: item.exceptionDates,
  }).map((occurrenceDate) => ({
    id: item.id,
    occurrenceDate,
    title: item.title,
    description: item.description,
    category: item.category,
    startTime: item.startTime,
    endTime: item.endTime,
    location: item.location,
    href: item.href,
    official: item.official,
    demonstration: item.demonstration,
    origin: item.origin,
    sourceTitle: item.sourceTitle,
    sourceUrl: item.sourceUrl,
    status: item.status,
    cancellationNotice: item.cancellationNotice,
    volunteersRequested: item.volunteersRequested,
    confirmedCount: item.confirmedCount,
  }));
}

export function sortOccurrences(items: CalendarOccurrence[]): CalendarOccurrence[] {
  return [...items].sort(
    (a, b) =>
      a.occurrenceDate.localeCompare(b.occurrenceDate) ||
      (a.startTime ?? '').localeCompare(b.startTime ?? '') ||
      a.title.localeCompare(b.title),
  );
}

export function filterByCategories(items: CalendarOccurrence[], selected: readonly EventCategory[]): CalendarOccurrence[] {
  const allowed = new Set(selected);
  return items.filter((item) => allowed.has(item.category));
}

export function monthCells(yearMonth: string): Array<{ iso: string } | null> {
  const [year, month] = yearMonth.split('-').map(Number);
  const first = new Date(year, month - 1, 1);
  const cells: Array<{ iso: string } | null> = Array.from({ length: first.getDay() }, () => null);
  const days = new Date(year, month, 0).getDate();
  for (let day = 1; day <= days; day += 1) {
    cells.push({ iso: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export function groupByMonth(items: CalendarOccurrence[]): MonthGroup[] {
  const buckets = new Map<string, CalendarOccurrence[]>();
  for (const item of items) {
    const key = item.occurrenceDate.slice(0, 7);
    const list = buckets.get(key) ?? [];
    list.push(item);
    buckets.set(key, list);
  }
  return [...buckets.keys()].sort().map((key) => ({
    key,
    label: formatMonth(key),
    cells: monthCells(key),
    items: buckets.get(key) ?? [],
  }));
}

export function repeatSummary(
  repeats: RepeatInterval | FirestoreRepeatInterval,
  repeatUntil?: string,
  options?: { weekday?: Weekday; ordinalWeek?: OrdinalWeek },
): string | null {
  if (repeats === 'none') return null;
  const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const ordinalNames: Record<number, string> = {
    1: 'first',
    2: 'second',
    3: 'third',
    4: 'fourth',
    [-1]: 'last',
  };
  let cadence = 'Repeats monthly';
  if (repeats === 'weekly') cadence = 'Repeats weekly';
  else if (repeats === 'monthly-weekday' && options?.weekday != null && options.ordinalWeek != null) {
    cadence = `Repeats on the ${ordinalNames[options.ordinalWeek]} ${weekdayNames[options.weekday]}`;
  }
  return repeatUntil ? `${cadence} through ${formatDate(repeatUntil)}.` : `${cadence}.`;
}

export function listingsForFeed(items: CalendarOccurrence[], feed: 'lodge' | 'demonstration'): CalendarOccurrence[] {
  return items.filter((item) => (feed === 'demonstration' ? item.demonstration : !item.demonstration));
}
