import type { NotificationDb, StoredDoc } from './db.js';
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

export async function cancelOpen(db: NotificationDb, id: string, now: Date): Promise<void> {
  const path = workPath(id);
  const existing = await db.get(path);
  if (!existing || existing.data.status !== 'pending') return;
  await db.update(path, {
    status: 'cancelled',
    leaseOwner: null,
    leaseExpiresAt: null,
    updatedAt: now,
  });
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

/**
 * Create or refresh pending work. Done and in-lease claimed rows are left alone,
 * except a schedule-change row may reopen when the start instant moves again.
 */
export async function upsertPending(
  db: NotificationDb,
  draft: WorkDraft,
  now: Date,
  options?: { reopenIfStartMoved?: boolean },
): Promise<void> {
  const id = reminderWorkDocumentId(draft);
  const path = workPath(id);
  const category = categoryForType(draft.type);
  const href = sanitizeNotificationHref(draft.href);
  const normalized: WorkDraft = { ...draft, href, titleHint: clampText(draft.titleHint, 140) };
  const existing = await db.get(path);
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
  if (!existing) {
    await db.set(path, { ...payload, claimGeneration: 0, attemptCount: 0, createdAt: now });
    return;
  }
  if (existing.data.status === 'claimed') return;
  if (existing.data.status === 'done') {
    if (!options?.reopenIfStartMoved) return;
    const previous = toMillis(existing.data.eventStartAt);
    const next = normalized.eventStartAt ? normalized.eventStartAt.getTime() : null;
    if (previous == null || next == null || Math.abs(previous - next) < 60_000) return;
  } else if (existing.data.status === 'pending' && sameSchedule(existing, normalized, category)) {
    const computed = normalized.dueAt.getTime();
    if (toMillis(existing.data.dueAt) === computed) return;
    if (preserveFutureDue(existing, computed, now)) return;
  }
  await db.set(path, {
    ...payload,
    claimGeneration: typeof existing.data.claimGeneration === 'number' ? existing.data.claimGeneration : 0,
    attemptCount: typeof existing.data.attemptCount === 'number' ? existing.data.attemptCount : 0,
    createdAt: existing.data.createdAt ?? now,
  });
}
