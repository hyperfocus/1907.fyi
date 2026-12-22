import { describe, expect, it } from 'vitest';
import {
  attendanceHref,
  attendanceOpen,
  attendanceOpensAt,
  attendanceStatusLabels,
  attendanceStatusOf,
  attendanceSummary,
  attendanceSummaryText,
  checkAttendanceAccess,
  easternOffsetHoursForDate,
  planAttendanceChange,
  recordAttendanceGroupIds,
  rulesStartInstant,
} from '../src/lib/volunteers/attendance';
import { wallTimeInZoneToUtc } from '../src/lib/volunteers/schedule';
import { grantCapabilities, type OrganizationGrantRecord } from '../src/lib/organization/operations/types';
import { grantCapabilityLabels } from '../src/lib/organization/operations/labels';

const at = (ms: number) => ({ toMillis: () => ms });

const friday = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'kitchen-1106',
    status: 'open' as const,
    startDate: '2026-11-06',
    startTime: '16:00',
    timeKnown: true,
    timezone: 'America/New_York',
    groupId: 'kitchen',
    ...overrides,
  }) as Parameters<typeof checkAttendanceAccess>[0]['opportunity'] & { id: string };

/** 16:00 Eastern on Friday, November 6, 2026 (EST, after the November 1 change). */
const START = Date.UTC(2026, 10, 6, 21, 0);

const grant = (overrides: Partial<OrganizationGrantRecord> = {}) =>
  ({
    uid: 'coord',
    groupId: 'kitchen',
    capabilities: ['record-attendance'],
    status: 'active',
    expiresAt: at(START + 86_400_000),
    ...overrides,
  }) as unknown as OrganizationGrantRecord;

describe('attendance state machine', () => {
  const plan = (overrides: Partial<Parameters<typeof planAttendanceChange>[0]> = {}) =>
    planAttendanceChange({
      actorUid: 'organizer',
      memberUid: 'member',
      current: null,
      registration: { status: 'confirmed' },
      target: 'attended',
      started: true,
      ...overrides,
    });

  it('defaults to Not yet recorded and labels each state', () => {
    expect(attendanceStatusOf(null)).toBe('unrecorded');
    expect(attendanceStatusOf({ status: 'bogus' as never })).toBe('unrecorded');
    expect(attendanceStatusLabels).toEqual({ unrecorded: 'Not yet recorded', attended: 'Attended', absent: 'Did not attend' });
  });

  it('records, corrects and clears with one version and one audit per change', () => {
    expect(plan()).toEqual({ kind: 'write', version: 1, auditId: 'member__v1', previousStatus: 'unrecorded' });
    expect(plan({ current: { status: 'attended', version: 1 }, target: 'absent' })).toEqual({
      kind: 'write',
      version: 2,
      auditId: 'member__v2',
      previousStatus: 'attended',
    });
    expect(plan({ current: { status: 'absent', version: 2 }, target: 'unrecorded' })).toMatchObject({ kind: 'write', version: 3 });
  });

  it('refuses self-recording, early recording, unregistered members and no-op changes', () => {
    expect(plan({ actorUid: 'member' })).toEqual({ kind: 'refused', reason: 'self' });
    expect(plan({ started: false })).toEqual({ kind: 'refused', reason: 'not-started' });
    expect(plan({ registration: null })).toEqual({ kind: 'refused', reason: 'not-registered' });
    expect(plan({ registration: { status: 'cancelled' } })).toEqual({ kind: 'refused', reason: 'not-registered' });
    expect(plan({ current: { status: 'attended', version: 1 } })).toEqual({ kind: 'refused', reason: 'unchanged' });
  });

  it('lets an existing record be corrected after the member cancels, but never starts one', () => {
    expect(
      plan({ current: { status: 'attended', version: 1 }, registration: { status: 'cancelled' }, target: 'absent' }),
    ).toMatchObject({ kind: 'write', version: 2 });
  });

  it('summarizes confirmed registrations apart from staffing', () => {
    const map = new Map([
      ['a', { status: 'attended' as const }],
      ['b', { status: 'absent' as const }],
      ['gone', { status: 'attended' as const }],
    ]);
    const summary = attendanceSummary(['a', 'b', 'c'], map);
    expect(summary).toEqual({ registered: 3, attended: 1, absent: 1, unrecorded: 1 });
    expect(attendanceSummaryText(summary)).toBe('3 registered · 1 attended · 1 did not attend · 1 not yet recorded');
  });
});

describe('when attendance opens', () => {
  it('matches the Intl time zone offset on every day of several years, like the rules', () => {
    for (const year of [2026, 2027, 2028, 2030]) {
      for (let day = Date.UTC(year, 0, 1); day < Date.UTC(year + 1, 0, 1); day += 86_400_000) {
        const iso = new Date(day).toISOString().slice(0, 10);
        const noon = wallTimeInZoneToUtc(iso, '12:00', 'America/New_York');
        expect(noon.getUTCHours() - 12, iso).toBe(easternOffsetHoursForDate(iso));
      }
    }
  });

  it('opens at the start time in Eastern time, never earlier than the rules allow', () => {
    expect(rulesStartInstant(friday()).getTime()).toBe(START);
    expect(attendanceOpensAt(friday()).getTime()).toBe(START);
    expect(attendanceOpen(friday(), START - 60_000)).toBe(false);
    expect(attendanceOpen(friday(), START)).toBe(true);
    expect(attendanceOpensAt(friday({ timeKnown: false, startTime: null })).getTime()).toBe(Date.UTC(2026, 10, 6, 5, 0));
  });

  it('is closed for cancelled and archived dates and open for completed ones', () => {
    expect(attendanceOpen(friday({ status: 'cancelled' }), START + 1)).toBe(false);
    expect(attendanceOpen(friday({ status: 'archived' }), START + 1)).toBe(false);
    expect(attendanceOpen(friday({ status: 'completed' }), START + 1)).toBe(true);
  });
});

describe('attendance access', () => {
  const check = (overrides: Partial<Parameters<typeof checkAttendanceAccess>[0]> = {}) =>
    checkAttendanceAccess({ opportunity: friday(), manager: false, grants: [grant()], nowMs: START + 1, previous: null, ...overrides });

  it('allows organizers by role and coordinators by a current record-attendance grant for the sponsor', () => {
    expect(check({ manager: true, grants: [] })).toMatchObject({ kind: 'ok', context: { via: 'role' } });
    expect(check()).toEqual({
      kind: 'ok',
      context: { opportunityId: 'kitchen-1106', groupId: 'kitchen', via: 'grant' },
      grantExpiresAtMs: START + 86_400_000,
    });
  });

  it('never accepts interest, find-volunteers, other-group, expired or revoked grants', () => {
    for (const other of [
      grant({ capabilities: ['review-interest'] as never }),
      grant({ capabilities: ['find-volunteers'] as never }),
      grant({ groupId: 'bingo' }),
      grant({ expiresAt: at(START) as never }),
      grant({ status: 'revoked' as never }),
    ]) {
      expect(check({ grants: [other] })).toEqual({ kind: 'lost', reason: 'no-access' });
    }
    expect(check({ opportunity: friday({ groupId: null }) })).toEqual({ kind: 'lost', reason: 'no-access' });
  });

  it('clears before the start, after cancellation, and when the sponsor changes', () => {
    expect(check({ nowMs: START - 1 })).toEqual({ kind: 'lost', reason: 'not-started' });
    expect(check({ opportunity: friday({ status: 'cancelled' }) })).toEqual({ kind: 'lost', reason: 'closed' });
    expect(check({ opportunity: null })).toEqual({ kind: 'lost', reason: 'closed' });
    expect(
      check({ previous: { opportunityId: 'kitchen-1106', groupId: 'bingo', via: 'grant' } }),
    ).toEqual({ kind: 'changed' });
  });

  it('lists the groups a coordinator records attendance for, and links to the recording page', () => {
    expect(
      recordAttendanceGroupIds(
        [grant(), grant({ groupId: 'bingo', capabilities: ['find-volunteers'] as never }), grant({ groupId: 'bar' })],
        START,
      ),
    ).toEqual(['bar', 'kitchen']);
    expect(attendanceHref('a b')).toBe('/account/attendance/?id=a%20b');
  });

  it('is a separate, labeled grant capability', () => {
    expect(grantCapabilities).toContain('record-attendance');
    expect(grantCapabilityLabels['record-attendance']).toMatch(/record attendance/);
  });
});
