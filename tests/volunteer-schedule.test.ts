import { describe, expect, it } from 'vitest';
import {
  isOpportunityOver,
  registrationClosesAtDate,
  wallTimeInZoneToUtc,
} from '../src/lib/volunteers/schedule';
import { VOLUNTEER_TIMEZONE } from '../src/lib/volunteers/types';

describe('volunteer America/New_York expiration', () => {
  it('converts January EST wall time to the correct UTC instant', () => {
    // 2027-01-15 18:00 EST = UTC-5 → 23:00 UTC
    const utc = wallTimeInZoneToUtc('2027-01-15', '18:00:00', VOLUNTEER_TIMEZONE);
    expect(utc.toISOString()).toBe('2027-01-15T23:00:00.000Z');
  });

  it('converts July EDT wall time to the correct UTC instant', () => {
    // 2027-07-15 18:00 EDT = UTC-4 → 22:00 UTC
    const utc = wallTimeInZoneToUtc('2027-07-15', '18:00:00', VOLUNTEER_TIMEZONE);
    expect(utc.toISOString()).toBe('2027-07-15T22:00:00.000Z');
  });

  it('closes at the last second of a known end-time minute', () => {
    const january = registrationClosesAtDate({
      startDate: '2027-01-15',
      endDate: null,
      timeKnown: true,
      endTime: '18:00',
      timezone: VOLUNTEER_TIMEZONE,
    });
    expect(january.toISOString()).toBe('2027-01-15T23:00:59.000Z');

    const july = registrationClosesAtDate({
      startDate: '2027-07-15',
      endDate: null,
      timeKnown: true,
      endTime: '18:00',
      timezone: VOLUNTEER_TIMEZONE,
    });
    expect(july.toISOString()).toBe('2027-07-15T22:00:59.000Z');
  });

  it('closes at 23:59:59 Eastern when no time is specified', () => {
    const january = registrationClosesAtDate({
      startDate: '2027-01-15',
      endDate: null,
      timeKnown: false,
      endTime: null,
      timezone: VOLUNTEER_TIMEZONE,
    });
    expect(january.toISOString()).toBe('2027-01-16T04:59:59.000Z');

    const july = registrationClosesAtDate({
      startDate: '2027-07-15',
      endDate: null,
      timeKnown: false,
      endTime: null,
      timezone: VOLUNTEER_TIMEZONE,
    });
    expect(july.toISOString()).toBe('2027-07-16T03:59:59.000Z');
  });

  it('uses the same boundary for isOpportunityOver and registrationClosesAtDate', () => {
    const opportunity = {
      startDate: '2027-01-15',
      endDate: null,
      timeKnown: true,
      endTime: '18:00',
      timezone: VOLUNTEER_TIMEZONE,
      registrationClosesAt: registrationClosesAtDate({
        startDate: '2027-01-15',
        endDate: null,
        timeKnown: true,
        endTime: '18:00',
        timezone: VOLUNTEER_TIMEZONE,
      }),
    };
    expect(isOpportunityOver(opportunity, undefined, new Date('2027-01-15T22:59:00Z'))).toBe(false);
    expect(isOpportunityOver(opportunity, undefined, new Date('2027-01-15T23:01:00Z'))).toBe(true);
  });
});
