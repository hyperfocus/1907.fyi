import { describe, expect, it } from 'vitest';
import { looksLikeElectionContent, electionNotificationBlockReason } from '../src/lib/notifications/election-filter';
import {
  defaultNotificationPreferences,
  normalizeOffsets,
  parseNotificationPreferences,
  preferencesWritePayload,
  categoryAllowsDelivery,
} from '../src/lib/notifications/preferences';
import { isInsideQuietHours, nextQuietHoursEnd, zonedMinutesFromMidnight } from '../src/lib/notifications/quiet-hours';
import {
  MAX_REMINDER_OFFSETS,
  reminderOffsetMinutes,
  reminderWorkDocumentId,
  sanitizeNotificationHref,
} from '../src/lib/notifications/types';
import { buildIcs } from '../src/lib/ics';
import type { CalendarOccurrence } from '../src/lib/calendar';
import {
  eventIcsAlarms,
  icsAlarmsForChoice,
  volunteerIcsAlarms,
} from '../src/lib/notifications/ics-alarms';

describe('notification preferences', () => {
  it('defaults push to opt-out and timed categories to separate offsets', () => {
    const prefs = defaultNotificationPreferences();
    expect(prefs.pushOptIn).toBe(false);
    expect(prefs.masterEnabled).toBe(true);
    expect(prefs.categories.volunteerCommitments.offsets).toEqual(['1d', '1h']);
    expect(prefs.categories.savedCalendarEvents.offsets).toEqual(['1d', '2h']);
  });

  it('caps reminder offsets and drops invalid values', () => {
    expect(normalizeOffsets(['1d', '1d', 'nope', '15m', '30m', '1h', '2h', '1w'])).toEqual([
      '1d',
      '15m',
      '30m',
      '1h',
    ]);
    expect(normalizeOffsets(['1d', '15m', '30m', '1h']).length).toBeLessThanOrEqual(MAX_REMINDER_OFFSETS);
  });

  it('round-trips preference writes without inventing timezone choices', () => {
    const prefs = defaultNotificationPreferences();
    prefs.categories.importantAnnouncements.enabled = false;
    const parsed = parseNotificationPreferences(preferencesWritePayload(prefs));
    expect(parsed.timezone).toBe('America/New_York');
    expect(parsed.categories.importantAnnouncements.enabled).toBe(false);
    expect(categoryAllowsDelivery(parsed, 'importantAnnouncements')).toBe(false);
    expect(categoryAllowsDelivery({ ...parsed, masterEnabled: false }, 'volunteerCommitments')).toBe(false);
  });

  it('keeps the optional volunteer hours note off unless the member turns it on, including in older documents', () => {
    expect(defaultNotificationPreferences().categories.volunteerHoursReporting).toEqual({ enabled: false });
    const older = parseNotificationPreferences({
      masterEnabled: true,
      pushOptIn: true,
      categories: { volunteerCommitments: { enabled: true, offsets: ['1d'] }, importantAnnouncements: { enabled: true } },
    });
    expect(categoryAllowsDelivery(older, 'volunteerHoursReporting')).toBe(false);
    expect(categoryAllowsDelivery(older, 'volunteerCommitments')).toBe(true);
    const chosen = parseNotificationPreferences({ masterEnabled: true, categories: { volunteerHoursReporting: { enabled: true } } });
    expect(categoryAllowsDelivery(chosen, 'volunteerHoursReporting')).toBe(true);
    expect(chosen.pushOptIn).toBe(false);
    expect(preferencesWritePayload(chosen).categories).toMatchObject({ volunteerHoursReporting: { enabled: true } });
  });

  it('keeps administrative review categories off until a reviewer turns them on', () => {
    expect(defaultNotificationPreferences().categories.calendarDraftReviews).toEqual({ enabled: false });
    expect(defaultNotificationPreferences().categories.volunteerDraftReviews).toEqual({ enabled: false });
    const older = parseNotificationPreferences({
      masterEnabled: true,
      categories: { volunteerCommitments: { enabled: true, offsets: ['1d'] } },
    });
    expect(categoryAllowsDelivery(older, 'calendarDraftReviews')).toBe(false);
    const chosen = parseNotificationPreferences({
      masterEnabled: true,
      categories: { calendarDraftReviews: { enabled: true } },
    });
    expect(categoryAllowsDelivery(chosen, 'calendarDraftReviews')).toBe(true);
  });
});

describe('quiet hours', () => {
  it('handles overnight windows in America/New_York', () => {
    const quiet = { enabled: true, startMinute: 21 * 60, endMinute: 7 * 60 };
    // 2026-03-08 02:30 EDT after spring-forward still resolves via Intl.
    const late = new Date('2026-01-15T03:30:00Z'); // 22:30 prior evening EST
    const morning = new Date('2026-01-15T12:30:00Z'); // 07:30 EST
    expect(isInsideQuietHours(quiet, late)).toBe(true);
    expect(isInsideQuietHours(quiet, morning)).toBe(false);
    const end = nextQuietHoursEnd(quiet, late);
    expect(isInsideQuietHours(quiet, end)).toBe(false);
  });

  it('uses zoned minutes for DST-aware local clock', () => {
    const winter = zonedMinutesFromMidnight(new Date('2026-01-15T17:00:00Z')); // 12:00 EST
    const summer = zonedMinutesFromMidnight(new Date('2026-07-15T16:00:00Z')); // 12:00 EDT
    expect(winter).toBe(12 * 60);
    expect(summer).toBe(12 * 60);
  });
});

describe('election notification filter', () => {
  it('blocks candidate and nomination copy', () => {
    expect(looksLikeElectionContent('Vote for our candidate slate')).toBe(true);
    expect(looksLikeElectionContent('Kitchen closed for floor work')).toBe(false);
    expect(electionNotificationBlockReason('Nominations open Tuesday')).toMatch(/election editorial policy/i);
  });
});

describe('notification identifiers and hrefs', () => {
  it('builds deterministic reminder work ids and offset minutes', () => {
    expect(reminderOffsetMinutes('1h')).toBe(60);
    expect(
      reminderWorkDocumentId({
        uid: 'u1',
        type: 'event_reminder',
        sourceId: 'evt',
        occurrenceId: '2026-12-20',
        offset: '1d',
      }),
    ).toBe('u1_event_reminder_evt_2026-12-20_1d');
  });

  it('accepts only same-origin relative hrefs', () => {
    expect(sanitizeNotificationHref('/calendar/event/?id=1')).toBe('/calendar/event/?id=1');
    expect(sanitizeNotificationHref('https://evil.example/')).toBeNull();
    expect(sanitizeNotificationHref('//evil.example/')).toBeNull();
    expect(sanitizeNotificationHref('/path with space')).toBeNull();
  });
});

describe('ics VALARM', () => {
  const timed: CalendarOccurrence = {
    id: 'evt',
    occurrenceDate: '2027-01-09',
    startTime: '18:00',
    endTime: '20:00',
    title: 'Social',
    description: 'Evening social.',
    category: 'social',
    href: '/calendar/event/?id=evt',
    official: false,
    demonstration: false,
  };

  const allDay: CalendarOccurrence = {
    ...timed,
    id: 'allday',
    startTime: undefined,
    endTime: undefined,
  };

  it('emits VALARM only when start time is known', () => {
    const withAlarm = buildIcs([timed], {
      name: 'Test',
      description: 'Test',
      alarms: [{ minutesBefore: 60, description: 'Reminder' }],
    });
    expect(withAlarm).toContain('BEGIN:VALARM');
    expect(withAlarm).toContain('TRIGGER:-PT60M');

    const withoutTime = buildIcs([allDay], {
      name: 'Test',
      description: 'Test',
      alarms: [{ minutesBefore: 60 }],
    });
    expect(withoutTime).not.toContain('BEGIN:VALARM');
  });

  it('uses preference offsets instead of a hardcoded 60-minute alarm', () => {
    const prefs = defaultNotificationPreferences();
    prefs.categories.volunteerCommitments.offsets = ['15m', '1d'];
    const alarms = volunteerIcsAlarms(prefs);
    expect(alarms.map((a) => a.minutesBefore)).toEqual([15, 24 * 60]);

    prefs.categories.volunteerCommitments.enabled = false;
    expect(volunteerIcsAlarms(prefs)).toEqual([]);

    prefs.categories.volunteerCommitments.enabled = true;
    prefs.categories.volunteerCommitments.offsets = [];
    // normalize path: empty offsets fall back in prefs writes; explicit empty here means no alarm helper input
    expect(volunteerIcsAlarms({ ...prefs, categories: { ...prefs.categories, volunteerCommitments: { enabled: true, offsets: [] } } })).toEqual([]);

    const eventPrefs = defaultNotificationPreferences();
    eventPrefs.categories.savedCalendarEvents.offsets = ['2h'];
    expect(eventIcsAlarms(eventPrefs)[0]?.minutesBefore).toBe(120);
    expect(icsAlarmsForChoice('none', eventIcsAlarms(eventPrefs))).toEqual([]);
    expect(icsAlarmsForChoice('30m', eventIcsAlarms(eventPrefs))[0]?.minutesBefore).toBe(30);
  });
});
