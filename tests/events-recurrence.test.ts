import { describe, expect, it } from 'vitest';
import { expandDates } from '../src/lib/calendar';
import { expandRecurrence, nthWeekdayOfMonth } from '../src/lib/events/recurrence';
import { parseCalendarEventInput, toFirestorePayload } from '../src/lib/events/validate';
import { EVENT_TIMEZONE } from '../src/lib/events/types';

describe('ordinal weekday recurrence', () => {
  it('finds the first Tuesday of January 2027', () => {
    expect(nthWeekdayOfMonth(2027, 0, 2, 1)).toBe('2027-01-05');
  });

  it('finds the third Tuesday and the last Friday', () => {
    expect(nthWeekdayOfMonth(2027, 0, 2, 3)).toBe('2027-01-19');
    expect(nthWeekdayOfMonth(2027, 0, 5, -1)).toBe('2027-01-29');
  });

  it('expands first-and-third style series with exceptions', () => {
    const dates = expandRecurrence({
      startDate: '2027-01-05',
      repeats: 'monthly-weekday',
      repeatUntil: '2027-03-31',
      weekday: 2,
      ordinalWeek: 1,
      exceptionDates: ['2027-02-02'],
    });
    expect(dates).toEqual(['2027-01-05', '2027-03-02']);
  });

  it('keeps the default expansion bounded and can generate a longer search series', () => {
    const input = {
      startDate: '2026-01-04',
      repeats: 'weekly' as const,
      repeatUntil: '2027-12-26',
    };
    expect(expandRecurrence(input)).toHaveLength(52);
    expect(expandRecurrence({ ...input, limit: 2000 }).length).toBeGreaterThan(52);
  });

  it('routes monthly-weekday through expandDates', () => {
    expect(
      expandDates('2027-01-05', 'monthly-weekday', '2027-02-28', {
        weekday: 2,
        ordinalWeek: 1,
      }),
    ).toEqual(['2027-01-05', '2027-02-02']);
  });
});

describe('calendar event validation', () => {
  it('rejects invented times when timeKnown is false', () => {
    expect(() =>
      parseCalendarEventInput({
        title: 'Board meeting',
        description: 'Regular board meeting for the lodge.',
        category: 'official',
        origin: 'lodge-official',
        startDate: '2027-01-05',
        timeKnown: false,
        startTime: '19:00',
        timezone: EVENT_TIMEZONE,
        repeats: 'none',
        exceptionDates: [],
        status: 'draft',
        demonstration: false,
        verificationStatus: 'unverified',
      }),
    ).toThrow();
  });

  it('accepts a published official event with source and verification', () => {
    const parsed = parseCalendarEventInput({
      title: 'General membership meeting',
      description: 'Regular membership meeting.',
      category: 'official',
      origin: 'lodge-official',
      startDate: '2027-01-12',
      timeKnown: true,
      startTime: '19:30',
      endTime: '21:00',
      timezone: EVENT_TIMEZONE,
      repeats: 'none',
      exceptionDates: [],
      status: 'published',
      demonstration: false,
      sourceUrl: 'https://example.com/notice',
      sourceType: 'lodge-notice',
      verificationStatus: 'verified',
      verifiedDate: '2026-12-16',
    });
    expect(parsed.startTime).toBe('19:30');
    expect(parsed.timezone).toBe(EVENT_TIMEZONE);
  });

  it('accepts a related standing committee or local group and rejects other ids', () => {
    const base = {
      title: 'Kitchen work day',
      description: 'Committee work day in the kitchen.',
      category: 'social',
      origin: 'independent',
      startDate: '2027-01-16',
      timeKnown: false,
      timezone: EVENT_TIMEZONE,
      repeats: 'none',
      exceptionDates: [],
      status: 'draft',
      demonstration: false,
      verificationStatus: 'unverified',
    };
    expect(parseCalendarEventInput({ ...base, groupId: 'activities' }).groupId).toBe('activities');
    expect(parseCalendarEventInput({ ...base, groupId: 'local-coffee-club' }).groupId).toBe('local-coffee-club');
    expect(parseCalendarEventInput({ ...base, groupId: null }).groupId).toBeNull();
    expect(toFirestorePayload(parseCalendarEventInput(base), { createdAt: 'c', updatedAt: 'u' }).groupId).toBeNull();
    expect(() => parseCalendarEventInput({ ...base, groupId: 'Not A Group' })).toThrow();
    expect(() => parseCalendarEventInput({ ...base, groupId: 'local-' })).toThrow();
  });

  it('rejects impossible calendar dates, bad time ranges, and verified member-reported labels', () => {
    expect(() =>
      parseCalendarEventInput({
        title: 'Bad date',
        description: 'Should fail calendar date validation.',
        category: 'social',
        origin: 'independent',
        startDate: '2027-02-30',
        timeKnown: false,
        timezone: EVENT_TIMEZONE,
        repeats: 'none',
        exceptionDates: [],
        status: 'draft',
        demonstration: false,
        verificationStatus: 'unverified',
      }),
    ).toThrow();

    expect(() =>
      parseCalendarEventInput({
        title: 'Bad range',
        description: 'End time before start time.',
        category: 'social',
        origin: 'independent',
        startDate: '2027-01-12',
        timeKnown: true,
        startTime: '20:00',
        endTime: '19:00',
        timezone: EVENT_TIMEZONE,
        repeats: 'none',
        exceptionDates: [],
        status: 'draft',
        demonstration: false,
        verificationStatus: 'unverified',
      }),
    ).toThrow();

    expect(() =>
      parseCalendarEventInput({
        title: 'Member report',
        description: 'Must not be labeled verified official.',
        category: 'social',
        origin: 'member-reported',
        startDate: '2027-01-12',
        timeKnown: false,
        timezone: EVENT_TIMEZONE,
        repeats: 'none',
        exceptionDates: [],
        status: 'draft',
        demonstration: false,
        sourceType: 'member-report',
        verificationStatus: 'verified',
        verifiedDate: '2026-12-16',
      }),
    ).toThrow();
  });
});
