import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEventDoc } from '../../../../src/lib/events/types';
import { buildDraft, searchCalendar, type ToolContext } from './calendar.js';
import { SCOPES } from '../config.js';

const listCalendarEvents = vi.hoisted(() => vi.fn());
const readCalendarEventPrivate = vi.hoisted(() => vi.fn());

vi.mock('../../../../src/lib/events/calendar-store', () => ({
  listCalendarEvents,
  readCalendarEvent: vi.fn(),
  readCalendarEventPrivate,
  commitCalendarMutation: vi.fn(),
}));

function eventDoc(overrides: Partial<CalendarEventDoc> = {}): CalendarEventDoc {
  return {
    id: 'evt-1',
    ...buildDraft({
      title: 'Pancake breakfast',
      description: 'Breakfast in the social quarters for members and guests.',
      category: 'social',
      origin: 'independent',
      startDate: '2027-03-06',
      repeats: 'none',
    }),
    endDate: null,
    startTime: null,
    endTime: null,
    location: null,
    repeatUntil: null,
    weekday: null,
    ordinalWeek: null,
    cancellationNotice: null,
    sourceUrl: null,
    sourceType: null,
    verifiedDate: null,
    groupId: null,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  } as CalendarEventDoc;
}

const firstTuesday = eventDoc({
  id: 'gmm-first',
  title: 'General Membership Meeting',
  description: 'First Tuesday membership meeting.',
  category: 'official',
  origin: 'lodge-official',
  startDate: '2027-01-05',
  repeats: 'monthly-weekday',
  repeatUntil: '2027-12-31',
  weekday: 2,
  ordinalWeek: 1,
  status: 'published',
});
const thirdTuesday = eventDoc({
  id: 'gmm-third',
  title: 'General Membership Meeting',
  description: 'Third Tuesday membership meeting.',
  category: 'official',
  origin: 'lodge-official',
  startDate: '2027-01-19',
  repeats: 'monthly-weekday',
  repeatUntil: '2027-12-31',
  weekday: 2,
  ordinalWeek: 3,
  status: 'published',
});
const musicDraft = eventDoc({
  id: 'music-night',
  title: 'Lodge music night',
  description: 'Draft music event for the social quarters.',
  startDate: '2027-02-26',
  status: 'draft',
});

function context(scopes: string[]): ToolContext {
  return {
    db: {} as ToolContext['db'],
    memberUid: 'publisher',
    grantId: 'grant-1',
    scopes,
    siteOrigin: 'https://1907.fyi',
    writesEnabled: true,
  };
}

describe('search_calendar handler', () => {
  beforeEach(() => {
    listCalendarEvents.mockReset();
    readCalendarEventPrivate.mockReset();
    listCalendarEvents.mockImplementation(async (_db: unknown, statuses?: string[]) => {
      const events = [firstTuesday, thirdTuesday, musicDraft];
      return statuses ? events.filter((event) => statuses.includes(event.status)) : events;
    });
    readCalendarEventPrivate.mockResolvedValue({ lastAuditId: 'audit-music' });
  });

  it('returns only membership meetings that actually occur on the requested February dates', async () => {
    const ctx = context([SCOPES.read, SCOPES.draft]);
    await expect(searchCalendar(ctx, { from: '2027-02-02', to: '2027-02-02', query: 'General Membership Meeting' })).resolves.toMatchObject({
      count: 1,
      events: [{ id: 'gmm-first', occurrences: ['2027-02-02'] }],
    });
    await expect(searchCalendar(ctx, { from: '2027-02-03', to: '2027-02-03', query: 'General Membership Meeting' })).resolves.toMatchObject({
      count: 0,
      events: [],
    });
    await expect(searchCalendar(ctx, { from: '2027-02-16', to: '2027-02-16', query: 'General Membership Meeting' })).resolves.toMatchObject({
      count: 1,
      events: [{ id: 'gmm-third', occurrences: ['2027-02-16'] }],
    });
    await expect(searchCalendar(ctx, { from: '2027-02-26', to: '2027-02-26', query: 'General Membership Meeting' })).resolves.toMatchObject({
      count: 0,
      events: [],
    });
  });

  it('counts a same-day draft only when includeDrafts is authorized', async () => {
    const drafter = context([SCOPES.read, SCOPES.draft]);
    const withDrafts = await searchCalendar(drafter, { from: '2027-02-26', to: '2027-02-26', includeDrafts: true });
    expect(withDrafts.count).toBe(1);
    expect(withDrafts.events).toMatchObject([{ id: 'music-night', occurrences: ['2027-02-26'], reviewUrl: 'https://1907.fyi/admin/calendar/?edit=music-night' }]);

    const reader = context([SCOPES.read]);
    await expect(searchCalendar(reader, { from: '2027-02-26', to: '2027-02-26', includeDrafts: true })).rejects.toMatchObject({
      code: 'insufficient_scope',
    });
    const publishedOnly = await searchCalendar(reader, { from: '2027-02-26', to: '2027-02-26' });
    expect(publishedOnly.count).toBe(0);
    expect(listCalendarEvents).toHaveBeenLastCalledWith(reader.db, ['published', 'cancelled']);
  });
});
