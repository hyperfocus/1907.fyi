import { describe, expect, it } from 'vitest';
import type { CalendarEventDoc } from '../../../../src/lib/events/types';
import {
  buildDraft,
  createEventId,
  draftFieldShape,
  findPossibleDuplicates,
  publicationChecklist,
  reviewUrl,
  searchInputShape,
  settleDeniedUpdate,
  ToolFailure,
  updateAuditId,
} from './calendar.js';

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
