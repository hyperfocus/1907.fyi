import { describe, expect, it } from 'vitest';
import { formatDateWithWeekday, weekdayName } from '../src/lib/dates';
import { registrationClosesAtDate } from '../src/lib/volunteers/schedule';
import {
  isSeriesId,
  isValidStoredPlan,
  MAX_SERIES_OCCURRENCES,
  missingSeriesDates,
  monthlyWeekdayOrdinals,
  newSeriesId,
  planVolunteerSeries,
  seriesOccurrenceId,
  seriesScheduleChangeError,
  canonicalJson,
  isValidStoredApproval,
  sameSeriesApproval,
  seriesApprovalChanges,
  seriesChangeGroupKeys,
  seriesDateInput,
  seriesSummary,
  seriesTemplateFrom,
  seriesTemplateKeys,
  type SeriesApproval,
} from '../src/lib/volunteers/series';
import { VOLUNTEER_TIMEZONE, type VolunteerOpportunityDoc } from '../src/lib/volunteers/types';
import { parseVolunteerOpportunityInput } from '../src/lib/volunteers/validate';
import { publicOccurrencesFromOpportunities } from '../src/lib/firebase/volunteer-opportunities';
import { groupBySeries, opportunityTimes, staffingState } from '../src/scripts/volunteer-ui';

const today = '2027-01-01';

function plan(overrides: Partial<Parameters<typeof planVolunteerSeries>[0]>) {
  return planVolunteerSeries({ repeats: 'weekly', firstDate: '2027-03-05', lastDate: '2027-04-23', today, ...overrides });
}

describe('recurring volunteer schedule planning', () => {
  it('plans eight Fridays and removes one excluded Friday, leaving seven', () => {
    const result = plan({ excludedDates: ['2027-04-02'] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.generated).toHaveLength(8);
    expect(result.dates).toEqual([
      '2027-03-05',
      '2027-03-12',
      '2027-03-19',
      '2027-03-26',
      '2027-04-09',
      '2027-04-16',
      '2027-04-23',
    ]);
    expect(result.excluded).toEqual(['2027-04-02']);
    expect(new Set(result.dates.map(weekdayName))).toEqual(new Set(['Friday']));
  });

  it('keeps the weekday across the March daylight-saving change', () => {
    const result = plan({ firstDate: '2027-03-05', lastDate: '2027-03-19' });
    expect(result.ok && result.dates).toEqual(['2027-03-05', '2027-03-12', '2027-03-19']);
    // 4:00–8:00 PM Eastern: UTC-5 before March 14, UTC-4 after, so the wall-clock end stays 8:00 PM.
    const closes = ['2027-03-05', '2027-03-19'].map((startDate) =>
      registrationClosesAtDate({ startDate, endDate: null, timeKnown: true, endTime: '20:00', timezone: VOLUNTEER_TIMEZONE }).toISOString(),
    );
    expect(closes).toEqual(['2027-03-06T01:00:59.000Z', '2027-03-20T00:00:59.000Z']);
  });

  it('keeps the weekday across the November daylight-saving change', () => {
    const result = plan({ firstDate: '2027-10-29', lastDate: '2027-11-12' });
    expect(result.ok && result.dates).toEqual(['2027-10-29', '2027-11-05', '2027-11-12']);
    const closes = ['2027-11-05', '2027-11-12'].map((startDate) =>
      registrationClosesAtDate({ startDate, endDate: null, timeKnown: true, endTime: '20:00', timezone: VOLUNTEER_TIMEZONE }).toISOString(),
    );
    expect(closes).toEqual(['2027-11-06T00:00:59.000Z', '2027-11-13T01:00:59.000Z']);
  });

  it('plans monthly dates and clamps the 31st to each month end from the first date', () => {
    const result = plan({ repeats: 'monthly', firstDate: '2027-01-31', lastDate: '2027-05-31' });
    expect(result.ok && result.dates).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
  });

  it('uses February 29 in a leap year', () => {
    const result = plan({ repeats: 'monthly', firstDate: '2028-01-29', lastDate: '2028-03-29' });
    expect(result.ok && result.dates).toEqual(['2028-01-29', '2028-02-29', '2028-03-29']);
  });

  it('plans the first Friday of each month and the last Friday of each month', () => {
    expect(monthlyWeekdayOrdinals('2027-03-05')).toEqual([1]);
    const first = plan({ repeats: 'monthly-weekday', firstDate: '2027-03-05', lastDate: '2027-06-30', ordinalWeek: 1 });
    expect(first.ok && first.dates).toEqual(['2027-03-05', '2027-04-02', '2027-05-07', '2027-06-04']);

    expect(monthlyWeekdayOrdinals('2027-03-26')).toEqual([4, -1]);
    const last = plan({ repeats: 'monthly-weekday', firstDate: '2027-03-26', lastDate: '2027-05-31', ordinalWeek: -1 });
    expect(last.ok && last.dates).toEqual(['2027-03-26', '2027-04-30', '2027-05-28']);
  });

  it('refuses an ordinal that does not describe the first date', () => {
    const result = plan({ repeats: 'monthly-weekday', firstDate: '2027-03-05', lastDate: '2027-06-30', ordinalWeek: 3 });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain('is not the third Friday');
  });

  it('allows exactly the maximum and refuses one more without cutting anything off', () => {
    const atLimit = plan({ firstDate: '2027-03-05', lastDate: '2027-08-13' });
    expect(atLimit.ok && atLimit.dates).toHaveLength(MAX_SERIES_OCCURRENCES);

    const over = plan({ firstDate: '2027-03-05', lastDate: '2027-08-20' });
    expect(over.ok).toBe(false);
    expect(!over.ok && over.error).toContain('25 dates');
    expect(!over.ok && over.error).toContain('Nothing is cut off');
    expect(over.generated).toHaveLength(25);

    const excludedToFit = plan({ firstDate: '2027-03-05', lastDate: '2027-08-20', excludedDates: ['2027-04-02'] });
    expect(excludedToFit.ok && excludedToFit.dates).toHaveLength(24);
  });

  it('refuses very long ranges and reports them without truncating', () => {
    const tooLong = plan({ firstDate: '2027-03-05', lastDate: '2029-04-01' });
    expect(!tooLong.ok && tooLong.error).toContain('at most two years');
    const many = plan({ firstDate: '2027-03-05', lastDate: '2028-12-31' });
    expect(!many.ok && many.error).toContain('at least 52 dates');
  });

  it('refuses invalid ranges, past starts, missing end dates and empty schedules', () => {
    expect(plan({ lastDate: null }).ok).toBe(false);
    expect(plan({ lastDate: '2027-03-05' }).ok).toBe(false);
    expect(plan({ lastDate: '2027-02-01' }).ok).toBe(false);
    expect(plan({ firstDate: '2027-02-30' }).ok).toBe(false);
    expect(plan({ firstDate: '2026-12-25' }).ok).toBe(false);
    const allExcluded = plan({ lastDate: '2027-03-12', excludedDates: ['2027-03-05', '2027-03-12'] });
    expect(!allExcluded.ok && allExcluded.error).toContain('Every date is excluded');
    const stranger = plan({ excludedDates: ['2027-03-06'] });
    expect(!stranger.ok && stranger.error).toContain('not in this schedule');
  });

  it('plans one date for a one-time opportunity', () => {
    const once = plan({ repeats: 'none', lastDate: null });
    expect(once.ok && once.dates).toEqual(['2027-03-05']);
  });

  it('never produces the same date twice, and expanding a plan again gives the same dates', () => {
    const first = plan({ excludedDates: ['2027-03-19'] });
    const again = plan({ excludedDates: ['2027-03-19', '2027-03-19'] });
    expect(first).toEqual(again);
    expect(first.ok && new Set(first.dates).size).toBe(first.ok && first.dates.length);
  });
});

describe('series identity', () => {
  it('creates valid series ids and stable occurrence ids', () => {
    const id = newSeriesId(() => 0.5);
    expect(isSeriesId(id)).toBe(true);
    expect(isSeriesId('s-abc')).toBe(false);
    expect(isSeriesId('__proto__')).toBe(false);
    expect(seriesOccurrenceId(id, '2027-03-05')).toBe(`${id}-2027-03-05`);
  });

  it('validates stored plans and lists missing dates', () => {
    expect(isValidStoredPlan(['2027-03-05', '2027-03-12'])).toBe(true);
    expect(isValidStoredPlan([])).toBe(false);
    expect(isValidStoredPlan(['2027-03-05', '2027-03-05'])).toBe(false);
    expect(isValidStoredPlan(Array.from({ length: 25 }, (_, i) => `2027-01-${String(i + 1).padStart(2, '0')}`))).toBe(false);
    expect(missingSeriesDates(['2027-03-05', '2027-03-12', '2027-03-19'], ['2027-03-12'])).toEqual([
      '2027-03-05',
      '2027-03-19',
    ]);
  });

  it('summarizes the dates actually listed', () => {
    expect(seriesSummary(['2027-03-12', '2027-03-05', '2027-04-23'])).toBe('Fridays, March 5, 2027 to April 23, 2027 · 3 dates');
    expect(seriesSummary(['2027-03-05'])).toBe('Fridays, March 5, 2027 · 1 date');
    expect(seriesSummary(['2027-03-05', '2027-03-06'])).toBe('March 5, 2027 to March 6, 2027 · 2 dates');
    expect(formatDateWithWeekday('2027-03-05')).toBe('Friday, March 5, 2027');
  });
});

describe('changing one date of a schedule', () => {
  const existing = {
    seriesId: 'sabcdefabcdef',
    startDate: '2027-03-05',
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '20:00',
    confirmedCount: 0,
  };

  it('never moves a date', () => {
    expect(seriesScheduleChangeError(existing, { ...existing, startDate: '2027-03-06' })).toContain('cannot be changed');
    expect(seriesScheduleChangeError(existing, { ...existing, endDate: '2027-03-06' })).toContain('cannot be changed');
  });

  it('allows new times only while nobody is signed up', () => {
    expect(seriesScheduleChangeError(existing, { ...existing, startTime: '15:00' })).toBeNull();
    const staffed = { ...existing, confirmedCount: 1 };
    expect(seriesScheduleChangeError(staffed, { ...existing, startTime: '15:00' })).toContain('already signed up');
    expect(seriesScheduleChangeError(staffed, { ...existing })).toBeNull();
  });

  it('leaves one-time opportunities as they were', () => {
    expect(seriesScheduleChangeError({ ...existing, seriesId: undefined, confirmedCount: 3 }, { ...existing, startDate: '2027-04-01' })).toBeNull();
  });
});

describe('finishing an interrupted schedule', () => {
  const editorInput = {
    title: 'Friday kitchen help',
    description: 'Fictional example: cook, prepare and clean up.',
    kind: 'preparation',
    origin: 'independent',
    startDate: '2027-03-05',
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '20:00',
    location: 'Lodge kitchen',
    timezone: VOLUNTEER_TIMEZONE,
    skills: null,
    volunteersRequested: 5,
    status: 'draft',
    cancellationNotice: null,
    contactVisibility: 'organizers-only',
    contactLabel: 'Kitchen lead at the lodge office',
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    relatedCalendarEventId: null,
    groupId: null,
    serviceScope: 'lodge',
    details: { instructions: 'Use the side door.' },
    roles: [
      { id: 'cook', name: 'Cook', description: null, capacity: 2 },
      { id: 'prep', name: 'Prep helper', description: null, capacity: 2 },
      { id: 'cleanup', name: 'Cleanup', description: null, capacity: 1 },
    ],
  };
  const dates = ['2027-03-05', '2027-03-12', '2027-03-19'];
  const approval = (overrides: Record<string, unknown> = {}, list = dates): SeriesApproval => ({
    dates: list,
    template: seriesTemplateFrom({ ...editorInput, ...overrides }),
  });

  it('creates each missing date from the approved details, without counts, status or registrations', () => {
    const saved = approval({ confirmedCount: 2, roleConfirmed: { cook: 2 }, status: 'filled', hasRegistrationHistory: true });
    expect(Object.keys(saved.template).sort()).toEqual([...seriesTemplateKeys].sort());
    const input = seriesDateInput(saved, '2027-03-19', 'draft');
    const parsed = parseVolunteerOpportunityInput(input);
    expect(parsed.startDate).toBe('2027-03-19');
    expect(parsed.status).toBe('draft');
    expect(parsed.contactLabel).toBe('Kitchen lead at the lodge office');
    expect(parsed.roles?.map((role) => [role.id, role.capacity])).toEqual([
      ['cook', 2],
      ['prep', 2],
      ['cleanup', 1],
    ]);
    expect(input).not.toHaveProperty('confirmedCount');
    expect(input).not.toHaveProperty('roleConfirmed');
    expect(input).not.toHaveProperty('hasRegistrationHistory');
    expect(seriesDateInput(saved, '2027-03-12', 'open').status).toBe('open');
  });

  it('finds no change when only role ids differ, and names each changed part of the schedule', () => {
    const saved = approval();
    const renumbered = approval({
      roles: editorInput.roles.map((role, index) => ({ ...role, id: `role-${index}` })),
    });
    expect(seriesApprovalChanges(saved, renumbered)).toEqual([]);
    expect(sameSeriesApproval(saved, renumbered)).toBe(false);
    expect(sameSeriesApproval(saved, approval())).toBe(true);

    expect(seriesApprovalChanges(saved, approval({}, ['2027-03-05', '2027-03-12', '2027-03-26']))).toEqual(['dates or skipped dates']);
    expect(seriesApprovalChanges(saved, approval({}, ['2027-03-05', '2027-03-19']))).toEqual(['dates or skipped dates']);
    expect(seriesApprovalChanges(saved, approval({ startTime: '17:00' }))).toEqual(['times']);
    expect(seriesApprovalChanges(saved, approval({ location: 'Lodge hall' }))).toEqual(['location']);
    expect(seriesApprovalChanges(saved, approval({ groupId: 'activities' }))).toEqual(['sponsor']);
    expect(seriesApprovalChanges(saved, approval({ serviceScope: 'community' }))).toEqual(['lodge or community service']);
    expect(seriesApprovalChanges(saved, approval({ details: { instructions: 'Use the front door.' } }))).toEqual(['skills or details']);
    expect(seriesApprovalChanges(saved, approval({ contactLabel: 'Front desk' }))).toEqual(['contact']);
    expect(
      seriesApprovalChanges(
        saved,
        approval({ roles: editorInput.roles.map((role) => (role.id === 'cleanup' ? { ...role, capacity: 2 } : role)) }),
      ),
    ).toEqual(['roles or capacity']);
    expect(seriesApprovalChanges(saved, approval({ title: 'Saturday kitchen help', location: 'Lodge hall' }, dates.slice(1)))).toEqual([
      'dates or skipped dates',
      'title or description',
      'location',
    ]);
  });

  it('compares every approved field', () => {
    expect([...seriesChangeGroupKeys].sort()).toEqual([...seriesTemplateKeys].sort());
  });

  it('accepts only complete stored approvals', () => {
    const saved = approval();
    expect(isValidStoredApproval(saved)).toBe(true);
    expect(isValidStoredApproval(JSON.parse(JSON.stringify(saved)))).toBe(true);
    expect(isValidStoredApproval(null)).toBe(false);
    expect(isValidStoredApproval({ dates: saved.dates })).toBe(false);
    expect(isValidStoredApproval({ dates: [], template: saved.template })).toBe(false);
    expect(isValidStoredApproval({ dates: ['2027-03-05', '2027-03-05'], template: saved.template })).toBe(false);
    const { location: _location, ...partial } = saved.template;
    void _location;
    expect(isValidStoredApproval({ dates: saved.dates, template: partial })).toBe(false);
    expect(isValidStoredApproval({ dates: saved.dates, template: { ...saved.template, roles: null } })).toBe(false);
  });

  it('writes canonical JSON regardless of key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: undefined }] })).toBe(canonicalJson({ a: [{ d: 2 }], b: 1 }));
  });
});

function fridayShift(startDate: string, overrides: Partial<VolunteerOpportunityDoc> = {}): VolunteerOpportunityDoc {
  return {
    id: seriesOccurrenceId('sfridaykitch1', startDate),
    title: 'Friday kitchen help',
    description: 'Fictional test shift.',
    kind: 'preparation',
    origin: 'independent',
    startDate,
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '20:00',
    location: 'Lodge kitchen',
    timezone: VOLUNTEER_TIMEZONE,
    skills: null,
    volunteersRequested: 5,
    confirmedCount: 0,
    status: 'open',
    cancellationNotice: null,
    contactVisibility: 'organizers-only',
    contactLabel: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    relatedCalendarEventId: null,
    groupId: null,
    serviceScope: 'lodge',
    seriesId: 'sfridaykitch1',
    registrationClosesAt: null,
    hasRegistrationHistory: false,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  } as unknown as VolunteerOpportunityDoc;
}

describe('recurring shifts on the calendar and boards', () => {
  const shifts = [
    fridayShift('2027-03-05', { confirmedCount: 5, status: 'filled' }),
    fridayShift('2027-03-12', { confirmedCount: 2 }),
    fridayShift('2027-03-19', { status: 'cancelled', cancellationNotice: 'Kitchen closed.' }),
    fridayShift('2027-03-26', { status: 'draft' }),
    fridayShift('2027-11-05'),
    fridayShift('2027-11-12'),
  ];

  it('puts each published date on the calendar once, on its own date and link, at the same wall-clock time', () => {
    const entries = publicOccurrencesFromOpportunities(shifts);
    expect(entries.map((entry) => entry.occurrenceDate)).toEqual([
      '2027-03-05',
      '2027-03-12',
      '2027-03-19',
      '2027-11-05',
      '2027-11-12',
    ]);
    expect(new Set(entries.map((entry) => entry.href)).size).toBe(entries.length);
    expect(entries[1]!.href).toContain(encodeURIComponent('sfridaykitch1-2027-03-12'));
    expect(entries.every((entry) => entry.startTime === '16:00' && entry.endTime === '20:00')).toBe(true);
    expect(entries.find((entry) => entry.occurrenceDate === '2027-03-19')?.status).toBe('cancelled');
    expect(publicOccurrencesFromOpportunities([...shifts, ...shifts])).toHaveLength(entries.length * 2);
  });

  it('groups a schedule without dropping full or cancelled dates', () => {
    const oneTime = fridayShift('2027-03-06', { id: 'one-time', seriesId: undefined });
    const groups = groupBySeries([shifts[2]!, oneTime, shifts[0]!, shifts[1]!, shifts[1]!]);
    expect(groups.map((group) => group.key)).toEqual(['sfridaykitch1', 'one-time']);
    expect(groups[0]!.items.map((item) => item.startDate)).toEqual(['2027-03-05', '2027-03-12', '2027-03-19']);
    expect(groups[1]!.seriesId).toBeNull();
  });

  it('labels staffing per date', () => {
    expect(shifts.slice(0, 3).map(staffingState)).toEqual(['full', 'partial', 'cancelled']);
    expect(staffingState(shifts[4]!)).toBe('empty');
    expect(opportunityTimes(shifts[0]!)).toBe('4:00 PM–8:00 PM');
    expect(opportunityTimes({ timeKnown: false, startTime: null, endTime: null })).toBe('Time not stated');
  });
});
