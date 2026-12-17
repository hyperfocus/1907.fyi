import { VOLUNTEER_TIMEZONE, type VolunteerOpportunityRecord } from './types';

type ScheduleFields = Pick<
  VolunteerOpportunityRecord,
  'startDate' | 'endDate' | 'timeKnown' | 'endTime' | 'timezone'
>;

type Closable = ScheduleFields & {
  registrationClosesAt?: unknown;
};

/** Today in America/New_York as YYYY-MM-DD. */
export function todayEastern(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: VOLUNTEER_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function nowEasternClock(now = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: VOLUNTEER_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
}

export function opportunityLastDate(
  opportunity: Pick<VolunteerOpportunityRecord, 'startDate' | 'endDate'>,
): string {
  return opportunity.endDate || opportunity.startDate;
}

/**
 * Milliseconds that `timeZone` is ahead of UTC at `instant`
 * (negative for America/New_York).
 */
export function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const map = Object.fromEntries(
    parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]),
  );
  const asIfUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour),
    Number(map.minute),
    Number(map.second),
  );
  return asIfUtc - instant.getTime();
}

/**
 * Interpret YYYY-MM-DD + HH:MM[:SS] as wall time in `timeZone` and return the UTC Date.
 * Iterates so January (EST) and July (EDT) both resolve correctly.
 */
export function wallTimeInZoneToUtc(isoDate: string, clock: string, timeZone: string): Date {
  const [hour, minute, second = '0'] = clock.split(':');
  const padded = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}:${String(second).padStart(2, '0')}`;
  const wallAsUtcMs = Date.parse(`${isoDate}T${padded}Z`);
  if (Number.isNaN(wallAsUtcMs)) {
    throw new Error(`Invalid date/time ${isoDate} ${clock}`);
  }
  let utcMs = wallAsUtcMs;
  for (let i = 0; i < 3; i += 1) {
    const offset = timeZoneOffsetMs(new Date(utcMs), timeZone);
    utcMs = wallAsUtcMs - offset;
  }
  return new Date(utcMs);
}

/**
 * Instant when registration closes for an opportunity, in UTC.
 * Known end time → last second of that minute in America/New_York.
 * Unknown time → 23:59:59 on the last date in America/New_York.
 */
export function registrationClosesAtDate(opportunity: ScheduleFields): Date {
  const zone = opportunity.timezone || VOLUNTEER_TIMEZONE;
  const lastDate = opportunityLastDate(opportunity);
  if (opportunity.timeKnown && opportunity.endTime) {
    return wallTimeInZoneToUtc(lastDate, `${opportunity.endTime}:59`, zone);
  }
  return wallTimeInZoneToUtc(lastDate, '23:59:59', zone);
}

function timestampLikeToDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  if (
    value &&
    typeof value === 'object' &&
    'seconds' in value &&
    typeof (value as { seconds: unknown }).seconds === 'number'
  ) {
    const nanos =
      'nanoseconds' in value && typeof (value as { nanoseconds: unknown }).nanoseconds === 'number'
        ? (value as { nanoseconds: number }).nanoseconds
        : 0;
    return new Date((value as { seconds: number }).seconds * 1000 + nanos / 1e6);
  }
  return null;
}

/** True when the opportunity’s registration window has ended (same boundary as Firestore rules). */
export function isOpportunityOver(opportunity: Closable, _today = todayEastern(), now = new Date()): boolean {
  void _today;
  const stored = timestampLikeToDate(opportunity.registrationClosesAt);
  const closes = stored ?? registrationClosesAtDate(opportunity);
  return now.getTime() > closes.getTime();
}
