import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { CalendarEventDoc } from '../../../../src/lib/events/types';
import {
  buildDraft,
  createEventId,
  createInputShape,
  draftFieldShape,
  eventOccursInRange,
  findPossibleDuplicates,
  occurrenceDates,
  occurrencesInRange,
  publicationChecklist,
  reviewUrl,
  searchInputShape,
  searchReviewUrl,
  settleDeniedUpdate,
  ToolFailure,
  updateAuditId,
  updateInputShape,
} from './calendar.js';
import { SCOPES } from '../config.js';

const base = {
  title: 'Pancake breakfast',
  description: 'Breakfast in the social quarters for members and guests.',
  category: 'social' as const,
  origin: 'independent' as const,
  startDate: '2027-03-06',
  repeats: 'none' as const,
};

function failureCode(work: () => unknown): string | null {
  try {
    work();
    return null;
  } catch (error) {
    return error instanceof ToolFailure ? error.code : 'unexpected';
  }
}

function eventDoc(overrides: Partial<CalendarEventDoc> = {}): CalendarEventDoc {
  return {
    id: 'evt-1',
    ...buildDraft(base),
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

describe('draft validation', () => {
  it('always saves drafts and never invents a time', () => {
    const draft = buildDraft(base);
    expect(draft.status).toBe('draft');
    expect(draft.timeKnown).toBe(false);
    expect(draft.startTime).toBeNull();
    expect(draft.verificationStatus).toBe('unverified');
    expect(draft.verifiedDate).toBeNull();
  });

  it('marks the time known only when a start time is given', () => {
    const draft = buildDraft({ ...base, startTime: '08:00', endTime: '11:00' });
    expect(draft.timeKnown).toBe(true);
    expect(failureCode(() => buildDraft({ ...base, endTime: '11:00' }))).toBe('invalid_input');
  });

  it('requires a stated end date for repeating events and the weekday pattern for monthly-weekday', () => {
    expect(failureCode(() => buildDraft({ ...base, repeats: 'weekly' }))).toBe('invalid_input');
    expect(failureCode(() => buildDraft({ ...base, repeats: 'monthly-weekday', repeatUntil: '2027-12-31' }))).toBe('invalid_input');
    const series = buildDraft({ ...base, repeats: 'monthly-weekday', repeatUntil: '2027-12-31', weekday: 2, ordinalWeek: 1 });
    expect(series.weekday).toBe(2);
  });

  it('rejects impossible dates and member-reported official events', () => {
    expect(failureCode(() => buildDraft({ ...base, startDate: '2027-02-30' }))).toBe('invalid_input');
    expect(failureCode(() => buildDraft({ ...base, origin: 'member-reported', category: 'official' }))).toBe('invalid_input');
  });

  it('accepts the Other category in drafts and searches', () => {
    expect(buildDraft({ ...base, category: 'other' }).category).toBe('other');
    expect(draftFieldShape.category.safeParse('other').success).toBe(true);
    expect(draftFieldShape.category.safeParse('holiday').success).toBe(false);
    expect(searchInputShape.categories.safeParse(['official', 'social', 'volunteer', 'committee', 'other']).success).toBe(true);
  });

  it('refuses election content under the permanent editorial policy', () => {
    expect(failureCode(() => buildDraft({ ...base, title: 'Meet the candidates night' }))).toBe('election_policy');
    expect(failureCode(() => buildDraft({ ...base, description: 'Members vote for the new slate of officers.' }))).toBe('election_policy');
    expect(failureCode(() => buildDraft({ ...base, location: 'Ballot box in the lobby' }))).toBe('election_policy');
  });
});

describe('duplicates and idempotency', () => {
  it('replays a denied edit when the winning record appears after the version has already moved', async () => {
    let recordVisible = false;
    let versionReads = 0;
    const settled = await settleDeniedUpdate({
      replay: async () => (recordVisible ? { replayed: true } : null),
      versionChanged: async () => {
        versionReads += 1;
        // The winning batch becomes visible between the first record read and the version read.
        recordVisible = true;
        return true;
      },
    });
    expect(settled).toEqual({ outcome: 'replayed', value: { replayed: true } });
    expect(versionReads).toBe(1);
  });

  it('replays a denied edit when the winning record appears after the version still looked unchanged', async () => {
    let reads = 0;
    const settled = await settleDeniedUpdate({
      replay: async () => {
        reads += 1;
        return reads >= 2 ? { replayed: true } : null;
      },
      versionChanged: async () => false,
    });
    expect(settled).toEqual({ outcome: 'replayed', value: { replayed: true } });
  });

  it('reports a conflict only when the version moved and this key still has no record', async () => {
    const settled = await settleDeniedUpdate({
      replay: async () => null,
      versionChanged: async () => true,
    });
    expect(settled).toEqual({ outcome: 'conflict' });
  });

  it('leaves a denial in place when the version never moved and no record appears', async () => {
    const settled = await settleDeniedUpdate({
      replay: async () => null,
      versionChanged: async () => false,
    });
    expect(settled).toEqual({ outcome: 'denied' });
  });

  it('derives stable ids that depend on the member and key', () => {
    expect(createEventId('member-a', 'key-12345')).toBe(createEventId('member-a', 'key-12345'));
    expect(createEventId('member-a', 'key-12345')).not.toBe(createEventId('member-b', 'key-12345'));
    expect(createEventId('member-a', 'key-12345')).toMatch(/^mcp-[0-9a-f]{40}$/);
    expect(updateAuditId('member-a', 'evt', 'key-12345')).not.toBe(updateAuditId('member-a', 'evt-2', 'key-12345'));
  });

  it('flags events on the same date with a closely matching title', () => {
    const draft = buildDraft(base);
    const events = [
      eventDoc({ id: 'same', title: 'Pancake Breakfast!' }),
      eventDoc({ id: 'other-date', startDate: '2027-03-13' }),
      eventDoc({ id: 'other-title', title: 'Darts league night' }),
      eventDoc({ id: 'archived', status: 'archived' }),
      eventDoc({ id: 'series', title: 'Saturday pancake breakfast', startDate: '2027-02-06', repeats: 'monthly', repeatUntil: '2027-12-31' }),
    ];
    expect(findPossibleDuplicates(events, draft).map((event) => event.id)).toEqual(['same', 'series']);
  });
});

describe('recurring event search', () => {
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

  it('keeps membership meetings only on their actual February 2027 dates', () => {
    expect(occurrencesInRange(firstTuesday, '2027-02-02', '2027-02-02')).toEqual(['2027-02-02']);
    expect(occurrencesInRange(thirdTuesday, '2027-02-02', '2027-02-02')).toEqual([]);
    expect(eventOccursInRange(firstTuesday, '2027-02-03', '2027-02-03')).toBe(false);
    expect(eventOccursInRange(thirdTuesday, '2027-02-03', '2027-02-03')).toBe(false);
    expect(occurrencesInRange(thirdTuesday, '2027-02-16', '2027-02-16')).toEqual(['2027-02-16']);
    expect(occurrencesInRange(firstTuesday, '2027-02-16', '2027-02-16')).toEqual([]);
    expect(eventOccursInRange(firstTuesday, '2027-02-26', '2027-02-26')).toBe(false);
    expect(eventOccursInRange(thirdTuesday, '2027-02-26', '2027-02-26')).toBe(false);
  });

  it('handles weekly, monthly, last-weekday, exceptions, boundaries and Eastern calendar dates', () => {
    const weekly = eventDoc({
      id: 'weekly',
      startDate: '2027-03-07',
      repeats: 'weekly',
      repeatUntil: '2027-03-28',
      exceptionDates: ['2027-03-21'],
    });
    expect(occurrencesInRange(weekly, '2027-03-14', '2027-03-14')).toEqual(['2027-03-14']);
    expect(eventOccursInRange(weekly, '2027-03-21', '2027-03-21')).toBe(false);
    expect(occurrencesInRange(weekly, '2027-03-28', '2027-03-28')).toEqual(['2027-03-28']);
    expect(eventOccursInRange(weekly, '2027-03-29', '2027-03-29')).toBe(false);

    const monthly = eventDoc({ id: 'monthly', startDate: '2027-01-31', repeats: 'monthly', repeatUntil: '2027-04-30' });
    expect(occurrenceDates(monthly)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    expect(eventOccursInRange(monthly, '2027-02-27', '2027-02-27')).toBe(false);

    const lastTuesday = eventDoc({
      id: 'last-tue',
      startDate: '2027-01-26',
      repeats: 'monthly-weekday',
      repeatUntil: '2027-03-31',
      weekday: 2,
      ordinalWeek: -1,
    });
    expect(occurrencesInRange(lastTuesday, '2027-02-23', '2027-02-23')).toEqual(['2027-02-23']);
    expect(eventOccursInRange(lastTuesday, '2027-02-16', '2027-02-16')).toBe(false);

    const dstWeek = eventDoc({ id: 'dst', startDate: '2027-10-31', repeats: 'weekly', repeatUntil: '2027-11-14' });
    expect(occurrenceDates(dstWeek)).toEqual(['2027-10-31', '2027-11-07', '2027-11-14']);
  });

  it('includes a one-time multi-day event on an interior date and keeps the occurrence start', () => {
    const retreat = eventDoc({ id: 'retreat', startDate: '2027-02-01', endDate: '2027-02-05', repeats: 'none' });
    expect(eventOccursInRange(retreat, '2027-02-03', '2027-02-03')).toBe(true);
    expect(occurrencesInRange(retreat, '2027-02-03', '2027-02-03')).toEqual(['2027-02-01']);
    expect(eventOccursInRange(retreat, '2027-02-06', '2027-02-06')).toBe(false);
  });

  it('still expands a long weekly series past the website display cap', () => {
    const series = eventDoc({ id: 'long-weekly', startDate: '2026-01-04', repeats: 'weekly', repeatUntil: '2027-12-26' });
    expect(occurrenceDates(series).length).toBeGreaterThan(52);
    expect(occurrencesInRange(series, '2027-02-07', '2027-02-07')).toEqual(['2027-02-07']);
  });
});

describe('search review links and write schemas', () => {
  it('returns a review URL only for drafts on a draft-capable connection', () => {
    const draftEvent = eventDoc({ status: 'draft' });
    const published = eventDoc({ status: 'published' });
    expect(searchReviewUrl({ siteOrigin: 'https://1907.fyi', scopes: [SCOPES.read, SCOPES.draft] }, draftEvent)).toBe(
      'https://1907.fyi/admin/calendar/?edit=evt-1',
    );
    expect(searchReviewUrl({ siteOrigin: 'https://1907.fyi', scopes: [SCOPES.read] }, draftEvent)).toBeNull();
    expect(searchReviewUrl({ siteOrigin: 'https://1907.fyi', scopes: [SCOPES.read, SCOPES.draft] }, published)).toBeNull();
  });

  it('rejects unsupported write fields and a verified status', () => {
    const created = z.object(createInputShape).safeParse({ ...base, idempotencyKey: 'create-key-1', status: 'published' });
    expect(created.success).toBe(true);
    if (created.success) expect(created.data).not.toHaveProperty('status');
    expect(z.object(createInputShape).safeParse({ ...base, idempotencyKey: 'create-key-1', verificationStatus: 'verified' }).success).toBe(false);
    expect(updateInputShape.changes.safeParse({ title: 'Updated breakfast title', status: 'published' }).success).toBe(false);
    expect(draftFieldShape.verificationStatus.safeParse('verified').success).toBe(false);
    expect(updateInputShape.changes.safeParse({ verificationStatus: 'verified' }).success).toBe(false);
    expect(updateInputShape.changes.safeParse({ cancellationNotice: 'Cancelled' }).success).toBe(false);
  });
});

describe('publication review', () => {
  it('lists what an editor must still confirm for an official event', () => {
    const checklist = publicationChecklist(eventDoc({ category: 'official', origin: 'lodge-official' }));
    expect(checklist.join(' ')).toMatch(/attribute the source/i);
    expect(checklist.join(' ')).toMatch(/verified/i);
  });

  it('accepts a described offline source without asking for a link', () => {
    const checklist = publicationChecklist(eventDoc({ category: 'official', origin: 'lodge-official', sourceUrl: null, sourceMedium: 'offline', sourceAttribution: 'Notice posted on the lodge bulletin board' }));
    expect(checklist.join(' ')).not.toMatch(/attribute the source/i);
    expect(checklist.join(' ')).toMatch(/verified/i);
  });

  it('links to the existing website editor', () => {
    expect(reviewUrl({ siteOrigin: 'https://1907.fyi' }, 'mcp-abc')).toBe('https://1907.fyi/admin/calendar/?edit=mcp-abc');
  });
});
