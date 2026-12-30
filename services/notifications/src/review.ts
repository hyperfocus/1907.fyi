import { blockedCopy, publicTitle } from './copy.js';
import type { NotificationDb, StoredDoc } from './db.js';
import { listReviewers, loadRole, roleCanReview, type ReviewKind } from './roles.js';
import { reminderWorkDocumentId, sanitizeNotificationHref, type NotificationType } from './shared/types.js';
import { allows, cancelOpen, loadPrefs, upsertPending } from './work.js';

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function calendarReviewHref(id: string): string | null {
  return sanitizeNotificationHref(`/admin/calendar/?edit=${encodeURIComponent(id)}`);
}

export function volunteerReviewHref(id: string): string | null {
  return sanitizeNotificationHref(`/admin/volunteers/?edit=${encodeURIComponent(id)}`);
}

function reviewType(kind: ReviewKind): NotificationType {
  return kind === 'calendar' ? 'calendar_draft_review' : 'volunteer_draft_review';
}

function reviewCategory(kind: ReviewKind) {
  return kind === 'calendar' ? ('calendarDraftReviews' as const) : ('volunteerDraftReviews' as const);
}

async function cancelReviewWork(db: NotificationDb, kind: ReviewKind, sourceId: string, now: Date): Promise<void> {
  const reviewers = await listReviewers(db, kind);
  const type = reviewType(kind);
  for (const uid of reviewers) {
    await cancelOpen(db, reminderWorkDocumentId({ uid, type, sourceId }), now);
  }
}

async function reconcileDraftForReviewers(
  db: NotificationDb,
  input: {
    kind: ReviewKind;
    source: StoredDoc;
    now: Date;
    onlyUid?: string;
  },
): Promise<void> {
  const sourceId = input.source.id;
  const data = input.source.data;
  const title = publicTitle(data.title);
  const description = str(data.description);
  const stillDraft = data.status === 'draft' && data.demonstration !== true && !blockedCopy(title, description);
  if (!stillDraft) {
    await cancelReviewWork(db, input.kind, sourceId, input.now);
    return;
  }

  const reviewers = input.onlyUid ? [input.onlyUid] : await listReviewers(db, input.kind);
  const type = reviewType(input.kind);
  const category = reviewCategory(input.kind);
  const href = input.kind === 'calendar' ? calendarReviewHref(sourceId) : volunteerReviewHref(sourceId);
  const sourceType = input.kind === 'calendar' ? ('calendar' as const) : ('volunteer' as const);

  for (const uid of reviewers) {
    const role = await loadRole(db, uid);
    const prefs = await loadPrefs(db, uid);
    const eligible = roleCanReview(role, input.kind) && allows(prefs, category);
    const workId = reminderWorkDocumentId({ uid, type, sourceId });
    if (!eligible) {
      await cancelOpen(db, workId, input.now);
      continue;
    }
    await upsertPending(
      db,
      {
        uid,
        type,
        sourceType,
        sourceId,
        occurrenceId: null,
        offset: null,
        dueAt: input.now,
        eventStartAt: null,
        titleHint: title,
        href,
      },
      input.now,
    );
  }
}

export async function reconcileCalendarDraft(db: NotificationDb, source: StoredDoc, now: Date): Promise<void> {
  if (!source.path.startsWith('calendarEvents/')) return;
  await reconcileDraftForReviewers(db, { kind: 'calendar', source, now });
}

export async function reconcileVolunteerDraft(db: NotificationDb, source: StoredDoc, now: Date): Promise<void> {
  if (!source.path.startsWith('volunteerOpportunities/') || source.path.includes('/registrations/')) return;
  await reconcileDraftForReviewers(db, { kind: 'volunteer', source, now });
}

/** Preference change: enqueue still-pending drafts this reviewer is allowed to see. */
export async function reconcileDraftsForUser(db: NotificationDb, uid: string, now: Date): Promise<void> {
  const role = await loadRole(db, uid);
  if (roleCanReview(role, 'calendar')) {
    const drafts = await db.query({
      collection: 'calendarEvents',
      filters: [{ field: 'status', op: '==', value: 'draft' }],
      limit: 20,
    });
    for (const source of drafts) {
      await reconcileDraftForReviewers(db, { kind: 'calendar', source, now, onlyUid: uid });
    }
  }
  if (roleCanReview(role, 'volunteer')) {
    const drafts = await db.query({
      collection: 'volunteerOpportunities',
      filters: [{ field: 'status', op: '==', value: 'draft' }],
      limit: 20,
    });
    for (const source of drafts) {
      await reconcileDraftForReviewers(db, { kind: 'volunteer', source, now, onlyUid: uid });
    }
  }
}
