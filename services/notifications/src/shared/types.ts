/**
 * Cloud Run copy of src/lib/notifications/types.ts.
 * Kept inside the service so `tsc` rootDir and the image stay self-contained.
 * Keep in sync with the site module.
 */

export const REMINDER_OFFSETS = ['15m', '30m', '1h', '2h', '1d', '2d', '1w'] as const;
export type ReminderOffset = (typeof REMINDER_OFFSETS)[number];

export const MAX_REMINDER_OFFSETS = 4;

export const MEMBER_NOTIFICATION_CATEGORIES = [
  'volunteerCommitments',
  'savedCalendarEvents',
  'importantAnnouncements',
  'volunteerCancellations',
  'savedEventCancellations',
  'materialScheduleChanges',
  'volunteerHoursReporting',
] as const;
export type MemberNotificationCategory = (typeof MEMBER_NOTIFICATION_CATEGORIES)[number];

export const ADMIN_NOTIFICATION_CATEGORIES = ['calendarDraftReviews', 'volunteerDraftReviews'] as const;
export type AdminNotificationCategory = (typeof ADMIN_NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_CATEGORIES = [
  ...MEMBER_NOTIFICATION_CATEGORIES,
  ...ADMIN_NOTIFICATION_CATEGORIES,
  'deviceTest',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const TIMED_CATEGORIES = ['volunteerCommitments', 'savedCalendarEvents'] as const;
export type TimedNotificationCategory = (typeof TIMED_CATEGORIES)[number];

export const NOTIFICATION_TYPES = [
  'volunteer_reminder',
  'event_reminder',
  'important_announcement',
  'volunteer_cancellation',
  'event_cancellation',
  'schedule_change',
  /** One optional note after an organizer records that a member attended a volunteer date. */
  'volunteer_hours_report',
  'calendar_draft_review',
  'volunteer_draft_review',
  'device_test',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const DEFAULT_TIMEZONE = 'America/New_York';

export const NOTIFICATION_INBOX_PAGE_SIZE = 25;

export type QuietHours = {
  enabled: boolean;
  /** Minutes from local midnight [0, 1439]. */
  startMinute: number;
  /** Minutes from local midnight [0, 1439]. End may be before start (overnight window). */
  endMinute: number;
};

export type CategoryPreference = {
  enabled: boolean;
  /** Present only for timed categories; ignored elsewhere. */
  offsets?: ReminderOffset[];
};

export type NotificationPreferences = {
  masterEnabled: boolean;
  /** Explicit browser push opt-in. Inbox reminders may still work when false. */
  pushOptIn: boolean;
  timezone: typeof DEFAULT_TIMEZONE;
  quietHours: QuietHours;
  categories: Record<NotificationCategory, CategoryPreference>;
  updatedAt: unknown | null;
};

export type NotificationDeviceRecord = {
  /** SHA-256 hex of the FCM registration token (deterministic doc id basis). */
  tokenFingerprint: string;
  /** FCM registration token. Never log this value. */
  token: string;
  /** Opaque recipient-binding secret for client display authorization. Not a uid. */
  deliveryAuth: string;
  enabled: boolean;
  label: string;
  userAgent: string;
  platform: string;
  createdAt: unknown | null;
  updatedAt: unknown | null;
  lastSeenAt: unknown | null;
};

export type NotificationDeviceDoc = NotificationDeviceRecord & { id: string };

export type InboxNotificationRecord = {
  type: NotificationType;
  category: NotificationCategory;
  title: string;
  body: string;
  /** Same-origin relative path beginning with `/`, or null. */
  href: string | null;
  sourceType: 'calendar' | 'volunteer' | 'announcement' | null;
  sourceId: string | null;
  occurrenceId: string | null;
  createdAt: unknown | null;
  readAt: unknown | null;
  dismissedAt: unknown | null;
  /** Server delivery / dedup key. */
  deliveryKey: string;
};

export type InboxNotificationDoc = InboxNotificationRecord & { id: string };

export type ReminderWorkStatus = 'pending' | 'claimed' | 'done' | 'cancelled';

export type ReminderWorkRecord = {
  uid: string;
  type: NotificationType;
  category: NotificationCategory;
  sourceType: 'calendar' | 'volunteer' | 'announcement';
  sourceId: string;
  occurrenceId: string | null;
  offset: ReminderOffset | null;
  dueAt: unknown;
  eventStartAt: unknown | null;
  status: ReminderWorkStatus;
  leaseOwner: string | null;
  leaseExpiresAt: unknown | null;
  claimGeneration: number;
  titleHint: string;
  href: string | null;
  createdAt: unknown | null;
  updatedAt: unknown | null;
};

export type DeliveryChannel = 'inbox' | 'push';
export type DeliveryStatus = 'pending' | 'claimed' | 'sent' | 'failed' | 'suppressed' | 'dry_run';

export type NotificationDeliveryRecord = {
  uid: string;
  workId: string | null;
  deliveryKey: string;
  channel: DeliveryChannel;
  status: DeliveryStatus;
  attemptCount: number;
  lastError: string | null;
  deviceId: string | null;
  createdAt: unknown | null;
  completedAt: unknown | null;
};

export type NotificationOpsControl = {
  killSwitch: boolean;
  dryRun: boolean;
  maxDeliveriesPerTick: number;
  maxReconcileBatch: number;
  updatedAt: unknown | null;
};

export function isReminderOffset(value: unknown): value is ReminderOffset {
  return typeof value === 'string' && (REMINDER_OFFSETS as readonly string[]).includes(value);
}

export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return typeof value === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

export function isTimedCategory(value: NotificationCategory): value is TimedNotificationCategory {
  return (TIMED_CATEGORIES as readonly string[]).includes(value);
}

export function categoryForType(type: NotificationType): NotificationCategory {
  switch (type) {
    case 'volunteer_reminder':
      return 'volunteerCommitments';
    case 'event_reminder':
      return 'savedCalendarEvents';
    case 'important_announcement':
      return 'importantAnnouncements';
    case 'volunteer_cancellation':
      return 'volunteerCancellations';
    case 'event_cancellation':
      return 'savedEventCancellations';
    case 'schedule_change':
      return 'materialScheduleChanges';
    case 'volunteer_hours_report':
      return 'volunteerHoursReporting';
    case 'calendar_draft_review':
      return 'calendarDraftReviews';
    case 'volunteer_draft_review':
      return 'volunteerDraftReviews';
    case 'device_test':
      return 'deviceTest';
  }
}

export function isAdminNotificationCategory(value: NotificationCategory): value is AdminNotificationCategory {
  return (ADMIN_NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

export function isMemberNotificationCategory(value: NotificationCategory): value is MemberNotificationCategory {
  return (MEMBER_NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

export function reminderOffsetMinutes(offset: ReminderOffset): number {
  switch (offset) {
    case '15m':
      return 15;
    case '30m':
      return 30;
    case '1h':
      return 60;
    case '2h':
      return 120;
    case '1d':
      return 24 * 60;
    case '2d':
      return 2 * 24 * 60;
    case '1w':
      return 7 * 24 * 60;
  }
}

export function reminderWorkDocumentId(parts: {
  uid: string;
  type: NotificationType;
  sourceId: string;
  occurrenceId?: string | null;
  offset?: ReminderOffset | null;
}): string {
  const occurrence = parts.occurrenceId ? `_${parts.occurrenceId}` : '';
  const offset = parts.offset ? `_${parts.offset}` : '';
  return `${parts.uid}_${parts.type}_${parts.sourceId}${occurrence}${offset}`;
}

export function deliveryDocumentId(deliveryKey: string, channel: DeliveryChannel, deviceId?: string | null): string {
  const device = deviceId ? `_${deviceId}` : '';
  return `${deliveryKey}_${channel}${device}`;
}

/** Accept only same-origin relative paths for notification click targets. */
export function sanitizeNotificationHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('/')) return null;
  if (trimmed.startsWith('//')) return null;
  if (trimmed.includes('://')) return null;
  if (trimmed.includes('\\')) return null;
  if (/[\s<>"]/.test(trimmed)) return null;
  if (trimmed.length > 500) return null;
  return trimmed;
}
