import { describe, expect, it } from 'vitest';
import { VOLUNTEER_QUERY_LIMITS } from '../src/lib/firebase/volunteer-opportunities';
import { computeDashboardStats } from '../src/lib/volunteers/dashboard-stats';
import { loadedRecordsStatsNote, mergeById } from '../src/lib/volunteers/paging';
import type { VolunteerOpportunityDoc } from '../src/lib/volunteers/types';

function stubOpportunity(
  id: string,
  overrides: Partial<VolunteerOpportunityDoc> = {},
): VolunteerOpportunityDoc {
  return {
    id,
    title: `Opportunity ${id}`,
    description: 'Test',
    kind: 'preparation',
    origin: 'independent',
    startDate: '2027-09-01',
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '18:00',
    location: 'Hall',
    timezone: 'America/New_York',
    skills: null,
    volunteersRequested: 2,
    confirmedCount: 1,
    status: 'open',
    cancellationNotice: null,
    contactVisibility: 'none',
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    relatedCalendarEventId: null,
    hasRegistrationHistory: false,
    registrationClosesAt: { seconds: 1_893_456_000, nanoseconds: 0 } as VolunteerOpportunityDoc['registrationClosesAt'],
    createdAt: { seconds: 1, nanoseconds: 0 } as VolunteerOpportunityDoc['createdAt'],
    updatedAt: { seconds: 1, nanoseconds: 0 } as VolunteerOpportunityDoc['updatedAt'],
    ...overrides,
  };
}

/** Simulate the board/calendar page walk clients use instead of silent multi-page fetch. */
function accumulatePages(
  all: VolunteerOpportunityDoc[],
  pageSize: number,
  pagesToTake: number,
): { loaded: VolunteerOpportunityDoc[]; hasMore: boolean } {
  let loaded: VolunteerOpportunityDoc[] = [];
  let offset = 0;
  for (let page = 0; page < pagesToTake; page += 1) {
    const slice = all.slice(offset, offset + pageSize);
    loaded = mergeById(loaded, slice);
    offset += pageSize;
    if (slice.length < pageSize) return { loaded, hasMore: false };
  }
  return { loaded, hasMore: offset < all.length };
}

describe('volunteer cursor paging helpers', () => {
  it('keeps the public and managed page sizes at Spark-friendly bounds', () => {
    expect(VOLUNTEER_QUERY_LIMITS.publicOpportunities).toBe(100);
    expect(VOLUNTEER_QUERY_LIMITS.managedOpportunities).toBe(100);
  });

  it('merges a second page of opportunities without duplicates', () => {
    const first = Array.from({ length: 100 }, (_, index) => stubOpportunity(`u-${index}`));
    const second = [
      stubOpportunity('u-99', { title: 'Updated last of page 1' }),
      ...Array.from({ length: 50 }, (_, index) => stubOpportunity(`u-${100 + index}`)),
    ];
    const merged = mergeById(first, second);
    expect(merged).toHaveLength(150);
    expect(merged.filter((item) => item.id === 'u-99')).toHaveLength(1);
    expect(merged.find((item) => item.id === 'u-99')?.title).toBe('Updated last of page 1');
    expect(merged.some((item) => item.id === 'u-149')).toBe(true);
  });

  it('exposes opportunities beyond the first 100 through a second bounded page', () => {
    const all = Array.from({ length: 150 }, (_, index) => stubOpportunity(`cal-${index}`));
    const pageSize = VOLUNTEER_QUERY_LIMITS.publicOpportunities;
    const first = accumulatePages(all, pageSize, 1);
    expect(first.loaded).toHaveLength(100);
    expect(first.hasMore).toBe(true);

    const second = accumulatePages(all, pageSize, 2);
    expect(second.loaded).toHaveLength(150);
    expect(second.hasMore).toBe(false);
    expect(new Set(second.loaded.map((item) => item.id)).size).toBe(150);
  });
});

describe('organizer dashboard partial statistics', () => {
  it('computes stats only from loaded rows and explains when more pages remain', () => {
    const all = Array.from({ length: 150 }, (_, index) =>
      stubOpportunity(`dash-${index}`, {
        volunteersRequested: 3,
        confirmedCount: 1,
        status: index % 10 === 0 ? 'filled' : 'open',
      }),
    );
    const pageSize = VOLUNTEER_QUERY_LIMITS.managedOpportunities;
    const first = accumulatePages(all, pageSize, 1);
    const partial = computeDashboardStats(first.loaded);
    const complete = computeDashboardStats(all);

    expect(first.hasMore).toBe(true);
    expect(partial.upcoming).toBe(100);
    expect(partial.requested).toBe(300);
    expect(partial.confirmed).toBe(100);
    expect(complete.upcoming).toBe(150);
    expect(complete.requested).toBe(450);

    const note = loadedRecordsStatsNote(first.loaded.length, first.hasMore);
    expect(note).toMatch(/100 loaded opportunities/i);
    expect(note).toMatch(/Load more/i);
    expect(loadedRecordsStatsNote(all.length, false)).toBeNull();
  });
});
