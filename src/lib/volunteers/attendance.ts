import { grantIsActive } from '../organization/operations/permissions';
import { RECORD_ATTENDANCE_CAPABILITY, type OrganizationGrantRecord } from '../organization/operations/types';
import { wallTimeInZoneToUtc } from './schedule';
import { VOLUNTEER_TIMEZONE, type VolunteerOpportunityRecord, type VolunteerRegistrationRecord } from './types';

/**
 * Milestone 4B: whether a registered member took part in one date of a volunteer opportunity.
 *
 * State machine, per member per date (each date of a repeating schedule is its own opportunity):
 *
 *   Not yet recorded --record--> Attended | Did not attend
 *   Attended <--correct--> Did not attend
 *   Attended | Did not attend --correct--> Not yet recorded
 *
 * - The default is Not yet recorded, shown when no attendance document exists. Nothing records
 *   attendance automatically: not elapsed time, not a cancellation, not a sign-up.
 * - Only an authorized organizer or coordinator records it, never for their own registration, and
 *   only once the date has started. The first recording needs a confirmed registration; a record
 *   made while confirmed may still be corrected if the member cancels later.
 * - Every change moves `version` up by exactly one and writes one audit, `{uid}__v{version}`, in the
 *   same request. A write against a version that is no longer current is refused, so two organizers
 *   cannot overwrite each other and a retried request cannot write twice.
 * - Attendance lives beside the registration, never in it: sign-ups, cancellations and staffing
 *   counts never change attendance, and attendance never changes them.
 * - It holds no hours. Moose International remains the system of record for volunteer hours.
 */

export const attendanceStatuses = ['unrecorded', 'attended', 'absent'] as const;
export type AttendanceStatus = (typeof attendanceStatuses)[number];

export const attendanceStatusLabels: Record<AttendanceStatus, string> = {
  unrecorded: 'Not yet recorded',
  attended: 'Attended',
  absent: 'Did not attend',
};

export const ATTENDANCE_COLLECTION = 'attendance';
export const ATTENDANCE_AUDITS_COLLECTION = 'attendanceAudits';

/** Statuses of an opportunity whose dates may have attendance recorded. */
export const attendanceOpportunityStatuses = ['open', 'filled', 'completed'] as const;

/** volunteerOpportunities/{opportunityId}/attendance/{uid}. Holds no hours and no notes. */
export interface VolunteerAttendanceRecord {
  opportunityId: string;
  uid: string;
  status: AttendanceStatus;
  /** 1 on the first recording, then one more per change. */
  version: number;
  /** Who made the latest change, and when (server time). */
  recordedByUid: string;
  recordedAt: unknown;
  /** `${uid}__v${version}`, written in the same request. */
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

/** volunteerOpportunities/{opportunityId}/attendanceAudits/{uid}__v{version}. Append-only. */
export interface VolunteerAttendanceAuditRecord {
  opportunityId: string;
  uid: string;
  version: number;
  status: AttendanceStatus;
  previousStatus: AttendanceStatus;
  byUid: string;
  at: unknown;
}

export type VolunteerAttendanceDoc = VolunteerAttendanceRecord & { id: string };

/**
 * All the attendance page keeps about a registration: who, which role, and whether the sign-up still
 * stands. Sign-up times and audit references are dropped on read.
 */
export type AttendanceRosterEntry = Pick<VolunteerRegistrationRecord, 'uid' | 'displayName' | 'roleId' | 'status'>;

export function toAttendanceRosterEntry(uid: string, data: Partial<VolunteerRegistrationRecord>): AttendanceRosterEntry {
  return {
    uid,
    displayName: typeof data.displayName === 'string' ? data.displayName : '',
    roleId: typeof data.roleId === 'string' ? data.roleId : null,
    status: data.status === 'confirmed' ? 'confirmed' : 'cancelled',
  };
}

export function isAttendanceStatus(value: unknown): value is AttendanceStatus {
  return typeof value === 'string' && (attendanceStatuses as readonly string[]).includes(value);
}

export function attendanceAuditId(uid: string, version: number): string {
  return `${uid}__v${version}`;
}

/** The member's current state: no document, or an unreadable one, is Not yet recorded. */
export function attendanceStatusOf(record: Pick<VolunteerAttendanceRecord, 'status'> | null | undefined): AttendanceStatus {
  return record && isAttendanceStatus(record.status) ? record.status : 'unrecorded';
}

export function attendanceVersionOf(record: Pick<VolunteerAttendanceRecord, 'version'> | null | undefined): number {
  return record && Number.isInteger(record.version) && record.version > 0 ? record.version : 0;
}

/**
 * America/New_York offset from UTC, in hours, for a wall-clock hour on a calendar date, exactly as
 * `easternOffsetHours` in firestore.rules computes it and as `wallTimeInZoneToUtc` resolves it:
 * daylight time from 2 a.m. on the second Sunday in March (the skipped 2 a.m. hour reads as standard
 * time) until 2 a.m. on the first Sunday in November (the repeated 1 a.m. hour reads as daylight time).
 */
export function easternOffsetHours(y: number, m: number, d: number, hour: number): number {
  const sundayOnOrAfter = (month: number, day: number) => {
    const weekday = new Date(Date.UTC(y, month - 1, day)).getUTCDay();
    return day + ((7 - weekday) % 7);
  };
  const marchSecondSunday = sundayOnOrAfter(3, 8);
  const novemberFirstSunday = sundayOnOrAfter(11, 1);
  if (m === 3 && d === marchSecondSunday) return hour < 3 ? 5 : 4;
  if (m === 11 && d === novemberFirstSunday) return hour < 2 ? 4 : 5;
  const summer = (m > 3 && m < 11) || (m === 3 && d > marchSecondSunday) || (m === 11 && d < novemberFirstSunday);
  return summer ? 4 : 5;
}

type StartFields = Pick<VolunteerOpportunityRecord, 'startDate' | 'timeKnown' | 'startTime' | 'timezone'>;

/** The start time when known; otherwise the beginning of the day. */
function clockOf(opportunity: StartFields): string {
  return opportunity.timeKnown && opportunity.startTime ? opportunity.startTime : '00:00';
}

/** The instant firestore.rules (`opportunityStartsAt`) uses for the start of a date. */
export function rulesStartInstant(opportunity: StartFields): Date {
  const [hour, minute] = clockOf(opportunity).split(':').map(Number) as [number, number];
  const [y, m, d] = opportunity.startDate.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, hour + easternOffsetHours(y, m, d, hour), minute));
}

/**
 * When attendance may first be recorded: the start of the date in America/New_York, from the same
 * schedule calculation the site, registration closing and notifications use. Tests hold it equal to
 * `rulesStartInstant` on every date; the later of the two is used so the page never offers a change
 * the rules would refuse.
 */
export function attendanceOpensAt(opportunity: StartFields): Date {
  const exact = wallTimeInZoneToUtc(opportunity.startDate, clockOf(opportunity), opportunity.timezone || VOLUNTEER_TIMEZONE);
  const rules = rulesStartInstant(opportunity);
  return new Date(Math.max(exact.getTime(), rules.getTime()));
}

export function attendanceOpen(
  opportunity: StartFields & Pick<VolunteerOpportunityRecord, 'status'>,
  nowMs = Date.now(),
): boolean {
  return (
    (attendanceOpportunityStatuses as readonly string[]).includes(opportunity.status) &&
    attendanceOpensAt(opportunity).getTime() <= nowMs
  );
}

export type AttendanceChangeRefusal = 'self' | 'not-started' | 'not-registered' | 'unchanged';

export type AttendanceChangePlan =
  | { kind: 'write'; version: number; auditId: string; previousStatus: AttendanceStatus }
  | { kind: 'refused'; reason: AttendanceChangeRefusal };

/**
 * Decides one change from what is stored now. `expectedVersion` is the version the organizer was
 * looking at; a different stored version is a conflict, handled by the caller before this point.
 */
export function planAttendanceChange(input: {
  actorUid: string;
  memberUid: string;
  current: Pick<VolunteerAttendanceRecord, 'status' | 'version'> | null;
  registration: Pick<VolunteerRegistrationRecord, 'status'> | null;
  target: AttendanceStatus;
  started: boolean;
}): AttendanceChangePlan {
  if (input.actorUid === input.memberUid) return { kind: 'refused', reason: 'self' };
  if (!input.started) return { kind: 'refused', reason: 'not-started' };
  const previousStatus = attendanceStatusOf(input.current);
  const version = attendanceVersionOf(input.current);
  if (!input.registration) return { kind: 'refused', reason: 'not-registered' };
  if (version === 0 && input.registration.status !== 'confirmed') return { kind: 'refused', reason: 'not-registered' };
  if (previousStatus === input.target) return { kind: 'refused', reason: 'unchanged' };
  return {
    kind: 'write',
    version: version + 1,
    auditId: attendanceAuditId(input.memberUid, version + 1),
    previousStatus,
  };
}

export interface AttendanceSummary {
  registered: number;
  attended: number;
  absent: number;
  unrecorded: number;
}

/**
 * Counts for the confirmed registrations of one date. Separate from staffing: staffing counts places
 * taken, this counts what organizers recorded about the people who registered.
 */
export function attendanceSummary(
  confirmedUids: readonly string[],
  attendance: ReadonlyMap<string, Pick<VolunteerAttendanceRecord, 'status'>>,
): AttendanceSummary {
  const summary: AttendanceSummary = { registered: confirmedUids.length, attended: 0, absent: 0, unrecorded: 0 };
  for (const uid of confirmedUids) summary[attendanceStatusOf(attendance.get(uid))] += 1;
  return summary;
}

export function attendanceSummaryText(summary: AttendanceSummary): string {
  return [
    `${summary.registered} registered`,
    `${summary.attended} attended`,
    `${summary.absent} did not attend`,
    `${summary.unrecorded} not yet recorded`,
  ].join(' · ');
}

// --- Access ---------------------------------------------------------------------------------------

/** What the attendance page was authorized for: one date and, for coordinators, its sponsor. */
export interface AttendanceContext {
  opportunityId: string;
  groupId: string | null;
  /** Website volunteer organizers and administrators; otherwise a record-attendance grant. */
  via: 'role' | 'grant';
}

export type AttendanceLossReason = 'closed' | 'not-started' | 'no-access';

export type AttendanceAccessCheck =
  | { kind: 'ok'; context: AttendanceContext; grantExpiresAtMs: number | null }
  | { kind: 'lost'; reason: AttendanceLossReason }
  /** The sponsor moved: a roster loaded under the earlier sponsor's grant no longer applies. */
  | { kind: 'changed' };

type OpportunityFacts = StartFields & Pick<VolunteerOpportunityRecord, 'status' | 'groupId'> & { id: string };

function expiresAtMs(grant: Pick<OrganizationGrantRecord, 'expiresAt'>): number | null {
  const value = grant.expiresAt as unknown;
  const stamp = value as { toMillis?: () => number } | null;
  if (stamp && typeof stamp.toMillis === 'function') return stamp.toMillis();
  if (value instanceof Date) return value.getTime();
  return null;
}

/**
 * Decides, from a fresh server read of the opportunity, the account's website role and its own grants,
 * whether the page may show the roster and record attendance. Rules check the same things again on
 * every read and write.
 */
export function checkAttendanceAccess(input: {
  opportunity: OpportunityFacts | null;
  manager: boolean;
  grants: readonly OrganizationGrantRecord[];
  nowMs: number;
  previous: AttendanceContext | null;
}): AttendanceAccessCheck {
  const { opportunity, manager, grants, nowMs, previous } = input;
  if (!opportunity || !(attendanceOpportunityStatuses as readonly string[]).includes(opportunity.status)) {
    return { kind: 'lost', reason: 'closed' };
  }
  if (!attendanceOpen(opportunity, nowMs)) return { kind: 'lost', reason: 'not-started' };
  const groupId = opportunity.groupId ?? null;
  if (manager) {
    const context: AttendanceContext = { opportunityId: opportunity.id, groupId, via: 'role' };
    if (previous && previous.opportunityId !== context.opportunityId) return { kind: 'changed' };
    return { kind: 'ok', context, grantExpiresAtMs: null };
  }
  if (!groupId) return { kind: 'lost', reason: 'no-access' };
  const context: AttendanceContext = { opportunityId: opportunity.id, groupId, via: 'grant' };
  if (previous && (previous.opportunityId !== context.opportunityId || previous.groupId !== context.groupId)) {
    return { kind: 'changed' };
  }
  const grant = grants.find(
    (candidate) =>
      candidate.groupId === groupId && candidate.capabilities.includes(RECORD_ATTENDANCE_CAPABILITY) && grantIsActive(candidate, nowMs),
  );
  if (!grant) return { kind: 'lost', reason: 'no-access' };
  return { kind: 'ok', context, grantExpiresAtMs: expiresAtMs(grant) };
}

export const attendanceLossMessages: Record<AttendanceLossReason, string> = {
  closed: 'This date is cancelled, archived or no longer available, so the roster was cleared.',
  'not-started': 'Attendance can be recorded once this date has started.',
  'no-access':
    'Your attendance access for this date\u2019s sponsoring group has ended or was removed, so the roster was cleared.',
};

/** Groups this account may record attendance for. */
export function recordAttendanceGroupIds(grants: readonly OrganizationGrantRecord[], nowMs: number): string[] {
  return [
    ...new Set(
      grants
        .filter((grant) => grant.capabilities.includes(RECORD_ATTENDANCE_CAPABILITY) && grantIsActive(grant, nowMs))
        .map((grant) => grant.groupId),
    ),
  ].sort();
}

export function attendanceHref(opportunityId: string): string {
  return `/account/attendance/?id=${encodeURIComponent(opportunityId)}`;
}
