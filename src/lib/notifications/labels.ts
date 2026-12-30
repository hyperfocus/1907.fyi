import type { NotificationCategory, ReminderOffset } from './types';

export const categoryLabels: Record<NotificationCategory, string> = {
  volunteerCommitments: 'Upcoming volunteer commitments',
  savedCalendarEvents: 'Saved calendar events',
  importantAnnouncements: 'Important announcements',
  volunteerCancellations: 'Volunteer opportunity cancellations',
  savedEventCancellations: 'Saved event cancellations',
  materialScheduleChanges: 'Material schedule changes',
  volunteerHoursReporting: 'Optional note about logging volunteer hours after you attend (off unless you turn it on)',
  calendarDraftReviews: 'Calendar drafts awaiting approval',
  volunteerDraftReviews: 'Volunteer opportunity drafts awaiting approval',
  deviceTest: 'Device test notifications',
};

export const reminderOffsetLabels: Record<ReminderOffset, string> = {
  '15m': '15 minutes before',
  '30m': '30 minutes before',
  '1h': '1 hour before',
  '2h': '2 hours before',
  '1d': '1 day before',
  '2d': '2 days before',
  '1w': '1 week before',
};
