import type { IcsAlarm } from '../ics';
import type { NotificationPreferences, ReminderOffset } from './types';
import { reminderOffsetMinutes } from './types';

export type CalendarAlarmChoice = ReminderOffset | 'none';

/** Maps saved reminder offsets into ICS VALARM entries. Empty when the member chose no calendar alarm. */
export function icsAlarmsFromOffsets(
  offsets: ReminderOffset[] | undefined,
  description = '1907.fyi reminder',
): IcsAlarm[] {
  if (!offsets || offsets.length === 0) return [];
  const uniqueMinutes = [...new Set(offsets.map((offset) => reminderOffsetMinutes(offset)))].sort(
    (a, b) => a - b,
  );
  return uniqueMinutes.map((minutesBefore) => ({ minutesBefore, description }));
}

/** Volunteer commitment downloads use the volunteer reminder offsets (or none). */
export function volunteerIcsAlarms(prefs: NotificationPreferences | null | undefined): IcsAlarm[] {
  if (!prefs?.masterEnabled) return [];
  const category = prefs.categories.volunteerCommitments;
  if (!category?.enabled) return [];
  return icsAlarmsFromOffsets(category.offsets, '1907.fyi volunteer reminder');
}

/** Saved / individual event downloads use the saved-event reminder offsets (or none). */
export function eventIcsAlarms(prefs: NotificationPreferences | null | undefined): IcsAlarm[] {
  if (!prefs?.masterEnabled) return [];
  const category = prefs.categories.savedCalendarEvents;
  if (!category?.enabled) return [];
  return icsAlarmsFromOffsets(category.offsets, '1907.fyi event reminder');
}

/**
 * Explicit override for a single download. `none` suppresses VALARM even when
 * preferences would otherwise include one. Unknown / public feeds omit this and
 * keep their existing no-alarm behavior.
 */
export function icsAlarmsForChoice(
  choice: CalendarAlarmChoice | null | undefined,
  fallback: IcsAlarm[],
  description = '1907.fyi reminder',
): IcsAlarm[] {
  if (choice === 'none') return [];
  if (choice == null) return fallback;
  return icsAlarmsFromOffsets([choice], description);
}
