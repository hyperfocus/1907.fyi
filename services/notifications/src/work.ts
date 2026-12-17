import type { DocData, NotificationDb, StoredDoc } from './db.js';
import { categoryAllowsDelivery, parseNotificationPreferences, PREFERENCES_DOC_ID } from './shared/preferences.js';
import {
  categoryForType,
  REMINDER_OFFSETS,
  reminderWorkDocumentId,
  sanitizeNotificationHref,
  type NotificationCategory,
  type NotificationPreferences,
  type NotificationType,
  type ReminderOffset,
} from './shared/types.js';
import { clampText, toMillis } from './time.js';

export type WorkDraft = {
  uid: string;
  type: NotificationType;
  sourceType: 'calendar' | 'volunteer' | 'announcement';
  sourceId: string;
  occurrenceId: string | null;
  offset: ReminderOffset | null;
  dueAt: Date;
  eventStartAt: Date | null;
  titleHint: string;
  href: string | null;
};

export function workPath(id: string): string {
  return `reminderWork/${id}`;
}

export function preferencesPath(uid: string): string {
  return `users/${uid}/notificationPreferences/${PREFERENCES_DOC_ID}`;
}

export async function loadPrefs(db: NotificationDb, uid: string): Promise<NotificationPreferences> {
  const snap = await db.get(preferencesPath(uid));
  return parseNotificationPreferences(snap?.data);
}

export function allows(prefs: NotificationPreferences, category: NotificationCategory): boolean {
  return categoryAllowsDelivery(prefs, category);
}

export async function cancelReminderOffsets(
  db: NotificationDb,
  uid: string,
  type: NotificationType,
  sourceId: string,
  occurrenceId: string | null,
  now: Date,
): Promise<void> {
  for (const offset of REMINDER_OFFSETS) {
    const id = reminderWorkDocumentId({ uid, type, sourceId, occurrenceId, offset });
    await cancelOpen(db, id, now);
  }
}

/**
 * Cancel pending work. Claimed rows are left to their worker, which revalidates before sending.
 * The plain read skips the transaction when there is nothing to cancel; the transaction re-checks.
 */
export async function cancelOpen(db: NotificationDb, id: string, now: Date): Promise<void> {
  const path = workPath(id);
  if ((await db.get(path))?.data.status !== 'pending') return;
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(path);
    if (!existing || existing.data.status !== 'pending') return;
    tx.update(path, {
      status: 'cancelled',
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
  });
}

/** A claimed row whose lease has not expired belongs to a worker that may be sending it right now. */
export function liveClaim(existing: StoredDoc, now: Date): boolean {
  if (existing.data.status !== 'claimed') return false;
  const expires = toMillis(existing.data.leaseExpiresAt);
  return expires != null && expires > now.getTime();
}

const START_MOVE_MS = 60_000;

function startMoved(previous: number | null, next: Date | null): boolean {
  if (previous == null || next == null) return previous !== (next ? next.getTime() : null);
  return Math.abs(previous - next.getTime()) >= START_MOVE_MS;
}

/** Reminders and schedule-change notices belong to one occurrence. A new start is a new notice. */
function occurrenceScoped(type: NotificationType): boolean {
  return type === 'volunteer_reminder' || type === 'event_reminder' || type === 'schedule_change';
}

function sameSchedule(existing: StoredDoc, draft: WorkDraft, category: NotificationCategory): boolean {
  return (
    existing.data.type === draft.type &&
    existing.data.category === category &&
    existing.data.offset === draft.offset &&
    existing.data.titleHint === draft.titleHint &&
    existing.data.href === draft.href &&
    toMillis(existing.data.eventStartAt) === (draft.eventStartAt ? draft.eventStartAt.getTime() : null)
  );
}

/**
 * Quiet-hour deferrals and retry backoff store a future dueAt that is not the
 * schedule's computed instant. A later reconcile of the same event must not
 * pull that dueAt forward or clear attemptCount.
 */
function preserveFutureDue(existing: StoredDoc, computedDueMs: number, now: Date): boolean {
  const existingDue = toMillis(existing.data.dueAt);
  if (existingDue == null || existingDue <= now.getTime()) return false;
  if (existingDue > computedDueMs) return true;
  const attempts = typeof existing.data.attemptCount === 'number' ? existing.data.attemptCount : 0;
  const nextRetryAt = toMillis(existing.data.nextRetryAt);
  return attempts > 0 || (nextRetryAt != null && nextRetryAt > now.getTime());
}

export type UpsertResult = {
  /** `eventStartAt` on the row before this call, in any status. Null when there was no row or no start. */
  previousStartMs: number | null;
  written: boolean;
};

/**
 * Create or refresh pending work. Every write happens in a transaction that re-reads
 * the row, so a concurrent reconcile cannot overwrite a claim another worker took
 * after this one first read it. A plain read decides first, so unchanged rows (the
 * common case) cost one read and no transaction.
 *
 * - A claimed row with a live lease is never touched.
 * - A done reminder or schedule-change row reopens only when the start moved by a
 *   minute or more. The delivery key includes the start, so the earlier send does not
 *   block the new one. Done cancellation and announcement rows stay done.
 * - A pending row with the same schedule keeps a future quiet-hours or retry `dueAt`.
 */
export async function upsertPending(db: NotificationDb, draft: WorkDraft, now: Date): Promise<UpsertResult> {
  const id = reminderWorkDocumentId(draft);
  const path = workPath(id);
  const category = categoryForType(draft.type);
  const href = sanitizeNotificationHref(draft.href);
  const normalized: WorkDraft = { ...draft, href, titleHint: clampText(draft.titleHint, 140) };
  const payload = {
    uid: normalized.uid,
    type: normalized.type,
    category,
    sourceType: normalized.sourceType,
    sourceId: normalized.sourceId,
    occurrenceId: normalized.occurrenceId,
    offset: normalized.offset,
    dueAt: normalized.dueAt,
    eventStartAt: normalized.eventStartAt,
    titleHint: normalized.titleHint,
    href: normalized.href,
    status: 'pending',
    leaseOwner: null,
    leaseExpiresAt: null,
    updatedAt: now,
  };
  const plan = (existing: StoredDoc | null): { previousStartMs: number | null; write: DocData | null } => {
    if (!existing) return { previousStartMs: null, write: { ...payload, claimGeneration: 0, attemptCount: 0, createdAt: now } };
    const previousStartMs = toMillis(existing.data.eventStartAt);
    const skip = { previousStartMs, write: null };
    if (liveClaim(existing, now)) return skip;
    const moved = occurrenceScoped(normalized.type) && startMoved(previousStartMs, normalized.eventStartAt);
    if (existing.data.status === 'done' && !moved) return skip;
    if (existing.data.status === 'pending' && sameSchedule(existing, normalized, category)) {
      const computed = normalized.dueAt.getTime();
      if (toMillis(existing.data.dueAt) === computed) return skip;
      if (preserveFutureDue(existing, computed, now)) return skip;
    }
    const attempts = typeof existing.data.attemptCount === 'number' ? existing.data.attemptCount : 0;
    return {
      previousStartMs,
      write: {
        ...payload,
        claimGeneration: typeof existing.data.claimGeneration === 'number' ? existing.data.claimGeneration : 0,
        attemptCount: moved ? 0 : attempts,
        createdAt: existing.data.createdAt ?? now,
      },
    };
  };

  const first = plan(await db.get(path));
  if (!first.write) return { previousStartMs: first.previousStartMs, written: false };
  return db.runTransaction(async (tx) => {
    const current = plan(await tx.get(path));
    if (current.write) tx.set(path, current.write);
    return { previousStartMs: current.previousStartMs, written: current.write != null };
  });
}
