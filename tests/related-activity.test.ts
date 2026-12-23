import { describe, expect, it } from 'vitest';
import { EVENT_TIMEZONE, type CalendarEventDoc } from '../src/lib/events/types';
import { relatedActivitySummary, upcomingEventOccurrences } from '../src/lib/organization/related-activity';

function event(overrides: Partial<CalendarEventDoc> = {}): CalendarEventDoc {
  return {
    id: 'evt_1',
    title: 'Kitchen work day',
    description: 'Committee work day in the kitchen.',
    category: 'social',
    origin: 'independent',
    startDate: '2027-01-16',
    endDate: null,
    timeKnown: true,
    startTime: '10:00',
    endTime: '12:00',
    location: 'Kitchen',
    timezone: EVENT_TIMEZONE,
    repeats: 'none',
    repeatUntil: null,
    weekday: null,
    ordinalWeek: null,
    exceptionDates: [],
    status: 'published',
    cancellationNotice: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: 'independent-editor',
    verificationStatus: 'unverified',
    verifiedDate: null,
    groupId: 'activities',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe('committee related events', () => {
  it('lists upcoming public dates soonest first and drops past dates and drafts', () => {
    const items = upcomingEventOccurrences(
      [
        event({ id: 'later', startDate: '2027-02-01' }),
        event({ id: 'past', startDate: '2027-01-01' }),
        event({ id: 'draft', startDate: '2027-01-20', status: 'draft' }),
        event({ id: 'cancelled', startDate: '2027-01-18', status: 'cancelled', cancellationNotice: 'Rescheduled.' }),
        event({ id: 'today', startDate: '2027-01-10' }),
      ],
      '2027-01-10',
    );
    expect(items.map((item) => item.id)).toEqual(['today', 'cancelled', 'later']);
    expect(items[0]?.href).toContain('today');
  });

  it('expands repeating events and caps the list', () => {
    const weekly = event({ repeats: 'weekly', startDate: '2027-01-04', repeatUntil: '2027-03-29' });
    const items = upcomingEventOccurrences([weekly], '2027-01-10', 3);
    expect(items.map((item) => item.occurrenceDate)).toEqual(['2027-01-11', '2027-01-18', '2027-01-25']);
  });
});

describe('committee related activity summary', () => {
  it('summarizes what is posted', () => {
    expect(relatedActivitySummary({ events: 2, announcements: 1, volunteers: 3 })).toBe(
      '2 upcoming event dates, 1 current announcement and 3 open volunteer dates.',
    );
    expect(relatedActivitySummary({ events: 0, announcements: 0, volunteers: 1 })).toBe('1 open volunteer date.');
  });

  it('gives one empty state instead of a placeholder per list', () => {
    expect(relatedActivitySummary({ events: 0, announcements: 0, volunteers: 0 })).toMatch(/^Nothing from this group/);
  });

  it('says when a list could not load', () => {
    expect(relatedActivitySummary({ events: null, announcements: 0, volunteers: 0 })).toMatch(/^Some items could not load/);
    expect(relatedActivitySummary({ events: 1, announcements: null, volunteers: 0 })).toMatch(
      /^1 upcoming event date\. Some items could not load/,
    );
  });
});
