import { describe, expect, it } from 'vitest';
import {
  ANNOUNCEMENT_PAGE_SIZE,
  groupAnnouncementsByCategory,
  loadedAnnouncementsNote,
  mergePublicAnnouncementPage,
} from '../src/lib/announcements/paging';
import type { AnnouncementDoc } from '../src/lib/announcements/types';
import {
  announcementVisibility,
  isNeverExpires,
  isPubliclyVisible,
  neverExpiresDate,
  parseDateTimeLocal,
  sortPublicAnnouncements,
  toDateTimeLocal,
} from '../src/lib/announcements/visibility';

const NOW = Date.parse('2027-03-01T12:00:00Z');
const HOUR = 3_600_000;

function stamp(ms: number) {
  return { toMillis: () => ms };
}

function make(index: number, overrides: Partial<AnnouncementDoc> = {}): AnnouncementDoc {
  return {
    id: `a${String(index).padStart(3, '0')}`,
    title: `Notice ${index}`,
    summary: 'A short summary that is long enough.',
    body: 'Body text.',
    category: (['announcement', 'education', 'community'] as const)[index % 3],
    origin: 'independent',
    status: 'published',
    pinned: false,
    publishAt: stamp(NOW - index * HOUR),
    expiresAt: stamp(neverExpiresDate().getTime()),
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'verified',
    verifiedDate: '2027-02-01',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe('announcement visibility', () => {
  it('mirrors the rules window: published, publishAt <= now, expiresAt > now', () => {
    expect(isPubliclyVisible(make(1), NOW)).toBe(true);
    expect(isPubliclyVisible(make(1, { status: 'draft' }), NOW)).toBe(false);
    expect(isPubliclyVisible(make(1, { status: 'archived' }), NOW)).toBe(false);
    expect(isPubliclyVisible(make(1, { publishAt: stamp(NOW) }), NOW)).toBe(true);
    expect(isPubliclyVisible(make(1, { publishAt: stamp(NOW + 1) }), NOW)).toBe(false);
    expect(isPubliclyVisible(make(1, { expiresAt: stamp(NOW) }), NOW)).toBe(false);
    expect(isPubliclyVisible(make(1, { expiresAt: stamp(NOW + 1) }), NOW)).toBe(true);
    expect(isPubliclyVisible(make(1, { publishAt: null }), NOW)).toBe(false);
  });

  it('derives draft, scheduled, live, expired, and archived labels', () => {
    expect(announcementVisibility(make(1, { status: 'draft' }), NOW)).toBe('draft');
    expect(announcementVisibility(make(1, { status: 'archived' }), NOW)).toBe('archived');
    expect(announcementVisibility(make(1, { publishAt: stamp(NOW + HOUR) }), NOW)).toBe('scheduled');
    expect(announcementVisibility(make(1, { expiresAt: stamp(NOW - 1) }), NOW)).toBe('expired');
    expect(announcementVisibility(make(1), NOW)).toBe('live');
  });

  it('treats the far-future sentinel as no expiration', () => {
    expect(isNeverExpires(stamp(neverExpiresDate().getTime()))).toBe(true);
    expect(isNeverExpires(stamp(NOW))).toBe(false);
    expect(toDateTimeLocal(stamp(neverExpiresDate().getTime()))).toBe('');
  });

  it('parses datetime-local as America/New_York wall time across DST', () => {
    expect(parseDateTimeLocal('2027-01-15T09:30')?.toISOString()).toBe('2027-01-15T14:30:00.000Z');
    expect(parseDateTimeLocal('2027-07-15T09:30')?.toISOString()).toBe('2027-07-15T13:30:00.000Z');
    expect(parseDateTimeLocal('')).toBeNull();
    expect(Number.isNaN(parseDateTimeLocal('tomorrow')!.getTime())).toBe(true);
    expect(toDateTimeLocal(stamp(Date.parse('2027-07-15T13:30:00.000Z')))).toBe('2027-07-15T09:30');
  });
});

describe('announcement paging and ordering', () => {
  it('orders pinned first, then newest publishAt', () => {
    const items = [make(3), make(1), make(5, { pinned: true }), make(2, { pinned: true })];
    expect(sortPublicAnnouncements(items).map((item) => item.id)).toEqual(['a002', 'a005', 'a001', 'a003']);
  });

  it('merges more than one page (>100 rows) without duplicates and keeps pins on top', () => {
    const all = Array.from({ length: 230 }, (_, index) => make(index + 1, { pinned: index + 1 === 180 }));
    const page1 = all.slice(0, ANNOUNCEMENT_PAGE_SIZE);
    const page2 = all.slice(ANNOUNCEMENT_PAGE_SIZE - 5, ANNOUNCEMENT_PAGE_SIZE * 2);
    const page3 = all.slice(ANNOUNCEMENT_PAGE_SIZE * 2);

    let shown = mergePublicAnnouncementPage([], page1, NOW);
    expect(shown).toHaveLength(100);
    expect(shown[0]!.pinned).toBe(false);

    shown = mergePublicAnnouncementPage(shown, page2, NOW);
    expect(shown).toHaveLength(200);
    expect(new Set(shown.map((item) => item.id)).size).toBe(200);
    // A pinned row that arrives on a later page moves to the top.
    expect(shown[0]!.id).toBe('a180');

    shown = mergePublicAnnouncementPage(shown, page3, NOW);
    expect(shown).toHaveLength(230);
    expect(shown.slice(1).map((item) => item.id)).toEqual(
      all.filter((item) => item.id !== 'a180').map((item) => item.id),
    );
  });

  it('drops rows that are not visible (partial visibility between pages)', () => {
    const page = [
      make(1),
      make(2, { expiresAt: stamp(NOW - 1) }),
      make(3, { publishAt: stamp(NOW + HOUR) }),
      make(4, { status: 'draft' }),
      make(5),
    ];
    expect(mergePublicAnnouncementPage([], page, NOW).map((item) => item.id)).toEqual(['a001', 'a005']);
    // A row that expired since the first page is removed on the next merge.
    const later = NOW + 2 * HOUR;
    const shown = mergePublicAnnouncementPage([make(1, { expiresAt: stamp(NOW + HOUR) })], [make(5)], later);
    expect(shown.map((item) => item.id)).toEqual(['a005']);
  });

  it('groups by category with pinned ordering inside each group', () => {
    const groups = groupAnnouncementsByCategory([make(3), make(6, { pinned: true }), make(9), make(1)]);
    expect(groups.announcement.map((item) => item.id)).toEqual(['a006', 'a003', 'a009']);
    expect(groups.education.map((item) => item.id)).toEqual(['a001']);
    expect(groups.community).toEqual([]);
  });

  it('tells readers when more pages exist', () => {
    expect(loadedAnnouncementsNote(100, true)).toMatch(/Load more/);
    expect(loadedAnnouncementsNote(1, false)).toBe('Showing 1 live announcement.');
  });
});
