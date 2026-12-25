import { describe, expect, it } from 'vitest';
import { federalHolidaysInMonth, federalHolidaysInYear, type FederalHoliday } from '../src/lib/events/holidays';

/** The day treated as the holiday: the observed day when there is one, otherwise the holiday itself. */
function observedSchedule(holidays: FederalHoliday[]): string[] {
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  const replaced = (holiday: FederalHoliday) =>
    holidays.some((other) => other.observed && other.name === holiday.name && Math.abs(day(other.date) - day(holiday.date)) === 1);
  return holidays
    .filter((holiday) => holiday.observed || !replaced(holiday))
    .map((holiday) => `${holiday.date} ${holiday.name}`);
}

describe('U.S. federal holidays', () => {
  it('matches the OPM 2026 schedule', () => {
    expect(observedSchedule(federalHolidaysInYear(2026))).toEqual([
      '2026-01-01 New Year’s Day',
      '2026-01-19 Birthday of Martin Luther King, Jr.',
      '2026-02-16 Washington’s Birthday',
      '2026-05-25 Memorial Day',
      '2026-06-19 Juneteenth National Independence Day',
      '2026-07-03 Independence Day',
      '2026-09-07 Labor Day',
      '2026-10-12 Columbus Day',
      '2026-11-11 Veterans Day',
      '2026-11-26 Thanksgiving Day',
      '2026-12-25 Christmas Day',
    ]);
  });

  it('matches the OPM 2027 schedule, including weekend holidays observed on Friday or Monday', () => {
    const holidays = federalHolidaysInYear(2027);
    expect(observedSchedule(holidays)).toEqual([
      '2027-01-01 New Year’s Day',
      '2027-01-18 Birthday of Martin Luther King, Jr.',
      '2027-02-15 Washington’s Birthday',
      '2027-05-31 Memorial Day',
      '2027-06-18 Juneteenth National Independence Day',
      '2027-07-05 Independence Day',
      '2027-09-06 Labor Day',
      '2027-10-11 Columbus Day',
      '2027-11-11 Veterans Day',
      '2027-11-25 Thanksgiving Day',
      '2027-12-24 Christmas Day',
      // January 1, 2028 is a Saturday, so it is observed on the last day of 2027.
      '2027-12-31 New Year’s Day',
    ]);
  });

  it('labels the holiday itself and the observed day separately', () => {
    expect(federalHolidaysInMonth('2026-07')).toEqual([
      { date: '2026-07-03', name: 'Independence Day', observed: true, label: 'Independence Day (observed)' },
      { date: '2026-07-04', name: 'Independence Day', observed: false, label: 'Independence Day' },
    ]);
    expect(federalHolidaysInMonth('2022-01').map((holiday) => holiday.date)).toEqual(['2022-01-01', '2022-01-17']);
    expect(federalHolidaysInMonth('2021-12').map((holiday) => holiday.label)).toEqual([
      'Christmas Day (observed)',
      'Christmas Day',
      'New Year’s Day (observed)',
    ]);
  });

  it('computes any year without stored dates, and applies holidays only from the year they took effect', () => {
    expect(federalHolidaysInYear(2020).some((holiday) => holiday.name.startsWith('Juneteenth'))).toBe(false);
    expect(federalHolidaysInYear(2021).some((holiday) => holiday.name.startsWith('Juneteenth'))).toBe(true);
    // November 11, 2035 is a Sunday.
    expect(federalHolidaysInMonth('2035-11').map((holiday) => `${holiday.date} ${holiday.label}`)).toEqual([
      '2035-11-11 Veterans Day',
      '2035-11-12 Veterans Day (observed)',
      '2035-11-22 Thanksgiving Day',
    ]);
    expect(federalHolidaysInMonth('2030-05')).toEqual([
      { date: '2030-05-27', name: 'Memorial Day', observed: false, label: 'Memorial Day' },
    ]);
  });
});
