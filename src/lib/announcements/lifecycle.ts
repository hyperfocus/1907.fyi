import type { AnnouncementPublicationStatus } from './types';

/** Supported status changes for announcements (content-only updates keep the same status). */
export function announcementTransitionAllowed(
  before: AnnouncementPublicationStatus | null,
  after: AnnouncementPublicationStatus,
): boolean {
  if (before == null) return after === 'draft' || after === 'published';
  if (before === after) return true;
  if (before === 'draft') return after === 'published' || after === 'archived';
  if (before === 'published') return after === 'draft' || after === 'archived';
  return false;
}

/**
 * Audit `action` that must accompany a given before→after status transition.
 * Content-only saves use `update`; status changes use publish / unpublish / archive.
 */
export function announcementActionForTransition(
  before: AnnouncementPublicationStatus | null,
  after: AnnouncementPublicationStatus,
): 'create' | 'update' | 'publish' | 'unpublish' | 'archive' {
  if (before == null) {
    if (after !== 'draft' && after !== 'published') {
      throw new Error('New announcements must start as draft or published.');
    }
    return 'create';
  }
  if (before === after) return 'update';
  if (before === 'draft' && after === 'published') return 'publish';
  if (before === 'published' && after === 'draft') return 'unpublish';
  if ((before === 'draft' || before === 'published') && after === 'archived') return 'archive';
  throw new Error(`Unsupported announcement transition (${before} → ${after}).`);
}

export function announcementAuditMatchesTransition(
  action: string,
  before: AnnouncementPublicationStatus | null,
  after: AnnouncementPublicationStatus | null,
): boolean {
  if (after == null) return false;
  try {
    return announcementActionForTransition(before, after) === action;
  } catch {
    return false;
  }
}

export class StaleAnnouncementError extends Error {
  readonly code = 'announcement-stale';

  constructor(message = 'This announcement changed since you opened it.') {
    super(message);
    this.name = 'StaleAnnouncementError';
  }
}

export function isStaleAnnouncementError(error: unknown): error is StaleAnnouncementError {
  return (
    error instanceof StaleAnnouncementError ||
    Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'announcement-stale')
  );
}
