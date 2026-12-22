import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  easternOffsetHours,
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

/**
 * `easternOffsetHours` and `opportunityStartsAt` taken from firestore.rules itself and run as JavaScript,
 * so these tests check the deployed rule text, not a hand copy. Rules' dayOfWeek() is 1 (Monday) to 7.
 */
function rulesFromSource() {
  const source = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'latin1');
  const offsetBody = source.match(/function easternOffsetHours\(y, m, d, hour\) \{([\s\S]*?)\n {4}\}/)?.[1];
  const startBody = source.match(/function opportunityStartsAt\(opp\) \{([\s\S]*?)\n {4}\}/)?.[1];
  if (!offsetBody || !startBody) throw new Error('Attendance start functions not found in firestore.rules');
  const js = offsetBody
    .replace(/\blet (\w+) =/g, 'const $1 =')
    .replace(/timestamp\.date\((\w+), (\d+), (\d+)\)\.dayOfWeek\(\)/g, 'dayOfWeek($1, $2, $3)');
  const dayOfWeek = (y: number, m: number, d: number) => ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;
  const offset = new Function('y', 'm', 'd', 'hour', 'dayOfWeek', js) as (
    y: number, m: number, d: number, hour: number, dow: typeof dayOfWeek,
  ) => number;
  return {
    startBody,
    offset: (y: number, m: number, d: number, hour: number) => offset(y, m, d, hour, dayOfWeek),
    /** `opportunityStartsAt`: the date at 00:00 UTC plus (hour + offset) * 60 + minute minutes. */
    startsAt(isoDate: string, clock: string): number {
      const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
      const [hour, minute] = clock.split(':').map(Number) as [number, number];
      return Date.UTC(y, m - 1, d) + ((hour + this.offset(y, m, d, hour)) * 60 + minute) * 60_000;
    },
  };
}

const zone = 'America/New_York';
const isoOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, '0');
const on = (startDate: string, startTime: string | null) =>
  friday({ startDate, startTime, timeKnown: startTime !== null });

describe('when attendance opens', () => {
  const rules = rulesFromSource();

  it('the rules compute the start exactly as the rules text says', () => {
    expect(rules.startBody).toContain('let hour = int(clock[0]);');
    expect(rules.startBody).toContain('(hour + easternOffsetHours(y, m, d, hour)) * 60 + int(clock[1])');
    expect(rules.startBody).toContain(": ['0', '0'];");
  });

  it('rules, the site helper and the schedule calculation agree on every date, start known or not', () => {
    for (let day = Date.UTC(2026, 0, 1); day < Date.UTC(2033, 0, 1); day += 86_400_000) {
      const iso = isoOf(day);
      for (const clock of ['00:00', '12:00', '19:30']) {
        const exact = wallTimeInZoneToUtc(iso, clock, zone).getTime();
        expect(rules.startsAt(iso, clock), `${iso} ${clock}`).toBe(exact);
        expect(rulesStartInstant(on(iso, clock)).getTime(), `${iso} ${clock}`).toBe(exact);
      }
      // Unknown start time: the beginning of the day.
      expect(attendanceOpensAt(on(iso, null)).getTime(), iso).toBe(wallTimeInZoneToUtc(iso, '00:00', zone).getTime());
    }
  }, 60_000);

  it('agree at every half hour of every daylight saving transition day and the days around it', () => {
    for (let year = 2026; year <= 2032; year += 1) {
      const sunday = (month: number, from: number) => {
        const weekday = new Date(Date.UTC(year, month - 1, from)).getUTCDay();
        return Date.UTC(year, month - 1, from + ((7 - weekday) % 7));
      };
      for (const transition of [sunday(3, 8), sunday(11, 1)]) {
        for (const day of [transition - 86_400_000, transition, transition + 86_400_000]) {
          const iso = isoOf(day);
          for (let minutes = 0; minutes < 24 * 60; minutes += 30) {
            const clock = `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
            const exact = wallTimeInZoneToUtc(iso, clock, zone).getTime();
            expect(rules.startsAt(iso, clock), `${iso} ${clock}`).toBe(exact);
            expect(attendanceOpensAt(on(iso, clock)).getTime(), `${iso} ${clock}`).toBe(exact);
            expect(easternOffsetHours(year, Number(iso.slice(5, 7)), Number(iso.slice(8)), Math.floor(minutes / 60))).toBe(
              rules.offset(year, Number(iso.slice(5, 7)), Number(iso.slice(8)), Math.floor(minutes / 60)),
            );
          }
        }
      }
    }
  }, 60_000);

  it('spring forward (March 14, 2027): standard time before 3 a.m., the skipped hour read as standard time', () => {
    const cases: Array<[string, string]> = [
      ['00:00', '2027-03-14T05:00:00Z'],
      ['01:59', '2027-03-14T06:59:00Z'],
      ['02:30', '2027-03-14T07:30:00Z'],
      ['03:00', '2027-03-14T07:00:00Z'],
      ['16:00', '2027-03-14T20:00:00Z'],
    ];
    for (const [clock, utc] of cases) {
      const start = Date.parse(utc);
      expect(attendanceOpensAt(on('2027-03-14', clock)).getTime(), clock).toBe(start);
      expect(rules.startsAt('2027-03-14', clock), clock).toBe(start);
      expect(attendanceOpen(on('2027-03-14', clock), start - 1)).toBe(false);
      expect(attendanceOpen(on('2027-03-14', clock), start)).toBe(true);
    }
    // Unknown start time: midnight, still standard time.
    expect(attendanceOpensAt(on('2027-03-14', null)).toISOString()).toBe('2027-03-14T05:00:00.000Z');
    expect(attendanceOpensAt(on('2027-03-15', null)).toISOString()).toBe('2027-03-15T04:00:00.000Z');
  });

  it('fall back (November 7, 2027): daylight time before 2 a.m., the repeated hour read as daylight time', () => {
    const cases: Array<[string, string]> = [
      ['00:00', '2027-11-07T04:00:00Z'],
      ['01:30', '2027-11-07T05:30:00Z'],
      ['02:00', '2027-11-07T07:00:00Z'],
      ['16:00', '2027-11-07T21:00:00Z'],
    ];
    for (const [clock, utc] of cases) {
      const start = Date.parse(utc);
      expect(attendanceOpensAt(on('2027-11-07', clock)).getTime(), clock).toBe(start);
      expect(rules.startsAt('2027-11-07', clock), clock).toBe(start);
      expect(attendanceOpen(on('2027-11-07', clock), start - 1)).toBe(false);
      expect(attendanceOpen(on('2027-11-07', clock), start)).toBe(true);
    }
    expect(attendanceOpensAt(on('2027-11-07', null)).toISOString()).toBe('2027-11-07T04:00:00.000Z');
    expect(attendanceOpensAt(on('2027-11-06', null)).toISOString()).toBe('2027-11-06T04:00:00.000Z');
    expect(attendanceOpensAt(on('2027-11-08', null)).toISOString()).toBe('2027-11-08T05:00:00.000Z');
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
