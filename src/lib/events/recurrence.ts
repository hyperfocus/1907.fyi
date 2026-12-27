import { addDays, addMonths, toIsoDate } from '../dates';
import type { FirestoreRepeatInterval, OrdinalWeek, Weekday } from './types';

const expansionLimit = 52;

export interface RecurrenceInput {
  startDate: string;
  repeats: FirestoreRepeatInterval;
  repeatUntil?: string | null;
  weekday?: Weekday | null;
  ordinalWeek?: OrdinalWeek | null;
  exceptionDates?: readonly string[];
  /** Maximum dates to generate. Defaults to 52 so the website calendar stays bounded. */
  limit?: number;
}

/** Nth weekday of a calendar month (1–4 or -1 for last). */
export function nthWeekdayOfMonth(year: number, monthIndex: number, weekday: Weekday, ordinal: OrdinalWeek): string {
  if (ordinal === -1) {
    const lastDay = new Date(year, monthIndex + 1, 0);
    const offset = (lastDay.getDay() - weekday + 7) % 7;
    lastDay.setDate(lastDay.getDate() - offset);
    return toIsoDate(lastDay);
  }
  const first = new Date(year, monthIndex, 1);
  const delta = (weekday - first.getDay() + 7) % 7;
  const day = 1 + delta + (ordinal - 1) * 7;
  const candidate = new Date(year, monthIndex, day);
  if (candidate.getMonth() !== monthIndex) {
    // Overflow into next month — fall back to last occurrence of that weekday.
    return nthWeekdayOfMonth(year, monthIndex, weekday, -1);
  }
  return toIsoDate(candidate);
}

function monthlyWeekdaySeries(
  startDate: string,
  weekday: Weekday,
  ordinal: OrdinalWeek,
  repeatUntil: string,
  limit: number,
): string[] {
  const [startYear, startMonth] = startDate.split('-').map(Number);
  const dates: string[] = [];
  let year = startYear;
  let monthIndex = startMonth - 1;
  while (dates.length < limit) {
    const iso = nthWeekdayOfMonth(year, monthIndex, weekday, ordinal);
    if (iso >= startDate && iso <= repeatUntil) dates.push(iso);
    if (iso > repeatUntil && dates.length > 0) break;
    monthIndex += 1;
    if (monthIndex > 11) {
      monthIndex = 0;
      year += 1;
    }
    // Safety: stop when month cursor is past repeatUntil month
    const cursorMonth = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
    if (cursorMonth > repeatUntil.slice(0, 7) && dates.length > 0) break;
    if (dates.length === 0 && cursorMonth > repeatUntil.slice(0, 7)) break;
  }
  return dates;
}

/**
 * Expand a Firestore recurrence rule into occurrence dates (America/New_York calendar days).
 * Exception dates are removed after expansion.
 */
export function expandRecurrence(input: RecurrenceInput): string[] {
  const { startDate, repeats, repeatUntil, weekday, ordinalWeek, exceptionDates = [] } = input;
  const skipped = new Set(exceptionDates);
  const limit = input.limit ?? expansionLimit;
  let dates: string[];

  if (repeats === 'none' || !repeatUntil) {
    dates = [startDate];
  } else if (repeats === 'weekly') {
    dates = [startDate];
    let step = 1;
    while (dates.length < limit) {
      const cursor = addDays(startDate, 7 * step);
      if (cursor > repeatUntil) break;
      dates.push(cursor);
      step += 1;
    }
  } else if (repeats === 'monthly') {
    dates = [startDate];
    let step = 1;
    while (dates.length < limit) {
      const cursor = addMonths(startDate, step);
      if (cursor > repeatUntil) break;
      dates.push(cursor);
      step += 1;
    }
  } else if (repeats === 'monthly-weekday') {
    if (weekday == null || ordinalWeek == null) {
      throw new Error('monthly-weekday recurrence requires weekday and ordinalWeek');
    }
    dates = monthlyWeekdaySeries(startDate, weekday, ordinalWeek, repeatUntil, limit);
    if (!dates.includes(startDate) && startDate <= repeatUntil) {
      // Ensure the series anchor is included when it matches the rule
      const [y, m] = startDate.split('-').map(Number);
      const expected = nthWeekdayOfMonth(y, m - 1, weekday, ordinalWeek);
      if (expected === startDate) dates = [startDate, ...dates.filter((d) => d !== startDate)];
    }
  } else {
    dates = [startDate];
  }

  return dates.filter((date) => !skipped.has(date));
}
