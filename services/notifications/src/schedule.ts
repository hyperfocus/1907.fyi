/** America/New_York wall-time helpers. Mirrors src/lib/volunteers/schedule.ts without pulling site types. */

const ZONE = 'America/New_York';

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

/** Interpret YYYY-MM-DD + HH:MM[:SS] as wall time in America/New_York. */
export function wallTimeInZoneToUtc(isoDate: string, clock: string, timeZone: string = ZONE): Date {
  const [hour, minute, second = '0'] = clock.split(':');
  const padded = `${(hour ?? '0').padStart(2, '0')}:${(minute ?? '0').padStart(2, '0')}:${String(second).padStart(2, '0')}`;
  const wallAsUtcMs = Date.parse(`${isoDate}T${padded}Z`);
  if (Number.isNaN(wallAsUtcMs)) {
    throw new Error('Invalid date/time');
  }
  let utcMs = wallAsUtcMs;
  for (let i = 0; i < 3; i += 1) {
    const offset = timeZoneOffsetMs(new Date(utcMs), timeZone);
    utcMs = wallAsUtcMs - offset;
  }
  return new Date(utcMs);
}

export function todayEastern(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Instant used for reminder offsets.
 * When the clock time is unknown, midnight Eastern is only an internal anchor.
 * Copy must not present that anchor as a published start time.
 */
export function eventStartUtc(isoDate: string, startTime: string | null | undefined, timeKnown: boolean): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  try {
    if (timeKnown && startTime && /^\d{2}:\d{2}/.test(startTime)) {
      return wallTimeInZoneToUtc(isoDate, startTime.length === 5 ? `${startTime}:00` : startTime);
    }
    return wallTimeInZoneToUtc(isoDate, '00:00:00');
  } catch {
    return null;
  }
}

export function formatSchedule(instant: Date, timeKnown: boolean): string {
  if (!timeKnown) {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: ZONE,
      dateStyle: 'medium',
    }).format(instant);
  }
  return new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(instant);
}

function addDaysIso(iso: string, days: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  const utc = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1));
  utc.setUTCDate(utc.getUTCDate() + days);
  return utc.toISOString().slice(0, 10);
}

function addMonthsIso(iso: string, months: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  const cursor = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1 + months, 1));
  const last = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).getUTCDate();
  const chosen = Math.min(day ?? 1, last);
  return new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), chosen)).toISOString().slice(0, 10);
}

function nthWeekday(year: number, monthIndex: number, weekday: number, ordinal: number): string {
  if (ordinal === -1) {
    const last = new Date(Date.UTC(year, monthIndex + 1, 0));
    const offset = (last.getUTCDay() - weekday + 7) % 7;
    last.setUTCDate(last.getUTCDate() - offset);
    return last.toISOString().slice(0, 10);
  }
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const delta = (weekday - first.getUTCDay() + 7) % 7;
  const day = 1 + delta + (ordinal - 1) * 7;
  const candidate = new Date(Date.UTC(year, monthIndex, day));
  if (candidate.getUTCMonth() !== monthIndex) return nthWeekday(year, monthIndex, weekday, -1);
  return candidate.toISOString().slice(0, 10);
}

export type RepeatRule = {
  startDate: string;
  repeats?: string | null;
  repeatUntil?: string | null;
  weekday?: number | null;
  ordinalWeek?: number | null;
  exceptionDates?: readonly string[] | null;
  occurrenceId?: string | null;
};

/** True when `isoDate` is still a scheduled occurrence, including exception dates. */
function occurrenceIsOnSchedule(rule: RepeatRule, isoDate: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate) || !/^\d{4}-\d{2}-\d{2}$/.test(rule.startDate)) return false;
  if ((rule.exceptionDates ?? []).includes(isoDate)) return false;
  if (isoDate < rule.startDate) return false;
  const until = rule.repeatUntil && /^\d{4}-\d{2}-\d{2}$/.test(rule.repeatUntil) ? rule.repeatUntil : null;
  const repeats = rule.repeats ?? 'none';
  if (repeats === 'none' || !until) return isoDate === rule.startDate;
  if (isoDate > until) return false;
  if (repeats === 'weekly') {
    const start = Date.parse(`${rule.startDate}T00:00:00Z`);
    const candidate = Date.parse(`${isoDate}T00:00:00Z`);
    return (candidate - start) % (7 * 86_400_000) === 0;
  }
  if (repeats === 'monthly') {
    let cursor = rule.startDate;
    for (let step = 0; step < 240 && cursor <= until; step += 1) {
      if (cursor === isoDate) return true;
      cursor = addMonthsIso(rule.startDate, step + 1);
    }
    return false;
  }
  if (repeats === 'monthly-weekday' && rule.weekday != null && rule.ordinalWeek != null) {
    const [year, month] = isoDate.split('-').map(Number);
    return nthWeekday(year ?? 1970, (month ?? 1) - 1, rule.weekday, rule.ordinalWeek) === isoDate;
  }
  return false;
}

/**
 * Date a saved calendar bookmark should remind for.
 * A saved occurrence stays on that date only while it is still on the recurrence
 * and not listed as an exception. A series bookmark uses the next date that is
 * still today or later, capped so one bookmark cannot fan out.
 */
export function occurrenceDateForReminder(rule: RepeatRule, now: Date): string | null {
  const exceptions = new Set(rule.exceptionDates ?? []);
  if (rule.occurrenceId) {
    if (!occurrenceIsOnSchedule(rule, rule.occurrenceId)) return null;
    return rule.occurrenceId;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rule.startDate)) return null;
  const today = todayEastern(now);
  const repeats = rule.repeats ?? 'none';
  const until = rule.repeatUntil && /^\d{4}-\d{2}-\d{2}$/.test(rule.repeatUntil) ? rule.repeatUntil : null;
  if (repeats === 'none' || !until) {
    if (exceptions.has(rule.startDate)) return null;
    return rule.startDate >= today ? rule.startDate : null;
  }

  if (repeats === 'monthly-weekday' && rule.weekday != null && rule.ordinalWeek != null) {
    const [startYear, startMonth] = rule.startDate.split('-').map(Number);
    let year = startYear ?? 1970;
    let monthIndex = (startMonth ?? 1) - 1;
    for (let step = 0; step < 24; step += 1) {
      const iso = nthWeekday(year, monthIndex, rule.weekday, rule.ordinalWeek);
      if (iso >= rule.startDate && iso >= today && iso <= until && !exceptions.has(iso)) return iso;
      if (iso > until) return null;
      monthIndex += 1;
      if (monthIndex > 11) {
        monthIndex = 0;
        year += 1;
      }
    }
    return null;
  }

  let cursor = rule.startDate;
  for (let step = 0; step < 52; step += 1) {
    if (cursor >= today && cursor <= until && !exceptions.has(cursor)) return cursor;
    if (cursor > until) return null;
    cursor = repeats === 'weekly' ? addDaysIso(rule.startDate, 7 * (step + 1)) : addMonthsIso(rule.startDate, step + 1);
  }
  return null;
}
