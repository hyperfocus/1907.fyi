import { announcementHref, blockedCopy, eventHref, publicTitle, volunteerHref } from './copy.js';
import type { NotificationDb, StoredDoc } from './db.js';
import type { EffectiveControl } from './firestore.js';
import { eventStartUtc, occurrenceDateForReminder } from './schedule.js';
import { REMINDER_OFFSETS, reminderOffsetMinutes, reminderWorkDocumentId, type ReminderOffset } from './shared/types.js';
import { toDate, toMillis } from './time.js';
import { allows, cancelOpen, cancelReminderOffsets, loadPrefs, upsertPending, type WorkDraft } from './work.js';

const START_MOVE_MS = 60_000;

/**
 * Required Firestore composite indexes:
 * - collection group `registrations`: updatedAt ASC, __name__ ASC
 * - collection group `savedItems`: type ASC, savedAt ASC, __name__ ASC
 * - collection `announcements`: pinned ASC, publishAt ASC, __name__ ASC
 */

/**
 * Cursor is `${millis}|${name}`. Collection groups store the full document path
 * so two rows with the same timestamp both get visited. A short page returns
 * null and the next tick starts again.
 */
function parseCursor(value: string | null): { ms: number; name: string } | null {
  if (!value) return null;
  const splitAt = value.indexOf('|');
  if (splitAt <= 0) return null;
  const ms = Number(value.slice(0, splitAt));
  const name = value.slice(splitAt + 1);
  if (!Number.isFinite(ms) || !name) return null;
  return { ms, name };
}

function cursorStart(value: string | null): [Date, string] | undefined {
  const parsed = parseCursor(value);
  if (!parsed) return undefined;
  return [new Date(parsed.ms), parsed.name];
}

function nextCursor(page: StoredDoc[], limit: number, field: string, group: boolean): string | null {
  if (page.length < limit) return null;
  const last = page[page.length - 1];
  if (!last) return null;
  const ms = toMillis(last.data[field]) ?? 0;
  const name = group ? last.path : last.id;
  return `${ms}|${name}`;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function dueFor(start: Date, offset: ReminderOffset, now: Date): Date | null {
  if (start.getTime() <= now.getTime()) return null;
  const due = new Date(start.getTime() - reminderOffsetMinutes(offset) * 60_000);
  return due.getTime() < now.getTime() ? now : due;
}

async function previousStartMs(
  db: NotificationDb,
  uid: string,
  type: 'volunteer_reminder' | 'event_reminder',
  sourceId: string,
  occurrenceId: string | null,
): Promise<number | null> {
  const prefs = await loadPrefs(db, uid);
  const category = type === 'volunteer_reminder' ? 'volunteerCommitments' : 'savedCalendarEvents';
  const offsets = prefs.categories[category].offsets ?? [];
  for (const offset of offsets) {
    const id = reminderWorkDocumentId({ uid, type, sourceId, occurrenceId, offset });
    const existing = await db.get(`reminderWork/${id}`);
    const ms = toMillis(existing?.data.eventStartAt);
    if (ms != null) return ms;
  }
  return null;
}

/**
 * Page confirmed and recently updated volunteer registrations.
 * Each tick reads at most maxReconcileBatch rows, then stores an updatedAt cursor.
 * A short page resets the cursor so the next tick starts again. Upserts are skipped
 * when the pending row is already current.
 */
export async function reconcileRegistrations(
  db: NotificationDb,
  control: EffectiveControl,
  now: Date,
): Promise<{ count: number; cursor: string | null }> {
  // Index: collection group registrations, updatedAt ASC + __name__ ASC.
  const start = cursorStart(control.registrationsCursor);
  const page = await db.query({
    collection: 'registrations',
    group: true,
    orderBy: { field: 'updatedAt', direction: 'asc' },
    orderBySecondary: { field: '__name__', direction: 'asc' },
    limit: control.maxReconcileBatch,
    ...(start ? { startAfter: start } : {}),
  });
  let count = 0;
  for (const row of page) {
    if (!row.path.includes('volunteerOpportunities/')) continue;
    await reconcileRegistration(db, row, now);
    count += 1;
  }
  return { count, cursor: nextCursor(page, control.maxReconcileBatch, 'updatedAt', true) };
}

async function reconcileRegistration(db: NotificationDb, row: StoredDoc, now: Date): Promise<void> {
  const parts = row.path.split('/');
  const uid = str(row.data.uid) ?? parts[3] ?? row.id;
  const opportunityId = str(row.data.opportunityId) ?? parts[1] ?? '';
  if (!uid || !opportunityId) return;
  const prefs = await loadPrefs(db, uid);
  const opportunity = await db.get(`volunteerOpportunities/${opportunityId}`);
  const opportunityData = opportunity?.data;
  const title = publicTitle(opportunityData?.title);
  const notice = publicTitle(opportunityData?.cancellationNotice);
  const blocked = blockedCopy(title, notice);
  const reminderType = 'volunteer_reminder' as const;

  if (row.data.status !== 'confirmed' || !opportunityData || opportunityData.demonstration === true || blocked) {
    await cancelReminderOffsets(db, uid, reminderType, opportunityId, null, now);
    await cancelOpen(db, reminderWorkDocumentId({ uid, type: 'volunteer_cancellation', sourceId: opportunityId }), now);
    return;
  }

  if (opportunityData.status === 'cancelled') {
    await cancelReminderOffsets(db, uid, reminderType, opportunityId, null, now);
    if (allows(prefs, 'volunteerCancellations')) {
      await upsertPending(db, {
        uid,
        type: 'volunteer_cancellation',
        sourceType: 'volunteer',
        sourceId: opportunityId,
        occurrenceId: null,
        offset: null,
        dueAt: now,
        eventStartAt: null,
        titleHint: title,
        href: volunteerHref(opportunityId),
      }, now);
    }
    return;
  }

  if (opportunityData.status !== 'open' && opportunityData.status !== 'filled') {
    await cancelReminderOffsets(db, uid, reminderType, opportunityId, null, now);
    return;
  }

  const timeKnown = opportunityData.timeKnown === true;
  const start = eventStartUtc(str(opportunityData.startDate) ?? '', str(opportunityData.startTime), timeKnown);
  if (!start || start.getTime() <= now.getTime()) {
    await cancelReminderOffsets(db, uid, reminderType, opportunityId, null, now);
    return;
  }

  const previous = await previousStartMs(db, uid, reminderType, opportunityId, null);
  const offsets = allows(prefs, 'volunteerCommitments') ? (prefs.categories.volunteerCommitments.offsets ?? []) : [];
  if (offsets.length === 0) {
    await cancelReminderOffsets(db, uid, reminderType, opportunityId, null, now);
  } else {
    await syncOffsets(db, uid, reminderType, 'volunteer', opportunityId, null, offsets, start, title, volunteerHref(opportunityId), now);
  }
  if (
    previous != null &&
    Math.abs(previous - start.getTime()) >= START_MOVE_MS &&
    allows(prefs, 'materialScheduleChanges')
  ) {
    await upsertPending(
      db,
      scheduleDraft(uid, 'volunteer', opportunityId, null, start, title, volunteerHref(opportunityId), now),
      now,
      { reopenIfStartMoved: true },
    );
  }
}

export async function reconcileSavedCalendar(
  db: NotificationDb,
  control: EffectiveControl,
  now: Date,
): Promise<{ count: number; cursor: string | null }> {
  // Index: collection group savedItems, type ASC + savedAt ASC + __name__ ASC.
  const start = cursorStart(control.savedItemsCursor);
  const page = await db.query({
    collection: 'savedItems',
    group: true,
    filters: [{ field: 'type', op: '==', value: 'calendar' }],
    orderBy: { field: 'savedAt', direction: 'asc' },
    orderBySecondary: { field: '__name__', direction: 'asc' },
    limit: control.maxReconcileBatch,
    ...(start ? { startAfter: start } : {}),
  });
  for (const row of page) {
    if (!row.path.includes('/savedItems/')) continue;
    await reconcileSavedItem(db, row, now);
  }
  return {
    count: page.length,
    cursor: nextCursor(page, control.maxReconcileBatch, 'savedAt', true),
  };
}

async function reconcileSavedItem(db: NotificationDb, row: StoredDoc, now: Date): Promise<void> {
  const parts = row.path.split('/');
  const uid = parts[1] ?? '';
  const sourceId = str(row.data.sourceId);
  const occurrenceId = str(row.data.occurrenceId);
  if (!uid || !sourceId) return;
  const prefs = await loadPrefs(db, uid);
  const event = await db.get(`calendarEvents/${sourceId}`);
  const data = event?.data;
  const title = publicTitle(data?.title);
  const notice = publicTitle(data?.cancellationNotice);
  const reminderType = 'event_reminder' as const;
  if (!data || data.demonstration === true || blockedCopy(title, notice, str(data.description))) {
    await cancelReminderOffsets(db, uid, reminderType, sourceId, occurrenceId, now);
    await cancelOpen(db, reminderWorkDocumentId({ uid, type: 'event_cancellation', sourceId, occurrenceId }), now);
    return;
  }
  if (data.status === 'cancelled') {
    await cancelReminderOffsets(db, uid, reminderType, sourceId, occurrenceId, now);
    if (allows(prefs, 'savedEventCancellations')) {
      await upsertPending(db, {
        uid,
        type: 'event_cancellation',
        sourceType: 'calendar',
        sourceId,
        occurrenceId,
        offset: null,
        dueAt: now,
        eventStartAt: null,
        titleHint: title,
        href: eventHref(sourceId, occurrenceId),
      }, now);
    }
    return;
  }
  if (data.status !== 'published') {
    await cancelReminderOffsets(db, uid, reminderType, sourceId, occurrenceId, now);
    return;
  }
  const date = occurrenceDateForReminder(
    {
      startDate: str(data.startDate) ?? '',
      repeats: str(data.repeats),
      repeatUntil: str(data.repeatUntil),
      weekday: typeof data.weekday === 'number' ? data.weekday : null,
      ordinalWeek: typeof data.ordinalWeek === 'number' ? data.ordinalWeek : null,
      exceptionDates: Array.isArray(data.exceptionDates) ? data.exceptionDates.filter((item) => typeof item === 'string') : [],
      occurrenceId,
    },
    now,
  );
  const timeKnown = data.timeKnown === true;
  const start = date ? eventStartUtc(date, str(data.startTime), timeKnown) : null;
  if (!start || start.getTime() <= now.getTime()) {
    await cancelReminderOffsets(db, uid, reminderType, sourceId, occurrenceId, now);
    return;
  }
  const previous = await previousStartMs(db, uid, reminderType, sourceId, occurrenceId);
  const offsets = allows(prefs, 'savedCalendarEvents') ? (prefs.categories.savedCalendarEvents.offsets ?? []) : [];
  const href = eventHref(sourceId, occurrenceId ?? date);
  if (offsets.length === 0) {
    await cancelReminderOffsets(db, uid, reminderType, sourceId, occurrenceId, now);
  } else {
    await syncOffsets(db, uid, reminderType, 'calendar', sourceId, occurrenceId, offsets, start, title, href, now);
  }
  if (previous != null && Math.abs(previous - start.getTime()) >= START_MOVE_MS && allows(prefs, 'materialScheduleChanges')) {
    await upsertPending(db, scheduleDraft(uid, 'calendar', sourceId, occurrenceId, start, title, href, now), now, {
      reopenIfStartMoved: true,
    });
  }
}

async function syncOffsets(
  db: NotificationDb,
  uid: string,
  type: 'volunteer_reminder' | 'event_reminder',
  sourceType: 'volunteer' | 'calendar',
  sourceId: string,
  occurrenceId: string | null,
  offsets: ReminderOffset[],
  start: Date,
  title: string,
  href: string | null,
  now: Date,
): Promise<void> {
  const wanted = new Set(offsets);
  for (const offset of REMINDER_OFFSETS) {
    const id = reminderWorkDocumentId({ uid, type, sourceId, occurrenceId, offset });
    if (!wanted.has(offset)) {
      await cancelOpen(db, id, now);
      continue;
    }
    const dueAt = dueFor(start, offset, now);
    if (!dueAt) {
      await cancelOpen(db, id, now);
      continue;
    }
    await upsertPending(db, {
      uid,
      type,
      sourceType,
      sourceId,
      occurrenceId,
      offset,
      dueAt,
      eventStartAt: start,
      titleHint: title,
      href,
    }, now);
  }
}

function scheduleDraft(
  uid: string,
  sourceType: 'volunteer' | 'calendar',
  sourceId: string,
  occurrenceId: string | null,
  start: Date,
  title: string,
  href: string | null,
  now: Date,
): WorkDraft {
  return {
    uid,
    type: 'schedule_change',
    sourceType,
    sourceId,
    occurrenceId,
    offset: null,
    dueAt: now,
    eventStartAt: start,
    titleHint: title,
    href,
  };
}

export function visiblePinnedAnnouncement(data: Record<string, unknown>, now: Date): boolean {
  if (data.pinned !== true || data.status !== 'published') return false;
  const publishAt = toDate(data.publishAt);
  const expiresAt = toDate(data.expiresAt);
  if (!publishAt || !expiresAt) return false;
  return publishAt.getTime() <= now.getTime() && expiresAt.getTime() > now.getTime();
}

/**
 * Enqueue one announcementDispatch document per visible pinned announcement.
 * Pages by publishAt then document id, past `announcementEnqueueCursor`, and
 * filters the publish window in code. A full page keeps the cursor so later
 * ticks reach announcements beyond the first batch. A short page clears it.
 */
export async function enqueueAnnouncements(
  db: NotificationDb,
  control: EffectiveControl,
  now: Date,
): Promise<{ enqueued: number; cursor: string | null }> {
  // Index: announcements, pinned ASC + publishAt ASC + __name__ ASC.
  const start = cursorStart(control.announcementEnqueueCursor);
  const page = await db.query({
    collection: 'announcements',
    filters: [{ field: 'pinned', op: '==', value: true }],
    orderBy: { field: 'publishAt', direction: 'asc' },
    orderBySecondary: { field: '__name__', direction: 'asc' },
    limit: control.maxReconcileBatch,
    ...(start ? { startAfter: start } : {}),
  });
  let enqueued = 0;
  for (const row of page) {
    const path = `announcementDispatch/${row.id}`;
    if (!visiblePinnedAnnouncement(row.data, now)) {
      await db.runTransaction(async (tx) => {
        const dispatch = await tx.get(path);
        if (dispatch?.data.status === 'paging') {
          tx.update(path, { status: 'done', updatedAt: now });
        }
      });
      continue;
    }
    const existing = await db.get(path);
    if (existing) continue;
    const title = publicTitle(row.data.title);
    const summary = publicTitle(row.data.summary);
    const suppressed = blockedCopy(title, summary);
    await db.set(path, {
      announcementId: row.id,
      title,
      body: summary || 'A pinned announcement was published.',
      href: announcementHref(row.id),
      publishAt: toDate(row.data.publishAt) ?? now,
      status: suppressed ? 'suppressed' : 'paging',
      cursor: null,
      dryRunCursor: null,
      dryRunStatus: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      claimGeneration: 0,
      updatedAt: now,
    });
    enqueued += 1;
  }
  return { enqueued, cursor: nextCursor(page, control.maxReconcileBatch, 'publishAt', false) };
}
