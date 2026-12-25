import type { EventCategory } from './categories';

/** Fixed scheduling zone for lodge calendar events. */
export const EVENT_TIMEZONE = 'America/New_York' as const;

export const eventOrigins = ['lodge-official', 'independent', 'member-reported'] as const;
export type EventOrigin = (typeof eventOrigins)[number];

export const eventPublicationStatuses = ['draft', 'published', 'cancelled', 'archived'] as const;
export type EventPublicationStatus = (typeof eventPublicationStatuses)[number];

export const eventVerificationStatuses = ['unverified', 'verified', 'needs-review'] as const;
export type EventVerificationStatus = (typeof eventVerificationStatuses)[number];

export const eventSourceTypes = [
  'lodge-notice',
  'moose-international',
  'member-report',
  'independent-editor',
  'other',
] as const;
export type EventSourceType = (typeof eventSourceTypes)[number];

/**
 * How the information was obtained. An online source has a link. An offline source (a posted notice,
 * printed bulletin, meeting announcement or minutes) and a direct confirmation by an authorized editor
 * are described in sourceAttribution instead, and a link is optional.
 */
export const eventSourceMedia = ['online', 'offline', 'direct-confirmation'] as const;
export type EventSourceMedium = (typeof eventSourceMedia)[number];

export const eventSourceMediumLabels: Record<EventSourceMedium, string> = {
  online: 'Online source',
  offline: 'Offline source',
  'direct-confirmation': 'Confirmed directly by an authorized editor',
};

export const SOURCE_ATTRIBUTION_MAX = 240;

/** Markdown collections keep none|weekly|monthly; Firestore also supports ordinal weekdays. */
export const firestoreRepeatIntervals = ['none', 'weekly', 'monthly', 'monthly-weekday'] as const;
export type FirestoreRepeatInterval = (typeof firestoreRepeatIntervals)[number];

/** 1 = first, 2 = second, 3 = third, 4 = fourth, -1 = last. */
export const ordinalWeeks = [1, 2, 3, 4, -1] as const;
export type OrdinalWeek = (typeof ordinalWeeks)[number];

/** 0 = Sunday … 6 = Saturday (matches JS Date#getDay). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * Public calendar event document. Never includes administrative UIDs or audit metadata.
 * Timestamps are operational publication metadata, not personal account fields.
 */
export interface CalendarEventRecord {
  title: string;
  description: string;
  category: EventCategory;
  origin: EventOrigin;
  startDate: string;
  endDate?: string | null;
  /** When false, startTime/endTime must be omitted — do not invent times. */
  timeKnown: boolean;
  startTime?: string | null;
  endTime?: string | null;
  location?: string | null;
  timezone: typeof EVENT_TIMEZONE;
  repeats: FirestoreRepeatInterval;
  repeatUntil?: string | null;
  weekday?: Weekday | null;
  ordinalWeek?: OrdinalWeek | null;
  /** Occurrence dates skipped for a recurring series. */
  exceptionDates: string[];
  status: EventPublicationStatus;
  cancellationNotice?: string | null;
  demonstration: false;
  sourceUrl?: string | null;
  sourceType?: EventSourceType | null;
  /** Absent on events saved before offline sources were supported; treated as online. */
  sourceMedium?: EventSourceMedium | null;
  /** Public description of the source, such as "Notice posted in the lodge, December 20, 2026". */
  sourceAttribution?: string | null;
  verificationStatus: EventVerificationStatus;
  verifiedDate?: string | null;
  /**
   * Optional related committee or group, chosen like a volunteer opportunity's sponsor: a standing
   * committee id, or a local group id that had a current public display when chosen.
   */
  groupId?: string | null;
  createdAt: unknown;
  updatedAt: unknown;
}

/** Manager-only companion document. Holds UIDs and the audit pointer for rule checks. */
export interface CalendarEventPrivateRecord {
  eventId: string;
  createdByUid: string;
  updatedByUid: string;
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

export interface CalendarEventAuditRecord {
  eventId: string;
  action: string;
  at: unknown;
  byUid: string;
  /** Public-safe summary; never store email or display names. */
  summary: string;
  beforeStatus?: EventPublicationStatus | null;
  afterStatus?: EventPublicationStatus | null;
}

export type CalendarEventDoc = CalendarEventRecord & { id: string };
