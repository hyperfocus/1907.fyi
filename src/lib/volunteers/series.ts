import { formatDate, formatDateWithWeekday, weekdayName } from '../dates';
import { expandRecurrence, nthWeekdayOfMonth } from '../events/recurrence';
import type { OrdinalWeek, Weekday } from '../events/types';
import { opportunityRoles, type VolunteerOpportunityDoc } from './types';

/**
 * Recurring volunteer shifts (milestone 2B). A schedule is expanded once, in the organizer's
 * browser, into ordinary opportunity documents—one per date—that share a `seriesId`. Each date
 * keeps its own registrations, capacity, status and audit trail; nothing is shared between dates.
 */

/** Matches the public calendar's per-series expansion limit. */
export const MAX_SERIES_OCCURRENCES = 24;

/** The last date may be at most this many days after the first. */
export const MAX_SERIES_SPAN_DAYS = 731;

export const seriesRepeatOptions = ['none', 'weekly', 'monthly', 'monthly-weekday'] as const;
export type SeriesRepeat = (typeof seriesRepeatOptions)[number];

export const seriesRepeatLabels: Record<SeriesRepeat, string> = {
  none: 'Does not repeat',
  weekly: 'Every week on the same weekday',
  monthly: 'Every month on the same date',
  'monthly-weekday': 'Every month on the same weekday (for example, the first Friday)',
};

export const ordinalLabels: Record<string, string> = {
  '1': 'First',
  '2': 'Second',
  '3': 'Third',
  '4': 'Fourth',
  '-1': 'Last',
};

const SERIES_ID_PATTERN = /^s[a-z0-9]{12}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isSeriesId(value: unknown): value is string {
  return typeof value === 'string' && SERIES_ID_PATTERN.test(value);
}

/** A new random series id: “s” and twelve lowercase letters or digits. */
export function newSeriesId(random: () => number = Math.random): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = 's';
  for (let index = 0; index < 12; index += 1) id += alphabet[Math.floor(random() * alphabet.length) % alphabet.length];
  return id;
}

/** Stable document id for one date of a series. */
export function seriesOccurrenceId(seriesId: string, date: string): string {
  return `${seriesId}-${date}`;
}

function isRealDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function daysBetween(start: string, end: string): number {
  const [ay, am, ad] = start.split('-').map(Number);
  const [by, bm, bd] = end.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

function weekdayOf(date: string): Weekday {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day).getDay() as Weekday;
}

/** Ordinals that describe the first date: its week of the month, and “last” when it is the last one. */
export function monthlyWeekdayOrdinals(firstDate: string): OrdinalWeek[] {
  if (!isRealDate(firstDate)) return [];
  const [year, month, day] = firstDate.split('-').map(Number);
  const nth = Math.ceil(day / 7);
  const options: OrdinalWeek[] = [];
  if (nth <= 4) options.push(nth as OrdinalWeek);
  if (nthWeekdayOfMonth(year, month - 1, weekdayOf(firstDate), -1) === firstDate) options.push(-1);
  return options;
}

export interface SeriesRequest {
  repeats: SeriesRepeat;
  firstDate: string;
  lastDate: string | null;
  ordinalWeek?: OrdinalWeek | null;
  excludedDates?: readonly string[];
  /** Today in America/New_York (YYYY-MM-DD). */
  today: string;
}

export type SeriesPlan =
  | {
      ok: true;
      /** Every date the pattern produces, before exclusions. */
      generated: string[];
      excluded: string[];
      /** The dates that will be created, in order. */
      dates: string[];
    }
  | { ok: false; error: string; generated: string[] };

function fail(error: string, generated: string[] = []): SeriesPlan {
  return { ok: false, error, generated };
}

/**
 * Expand a schedule without ever truncating it. Anything the organizer must change—an end date
 * before the start, a pattern that does not fit the first date, too many dates—is an error that
 * says what to adjust.
 */
export function planVolunteerSeries(request: SeriesRequest): SeriesPlan {
  const { repeats, firstDate, lastDate, today } = request;
  if (!isRealDate(firstDate)) return fail('Choose a valid first date.');
  if (firstDate < today) return fail('The first date has already passed. Choose a date from today onward.');
  if (repeats === 'none') return { ok: true, generated: [firstDate], excluded: [], dates: [firstDate] };
  if (!seriesRepeatOptions.includes(repeats)) return fail('Choose a supported repeat pattern.');
  if (!lastDate) return fail('A repeating schedule needs a last date.');
  if (!isRealDate(lastDate)) return fail('Choose a valid last date.');
  if (lastDate <= firstDate) return fail('The last date must be after the first date.');
  if (daysBetween(firstDate, lastDate) > MAX_SERIES_SPAN_DAYS) {
    return fail('A repeating schedule can cover at most two years. Choose an earlier last date.');
  }

  const weekday = weekdayOf(firstDate);
  let ordinalWeek: OrdinalWeek | null = null;
  if (repeats === 'monthly-weekday') {
    const allowed = monthlyWeekdayOrdinals(firstDate);
    ordinalWeek = request.ordinalWeek ?? allowed[0] ?? null;
    if (ordinalWeek == null || !allowed.includes(ordinalWeek)) {
      const name = weekdayName(firstDate);
      return fail(
        allowed.length
          ? `${formatDateWithWeekday(firstDate)} is not the ${ordinalLabels[String(request.ordinalWeek)]?.toLowerCase()} ${name} of its month. Choose ${allowed.map((value) => ordinalLabels[String(value)].toLowerCase()).join(' or ')}.`
          : `Choose which ${name} of the month.`,
      );
    }
  }

  const generated = expandRecurrence({
    startDate: firstDate,
    repeats,
    repeatUntil: lastDate,
    weekday,
    ordinalWeek,
  });
  if (new Set(generated).size !== generated.length) return fail('The pattern produced the same date twice.', generated);

  const excludedInput = [...new Set(request.excludedDates ?? [])].sort();
  const unknown = excludedInput.filter((date) => !generated.includes(date));
  if (unknown.length) {
    return fail(`${unknown.map(formatDate).join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not in this schedule.`, generated);
  }
  const excluded = excludedInput;
  const dates = generated.filter((date) => !excluded.includes(date));
  if (!dates.length) return fail('Every date is excluded. Include at least one date.', generated);
  if (dates.length > MAX_SERIES_OCCURRENCES) {
    const count = generated.length >= 52 ? 'at least 52' : String(dates.length);
    return fail(
      `This schedule has ${count} dates, and the limit is ${MAX_SERIES_OCCURRENCES}. Choose an earlier last date or exclude dates. Nothing is cut off automatically.`,
      generated,
    );
  }
  return { ok: true, generated, excluded, dates };
}

/** “Fridays” when every date shares a weekday. */
export function seriesWeekdayLabel(dates: readonly string[]): string | null {
  if (!dates.length) return null;
  const names = new Set(dates.map(weekdayName));
  return names.size === 1 ? `${[...names][0]}s` : null;
}

/** Plain summary of the dates actually listed, for example “Fridays, March 5 to April 23, 2027 · 7 dates”. */
export function seriesSummary(dates: readonly string[]): string {
  const sorted = [...dates].sort();
  if (!sorted.length) return '';
  const count = `${sorted.length} ${sorted.length === 1 ? 'date' : 'dates'}`;
  const weekday = seriesWeekdayLabel(sorted);
  const range =
    sorted.length === 1 ? formatDate(sorted[0]) : `${formatDate(sorted[0])} to ${formatDate(sorted[sorted.length - 1])}`;
  return `${weekday ? `${weekday}, ` : ''}${range} · ${count}`;
}

/** Dates of a stored plan that have no document yet. */
export function missingSeriesDates(planned: readonly string[], existing: readonly string[]): string[] {
  const have = new Set(existing);
  return planned.filter((date) => !have.has(date));
}

type ScheduleFields = {
  startDate: string;
  endDate?: string | null;
  timeKnown: boolean;
  startTime?: string | null;
  endTime?: string | null;
};

/**
 * Why a save may not change this date's schedule, or null. A recurring date never moves (its id
 * names the date), and once anyone is signed up its times are fixed, so no volunteer is moved
 * without being asked. The rules enforce the same.
 */
export function seriesScheduleChangeError(
  existing: ScheduleFields & { seriesId?: string | null; confirmedCount: number },
  next: ScheduleFields,
): string | null {
  if (!existing.seriesId) return null;
  if (next.startDate !== existing.startDate || (next.endDate ?? null) !== null) {
    return 'The date of one shift in a repeating schedule cannot be changed. Cancel this date instead, and add a one-time opportunity for the new date.';
  }
  if (existing.confirmedCount === 0) return null;
  const clock = (value: ScheduleFields, key: 'startTime' | 'endTime') => (value.timeKnown ? (value[key] ?? null) : null);
  if (
    next.timeKnown !== existing.timeKnown ||
    clock(next, 'startTime') !== clock(existing, 'startTime') ||
    clock(next, 'endTime') !== clock(existing, 'endTime')
  ) {
    return 'Volunteers are already signed up for this date, so its times cannot be changed. Cancel the date instead, or ask the volunteers first.';
  }
  return null;
}

/**
 * Raw editor input for another date of a schedule, copied from a saved date. Used only to finish a
 * schedule whose save was interrupted; counts, status and the date itself are never copied.
 */
export function seriesTemplateInput(
  occurrence: VolunteerOpportunityDoc,
  organizerContactLabel: string | null | undefined,
): Record<string, unknown> {
  return {
    title: occurrence.title,
    description: occurrence.description,
    kind: occurrence.kind,
    origin: occurrence.origin,
    startDate: occurrence.startDate,
    endDate: null,
    timeKnown: occurrence.timeKnown,
    startTime: occurrence.startTime ?? null,
    endTime: occurrence.endTime ?? null,
    location: occurrence.location ?? null,
    timezone: occurrence.timezone,
    skills: occurrence.skills ?? null,
    volunteersRequested: occurrence.volunteersRequested,
    status: 'draft',
    cancellationNotice: null,
    contactVisibility: occurrence.contactVisibility,
    contactLabel:
      occurrence.contactVisibility === 'organizers-only' ? (organizerContactLabel ?? null) : (occurrence.contactLabel ?? null),
    demonstration: false,
    sourceUrl: occurrence.sourceUrl ?? null,
    sourceType: occurrence.sourceType ?? null,
    verificationStatus: occurrence.verificationStatus,
    verifiedDate: occurrence.verifiedDate ?? null,
    relatedCalendarEventId: occurrence.relatedCalendarEventId ?? null,
    groupId: occurrence.groupId ?? null,
    serviceScope: occurrence.serviceScope ?? null,
    details: occurrence.details ?? null,
    roles: opportunityRoles({ ...occurrence, roleConfirmed: {}, confirmedCount: 0 }).map((role) => ({
      id: role.id,
      name: role.name,
      description: role.description,
      capacity: role.capacity,
    })),
  };
}

export function isValidStoredPlan(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_SERIES_OCCURRENCES &&
    value.every((date) => typeof date === 'string' && isRealDate(date)) &&
    new Set(value).size === value.length
  );
}