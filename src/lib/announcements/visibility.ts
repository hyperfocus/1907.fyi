import { wallTimeInZoneToUtc } from '../volunteers/schedule';
import {
  ANNOUNCEMENT_NEVER_EXPIRES_ISO,
  ANNOUNCEMENT_TIMEZONE,
  type AnnouncementDoc,
  type AnnouncementVisibility,
} from './types';

export const NEVER_EXPIRES_MS = Date.parse(ANNOUNCEMENT_NEVER_EXPIRES_ISO);

export function neverExpiresDate(): Date {
  return new Date(NEVER_EXPIRES_MS);
}

/** Firestore Timestamp, Date, ISO string, or {seconds} → epoch millis (0 when unknown or a write sentinel). */
export function timestampMillis(value: unknown): number {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'object') {
    const stamp = value as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
    if (typeof stamp.toMillis === 'function') return stamp.toMillis();
    if (typeof stamp.seconds === 'number') {
      return stamp.seconds * 1000 + Math.floor((stamp.nanoseconds ?? 0) / 1e6);
    }
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

/** Any expiration at or beyond the sentinel means “does not expire”. */
export function isNeverExpires(value: unknown): boolean {
  const ms = timestampMillis(value);
  return ms >= NEVER_EXPIRES_MS;
}

/**
 * Parse an `<input type="datetime-local">` value (YYYY-MM-DDTHH:MM[:SS]) as wall time in
 * America/New_York. Empty input → null. Invalid input → NaN date (caller validates).
 */
export function parseDateTimeLocal(value: string | null | undefined, timeZone: string = ANNOUNCEMENT_TIMEZONE): Date | null {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)$/.exec(trimmed);
  if (!match) return new Date(Number.NaN);
  try {
    return wallTimeInZoneToUtc(match[1]!, match[2]!, timeZone);
  } catch {
    return new Date(Number.NaN);
  }
}

/** Inverse of parseDateTimeLocal for filling the admin form. Never-expires → ''. */
export function toDateTimeLocal(value: unknown, timeZone: string = ANNOUNCEMENT_TIMEZONE): string {
  const ms = timestampMillis(value);
  if (!ms || ms >= NEVER_EXPIRES_MS) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(ms));
  const map = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}`;
}

/** Human-readable instant in America/New_York, e.g. “Dec 16, 2026, 9:00 PM ET”. */
export function formatAnnouncementInstant(value: unknown, timeZone: string = ANNOUNCEMENT_TIMEZONE): string {
  const ms = timestampMillis(value);
  if (!ms) return 'Not set';
  if (ms >= NEVER_EXPIRES_MS) return 'No expiration';
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(ms));
  return `${text} ET`;
}

/** Client-side mirror of the public Firestore visibility rule. */
export function isPubliclyVisible(
  doc: Pick<AnnouncementDoc, 'status' | 'publishAt' | 'expiresAt'>,
  nowMs = Date.now(),
): boolean {
  if (doc.status !== 'published') return false;
  const publishAt = timestampMillis(doc.publishAt);
  const expiresAt = timestampMillis(doc.expiresAt);
  if (!publishAt || !expiresAt) return false;
  return publishAt <= nowMs && expiresAt > nowMs;
}

export function announcementVisibility(
  doc: Pick<AnnouncementDoc, 'status' | 'publishAt' | 'expiresAt'>,
  nowMs = Date.now(),
): AnnouncementVisibility {
  if (doc.status === 'draft') return 'draft';
  if (doc.status === 'archived') return 'archived';
  const publishAt = timestampMillis(doc.publishAt);
  const expiresAt = timestampMillis(doc.expiresAt);
  if (expiresAt && expiresAt <= nowMs) return 'expired';
  if (!publishAt || publishAt > nowMs) return 'scheduled';
  return 'live';
}

export const announcementVisibilityLabels: Record<AnnouncementVisibility, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  live: 'Live',
  expired: 'Expired',
  archived: 'Archived',
};

/** Pinned first, then newest publishAt. Stable title/id tie-break. */
export function sortPublicAnnouncements<T extends Pick<AnnouncementDoc, 'id' | 'pinned' | 'publishAt' | 'title'>>(
  items: T[],
): T[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const byPublish = timestampMillis(b.publishAt) - timestampMillis(a.publishAt);
    if (byPublish !== 0) return byPublish;
    return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
  });
}

export function originLabel(origin: string): string {
  return origin === 'lodge-official' ? 'Official lodge announcement' : 'Independent';
}
