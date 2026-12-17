/**
 * Cloud Run copy of src/lib/notifications/quiet-hours.ts.
 * Quiet hours are always evaluated in America/New_York.
 * Keep in sync with the site module.
 */
import { DEFAULT_TIMEZONE, type QuietHours } from './types.js';

/**
 * Convert an instant into minutes-from-midnight in America/New_York,
 * respecting daylight-saving transitions via Intl.
 */
export function zonedMinutesFromMidnight(
  instant: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

/** True when `instant` falls inside the quiet-hours window in the given zone. */
export function isInsideQuietHours(
  quietHours: QuietHours,
  instant: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE,
): boolean {
  if (!quietHours.enabled) return false;
  const minute = zonedMinutesFromMidnight(instant, timeZone);
  const { startMinute, endMinute } = quietHours;
  if (startMinute === endMinute) return true;
  if (startMinute < endMinute) {
    return minute >= startMinute && minute < endMinute;
  }
  // Overnight window (e.g. 21:00 → 07:00).
  return minute >= startMinute || minute < endMinute;
}

/**
 * Next instant at or after `from` when quiet hours end in the given zone.
 * Used to defer due work without dropping it.
 */
export function nextQuietHoursEnd(
  quietHours: QuietHours,
  from: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE,
): Date {
  if (!quietHours.enabled || !isInsideQuietHours(quietHours, from, timeZone)) {
    return from;
  }

  const probe = new Date(from.getTime());
  for (let step = 0; step < 24 * 60; step += 1) {
    probe.setUTCMinutes(probe.getUTCMinutes() + 1);
    if (!isInsideQuietHours(quietHours, probe, timeZone)) {
      return probe;
    }
  }
  return new Date(from.getTime() + 60 * 60 * 1000);
}
