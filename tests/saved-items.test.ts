import { describe, expect, it } from 'vitest';
import {
  calendarBookmarkKey,
  compareSchedule,
  isCalendarOccurrenceBookmarked,
  mergeSavedItemPages,
} from '../src/lib/saved/bookmarks';
import { matchSavedCalendarOccurrence } from '../src/lib/saved/resolve';
import {
  isSavedItemType,
  savedItemDocumentId,
  type ResolvedSavedItem,
} from '../src/lib/saved/types';
import type { CalendarEventDoc } from '../src/lib/events/types';

function resolved(
  overrides: Partial<ResolvedSavedItem> & Pick<ResolvedSavedItem, 'id' | 'type' | 'sourceId'>,
): ResolvedSavedItem {
  return {
    occurrenceId: null,
    savedAt: null,
    available: true,
    title: overrides.id,
    href: `/${overrides.id}/`,
    detail: null,
    unavailableReason: null,
    ...overrides,
  };
}

function recurringEvent(overrides: Partial<CalendarEventDoc> = {}): CalendarEventDoc {
  return {
    id: 'evt-weekly',
    title: 'Weekly social',
    description: 'Test series',
    category: 'social',
    origin: 'independent',
    startDate: '2027-03-02',
    timeKnown: true,
    startTime: '19:00',
    endTime: '21:00',
    location: 'Lodge hall',
    timezone: 'America/New_York',
    repeats: 'weekly',
    repeatUntil: '2027-03-23',
    weekday: null,
    ordinalWeek: null,
    exceptionDates: [],
    status: 'published',
    cancellationNotice: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe('saved item identifiers', () => {
  it('builds deterministic ids and rejects unsafe source ids', () => {
    expect(savedItemDocumentId('article', 'privacy')).toBe('article_privacy');
    expect(savedItemDocumentId('calendar', 'evt1', '2026-12-20')).toBe('calendar_evt1_2026-12-20');
    expect(() => savedItemDocumentId('article', '../evil')).toThrow(/invalid/i);
    expect(() => savedItemDocumentId('calendar', 'evt1', 'not-a-date')).toThrow(/occurrence/i);
    expect(isSavedItemType('volunteer')).toBe(true);
    expect(isSavedItemType('membership')).toBe(false);
  });
});

describe('saved item page merge', () => {
  it('replaces on full refresh even when ids already existed', () => {
    const existing = [
      resolved({ id: 'article_privacy', type: 'article', sourceId: 'privacy', title: 'Old privacy' }),
      resolved({ id: 'article_terms', type: 'article', sourceId: 'terms', title: 'Terms' }),
    ];
    const page = [
      resolved({ id: 'article_privacy', type: 'article', sourceId: 'privacy', title: 'Privacy Policy' }),
    ];
    const merged = mergeSavedItemPages(existing, page, false);
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0]?.title).toBe('Privacy Policy');
    expect([...merged.ids]).toEqual(['article_privacy']);
  });

  it('appends later pages without dropping earlier bookmarks', () => {
    const page1 = [
      resolved({ id: 'article_a', type: 'article', sourceId: 'a' }),
      resolved({ id: 'article_b', type: 'article', sourceId: 'b' }),
    ];
    const first = mergeSavedItemPages([], page1, false);
    const page2 = [
      resolved({ id: 'article_b', type: 'article', sourceId: 'b' }),
      resolved({ id: 'article_c', type: 'article', sourceId: 'c' }),
    ];
    const merged = mergeSavedItemPages(first.items, page2, true);
    expect(merged.items.map((row) => row.id)).toEqual(['article_a', 'article_b', 'article_c']);
  });
});

describe('calendar occurrence bookmarks', () => {
  it('matches source id with occurrence date and does not mark the whole series', () => {
    const bookmarks = [
      { type: 'calendar' as const, sourceId: 'evt1', occurrenceId: '2027-03-09' },
    ];
    expect(isCalendarOccurrenceBookmarked('evt1', '2027-03-09', bookmarks)).toBe(true);
    expect(isCalendarOccurrenceBookmarked('evt1', '2027-03-16', bookmarks)).toBe(false);
    expect(calendarBookmarkKey('evt1', '2027-03-09')).toBe('evt1:2027-03-09');
    expect(isCalendarOccurrenceBookmarked('evt1', '2027-03-09', [
      { type: 'calendar', sourceId: 'evt1', occurrenceId: null },
    ])).toBe(false);
  });

  it('resolves recurring occurrences and treats exceptions as unavailable', () => {
    const event = recurringEvent();
    expect(matchSavedCalendarOccurrence(event, '2027-03-09')?.occurrenceDate).toBe('2027-03-09');
    expect(matchSavedCalendarOccurrence(event, '2027-03-16')?.occurrenceDate).toBe('2027-03-16');

    const withException = recurringEvent({ exceptionDates: ['2027-03-16'] });
    expect(matchSavedCalendarOccurrence(withException, '2027-03-16')).toBeNull();
    expect(matchSavedCalendarOccurrence(withException, '2027-03-09')?.occurrenceDate).toBe(
      '2027-03-09',
    );
  });

  it('returns null when the schedule no longer includes the saved date', () => {
    const shortened = recurringEvent({ repeatUntil: '2027-03-09' });
    expect(matchSavedCalendarOccurrence(shortened, '2027-03-23')).toBeNull();
  });
});

describe('schedule ordering', () => {
  it('orders by date then time', () => {
    const rows = [
      { startDate: '2027-03-10', startTime: '18:00', title: 'B' },
      { startDate: '2027-03-10', startTime: '09:00', title: 'A' },
      { startDate: '2027-03-09', startTime: '20:00', title: 'C' },
    ];
    const sorted = [...rows].sort(compareSchedule);
    expect(sorted.map((row) => row.title)).toEqual(['C', 'A', 'B']);
  });
});
