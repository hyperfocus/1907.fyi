import { addDays, addMonths, formatDate, formatMonth } from './dates';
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
  repeats: RepeatInterval;
  repeatUntil?: string;
  official: boolean;
  sourceTitle?: string;
  sourceUrl?: string;
  status?: VolunteerStatus;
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
  sourceTitle?: string;
  sourceUrl?: string;
  status?: VolunteerStatus;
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

export function expandDates(startDate: string, repeats: RepeatInterval, repeatUntil?: string): string[] {
  if (repeats === 'none' || !repeatUntil) return [startDate];
  const dates = [startDate];
  let step = 1;
  while (dates.length < expansionLimit) {
    const cursor = repeats === 'weekly' ? addDays(startDate, 7 * step) : addMonths(startDate, step);
    if (cursor > repeatUntil) break;
    dates.push(cursor);
    step += 1;
  }
  return dates;
}

export function occurrencesFor(item: Schedulable): CalendarOccurrence[] {
  return expandDates(item.startDate, item.repeats, item.repeatUntil).map((occurrenceDate) => ({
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
    sourceTitle: item.sourceTitle,
    sourceUrl: item.sourceUrl,
    status: item.status,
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

export function repeatSummary(repeats: RepeatInterval, repeatUntil?: string): string | null {
  if (repeats === 'none') return null;
  const cadence = repeats === 'weekly' ? 'Repeats weekly' : 'Repeats monthly';
  return repeatUntil ? `${cadence} through ${formatDate(repeatUntil)}.` : `${cadence}.`;
}

export function listingsForFeed(items: CalendarOccurrence[], feed: 'lodge' | 'demonstration'): CalendarOccurrence[] {
  return items.filter((item) => (feed === 'demonstration' ? item.demonstration : !item.demonstration));
}
