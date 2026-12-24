import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/firebase/config', () => ({
  isFirebaseConfigured: vi.fn(() => false),
}));

import { isFirebaseConfigured } from '../src/lib/firebase/config';
import { canEditOfficialListing, canManageAnnouncements, permissionsFor, persistenceAvailable } from '../src/lib/access';
import { expandDates, filterByCategories, listingsForFeed, monthCells, occurrencesFor, type CalendarOccurrence } from '../src/lib/calendar';
import { capacitySummary, describeSignupAttempt, publicContact } from '../src/lib/coordination';
import { buildIcs } from '../src/lib/ics';

function sample(overrides: Partial<CalendarOccurrence> = {}): CalendarOccurrence {
  return {
    id: 'sample',
    occurrenceDate: '2027-01-09',
    title: 'Demonstration: Member social',
    description: 'Demonstration of a social event.',
    category: 'social',
    href: '/calendar/sample/',
    official: false,
    demonstration: true,
    ...overrides,
  };
}

describe('calendar model', () => {
  it('expands a weekly series through the end date and no further', () => {
    expect(expandDates('2027-01-06', 'weekly', '2027-01-27')).toEqual([
      '2027-01-06',
      '2027-01-13',
      '2027-01-20',
      '2027-01-27',
    ]);
  });

  it('clamps a monthly date that does not exist', () => {
    expect(expandDates('2027-01-31', 'monthly', '2027-03-31')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
  });

  it('filters one category without dropping the others', () => {
    const items = [
      sample({ id: 'a', category: 'official' }),
      sample({ id: 'b', category: 'volunteer' }),
      sample({ id: 'c', category: 'social' }),
    ];
    expect(filterByCategories(items, ['official', 'social']).map((item) => item.id)).toEqual(['a', 'c']);
  });

  it('starts December 2026 on Tuesday', () => {
    const cells = monthCells('2026-12');
    expect(cells[0]).toBeNull();
    expect(cells[1]).toBeNull();
    expect(cells[2]).toEqual({ iso: '2026-12-01' });
    expect(cells).toHaveLength(35);
  });

  it('keeps demonstration dates out of the lodge feed', () => {
    const items = occurrencesFor({
      id: 'demo',
      title: 'Demonstration: House committee work session',
      description: 'Demonstration series.',
      category: 'committee',
      startDate: '2027-01-06',
      href: '/calendar/demo/',
      demonstration: true,
      repeats: 'weekly',
      repeatUntil: '2027-01-20',
      official: false,
    });
    expect(items).toHaveLength(3);
    expect(listingsForFeed(items)).toHaveLength(0);
    expect(listingsForFeed([...items, sample({ id: 'lodge', demonstration: false })])).toHaveLength(1);
  });
});

describe('roles and sign-up', () => {
  afterEach(() => {
    vi.mocked(isFirebaseConfigured).mockReturnValue(false);
  });

  it('turns announcement, calendar, and volunteer persistence on only with Firebase config', () => {
    expect(persistenceAvailable()).toBe(false);
    expect(permissionsFor('member').editOfficialListings).toBe(false);
    expect(permissionsFor('event-publisher').editOfficialListings).toBe(true);
    expect(permissionsFor('administrator').manageSite).toBe(true);
    expect(permissionsFor('volunteer-organizer').recordVolunteerHours).toBe(true);
    expect(permissionsFor('volunteer-organizer').organizeOpportunities).toBe(true);
    expect(permissionsFor('event-publisher').organizeOpportunities).toBe(false);
    expect(permissionsFor('administrator').manageAnnouncements).toBe(true);
    expect(permissionsFor('event-publisher').manageAnnouncements).toBe(false);
    expect(permissionsFor('volunteer-organizer').manageAnnouncements).toBe(false);
    expect(permissionsFor('member').manageAnnouncements).toBe(false);

    vi.mocked(isFirebaseConfigured).mockReturnValue(false);
    expect(persistenceAvailable()).toBe(false);
    expect(canManageAnnouncements('administrator')).toBe(false);
    expect(canEditOfficialListing('event-publisher')).toBe(false);
    expect(canEditOfficialListing('administrator')).toBe(false);

    vi.mocked(isFirebaseConfigured).mockReturnValue(true);
    expect(persistenceAvailable()).toBe(true);
    expect(canManageAnnouncements('administrator')).toBe(true);
    expect(canManageAnnouncements('event-publisher')).toBe(false);
    expect(canEditOfficialListing('event-publisher')).toBe(true);
    expect(canEditOfficialListing('administrator')).toBe(true);
    expect(canEditOfficialListing('member')).toBe(false);
  });

  it('refuses to describe a demonstration sign-up as a commitment', () => {
    const result = describeSignupAttempt();
    expect(result.recorded).toBe(false);
    expect(result.commitment).toBe(false);
    expect(result.message).toMatch(/not a volunteer commitment/i);
  });

  it('hides organizer-only contact and keeps demonstration capacity at a non-commitment', () => {
    expect(publicContact('organizers-only', 'Withheld sample contact')).toBeNull();
    expect(publicContact('public', 'Ask in person.')).toBe('Ask in person.');
    expect(capacitySummary(4, 0, true)).toMatch(/not a commitment/i);
  });
});

describe('ics export', () => {
  it('labels demonstration events and never adds attendees', () => {
    const ics = buildIcs(
      [
        sample({ status: 'cancelled', category: 'volunteer' }),
        sample({
          id: 'real',
          title: 'Lodge social',
          description: 'A verified social.',
          demonstration: false,
          occurrenceDate: '2027-02-01',
          startTime: '18:00',
          endTime: '20:00',
        }),
      ],
      { name: 'Test', description: 'Test feed' },
    );
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).toContain('STATUS:CONFIRMED');
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain('DEMONSTRATION. This is not a lodge event and not a volunteer commitment.');
    expect(ics).not.toContain('ATTENDEE');
    expect(ics).toContain('UID:sample-2027-01-09@1907.fyi');
  });
});
