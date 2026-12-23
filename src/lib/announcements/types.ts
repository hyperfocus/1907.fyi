import {
  announcementCategories,
  announcementOrigins,
  type AnnouncementCategory,
  type AnnouncementOrigin,
} from '../schemas';

export { announcementCategories, announcementOrigins };
export type { AnnouncementCategory, AnnouncementOrigin };

/** Wall-clock zone for admin schedule inputs and public display. */
export const ANNOUNCEMENT_TIMEZONE = 'America/New_York' as const;

export const announcementPublicationStatuses = ['draft', 'published', 'archived'] as const;
export type AnnouncementPublicationStatus = (typeof announcementPublicationStatuses)[number];

export const announcementVerificationStatuses = ['unverified', 'verified', 'needs-review'] as const;
export type AnnouncementVerificationStatus = (typeof announcementVerificationStatuses)[number];

export const announcementSourceTypes = [
  'lodge-notice',
  'moose-international',
  'member-report',
  'independent-editor',
  'other',
] as const;
export type AnnouncementSourceType = (typeof announcementSourceTypes)[number];

/** Derived from status + publishAt/expiresAt at read time; never stored. */
export const announcementVisibilities = ['draft', 'scheduled', 'live', 'expired', 'archived'] as const;
export type AnnouncementVisibility = (typeof announcementVisibilities)[number];

/**
 * Far-future sentinel for “no expiration”. Always store expiresAt so public queries can use
 * `expiresAt > now`. The notification scheduler does not rewrite announcement status.
 */
export const ANNOUNCEMENT_NEVER_EXPIRES_ISO = '2100-01-01T00:00:00.000Z';

/**
 * Public announcement document. Never includes administrative UIDs or audit metadata.
 * Visibility for non-managers: status == published AND publishAt <= now AND expiresAt > now.
 * Scheduling uses those timestamps — status is not rewritten by infrastructure.
 */
export interface AnnouncementRecord {
  title: string;
  summary: string;
  /** Plain text / light Markdown; never trust as HTML. */
  body: string;
  category: AnnouncementCategory;
  origin: AnnouncementOrigin;
  status: AnnouncementPublicationStatus;
  pinned: boolean;
  /** Always set. Immediate publish uses the server commit time; scheduled publish uses a future instant. */
  publishAt: unknown;
  /** Always set. Uses ANNOUNCEMENT_NEVER_EXPIRES_ISO when there is no end. */
  expiresAt: unknown;
  sourceUrl?: string | null;
  sourceType?: AnnouncementSourceType | null;
  verificationStatus: AnnouncementVerificationStatus;
  verifiedDate?: string | null;
  /** Optional related committee or group; same choices and rules as a calendar event's. */
  groupId?: string | null;
  createdAt: unknown;
  updatedAt: unknown;
}

/** Manager-only companion. Holds UIDs and the audit pointer for rule checks. */
export interface AnnouncementPrivateRecord {
  announcementId: string;
  createdByUid: string;
  updatedByUid: string;
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

export interface AnnouncementAuditRecord {
  announcementId: string;
  action: string;
  at: unknown;
  byUid: string;
  /** Public-safe summary; never store email or display names. */
  summary: string;
  beforeStatus?: AnnouncementPublicationStatus | null;
  afterStatus?: AnnouncementPublicationStatus | null;
}

export type AnnouncementDoc = AnnouncementRecord & { id: string };
