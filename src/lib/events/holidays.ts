/**
 * U.S. federal holidays, computed rather than stored. Names and dates follow 5 U.S.C. 6103(a). When a
 * holiday falls on a Saturday the preceding Friday is observed (5 U.S.C. 6103(b)); on a Sunday, the
 * following Monday (Executive Order 11582, section 3(a)). These are the dates OPM publishes for most
 * federal employees. Inauguration Day (6103(c)) applies only to the Washington, DC area and is omitted.
 *
 * Holidays are informational annotations for the calendar. They are not lodge events, are never written
 * to Firestore, and are never sent as notifications.
 */

export const FEDERAL_HOLIDAY_SOURCE_URL = 'https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/';

export interface FederalHoliday {
  /** The calendar date this annotation belongs on (YYYY-MM-DD). */
  date: string;
  /** The holiday's name as designated in 5 U.S.C. 6103(a). */
  name: string;
  /** True for the Friday or Monday observed instead of a weekend holiday. */
  observed: boolean;
  /** Reader-facing label, such as "Independence Day (observed)". */
  label: string;
}

type Rule =
  | { name: string; month: number; day: number; since?: number }
  | { name: string; month: number; weekday: number; nth: number; since?: number };

const MONDAY = 1;
const THURSDAY = 4;
const LAST = -1;

const rules: readonly Rule[] = [
  { name: 'New Year’s Day', month: 1, day: 1 },
  { name: 'Birthday of Martin Luther King, Jr.', month: 1, weekday: MONDAY, nth: 3, since: 1986 },
  { name: 'Washington’s Birthday', month: 2, weekday: MONDAY, nth: 3 },
  { name: 'Memorial Day', month: 5, weekday: MONDAY, nth: LAST },
  { name: 'Juneteenth National Independence Day', month: 6, day: 19, since: 2021 },
  { name: 'Independence Day', month: 7, day: 4 },
  { name: 'Labor Day', month: 9, weekday: MONDAY, nth: 1 },
  { name: 'Columbus Day', month: 10, weekday: MONDAY, nth: 2 },
  { name: 'Veterans Day', month: 11, day: 11 },
  { name: 'Thanksgiving Day', month: 11, weekday: THURSDAY, nth: 4 },
  { name: 'Christmas Day', month: 12, day: 25 },
];

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function nthWeekday(year: number, month: number, weekday: number, nth: number): Date {
  if (nth === LAST) {
    const last = new Date(Date.UTC(year, month, 0));
    last.setUTCDate(last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
    return last;
  }
  const first = new Date(Date.UTC(year, month - 1, 1));
  first.setUTCDate(1 + ((weekday - first.getUTCDay() + 7) % 7) + (nth - 1) * 7);
  return first;
}

function holidaysDefinedIn(year: number): FederalHoliday[] {
  const result: FederalHoliday[] = [];
  for (const rule of rules) {
    if (rule.since && year < rule.since) continue;
    const date = 'day' in rule ? new Date(Date.UTC(year, rule.month - 1, rule.day)) : nthWeekday(year, rule.month, rule.weekday, rule.nth);
    result.push({ date: iso(date), name: rule.name, observed: false, label: rule.name });
    const shift = date.getUTCDay() === 6 ? -1 : date.getUTCDay() === 0 ? 1 : 0;
    if (shift !== 0) {
      const observed = new Date(date);
      observed.setUTCDate(observed.getUTCDate() + shift);
      result.push({ date: iso(observed), name: rule.name, observed: true, label: `${rule.name} (observed)` });
    }
  }
  return result;
}

/**
 * Federal holiday annotations dated within one calendar year, including an observed day that falls in
 * this year for next year's holiday (New Year's Day on a Saturday is observed on December 31).
 */
export function federalHolidaysInYear(year: number): FederalHoliday[] {
  return [year - 1, year, year + 1]
    .flatMap(holidaysDefinedIn)
    .filter((holiday) => holiday.date.startsWith(`${year}-`))
    .sort((a, b) => a.date.localeCompare(b.date) || Number(a.observed) - Number(b.observed));
}

/** Federal holiday annotations in one month, keyed YYYY-MM. */
export function federalHolidaysInMonth(yearMonth: string): FederalHoliday[] {
  return federalHolidaysInYear(Number(yearMonth.slice(0, 4))).filter((holiday) => holiday.date.startsWith(`${yearMonth}-`));
}
