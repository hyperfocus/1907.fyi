import { announcementHref, blockedCopy, eventHref, hoursReportHref, publicTitle, volunteerHref } from './copy.js';
import { cursorAt, cursorBound, cursorFrom, type Cursor, type Cursors } from './cursor.js';
import type { NotificationDb, QuerySpec, StoredDoc } from './db.js';
import type { EffectiveControl } from './firestore.js';
import { eventStartUtc, occurrenceDateForReminder } from './schedule.js';
import { REMINDER_OFFSETS, reminderOffsetMinutes, reminderWorkDocumentId, type ReminderOffset } from './shared/types.js';
import { toDate } from './time.js';
import { allows, cancelOpen, cancelReminderOffsets, loadPrefs, upsertPending, type WorkDraft } from './work.js';
import { reconcileCalendarDraft, reconcileDraftsForUser, reconcileVolunteerDraft } from './review.js';

const START_MOVE_MS = 60_000;
/**
 * The hours note is only for attendance recorded in the last week. Turning the category on later, or
 * a repair sweep months on, never sends a stale note; this is not a deadline reminder.
 */
export const HOURS_REPORT_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** Fresh-row tail, change-source page, and repair batch are this fraction of `maxReconcileBatch`. */
const SMALL_BATCH_DIVISOR = 8;

/**
 * Required Firestore indexes (see firestore.indexes.json):
 * - `registrations` collection group, single field `updatedAt` ASC and DESC (field override)
 * - `registrations` collection group, single field `uid` ASC (field override)
 * - `attendance` collection group, single field `updatedAt` ASC and DESC (field override)
 * - `notificationPreferences` collection group, single field `updatedAt` ASC (field override)
 * - `savedItems` collection group composites: type + savedAt ASC (implicit __name__ ASC), type + savedAt DESC, type + sourceId
 * - `calendarEvents`, `volunteerOpportunities`: automatic single-field `updatedAt` (collection scope)
 * - `announcements`: pinned ASC, publishAt ASC (implicit __name__ ASC)
 */

export type ReconcileStats = {
  registrations: number;
  savedItems: number;
  attendance: number;
  fresh: number;
  sourceChanges: number;
  preferenceChanges: number;
  repaired: number;
  announcementsEnqueued: number;
};

type Visit = (row: StoredDoc) => Promise<void>;
type Budget = { remaining: number };

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function idOf(path: string): string {
  return path.split('/').pop() ?? path;
}

function smallBatch(control: EffectiveControl): number {
  return Math.max(1, Math.ceil(control.maxReconcileBatch / SMALL_BATCH_DIVISOR));
}

function dueFor(start: Date, offset: ReminderOffset, now: Date): Date | null {
  if (start.getTime() <= now.getTime()) return null;
  const due = new Date(start.getTime() - reminderOffsetMinutes(offset) * 60_000);
  return due.getTime() < now.getTime() ? now : due;
}

function ascending(base: QuerySpec, field: string, cursor: Cursor | null, limit: number): QuerySpec {
  return {
    ...base,
    orderBy: { field, direction: 'asc' },
    orderBySecondary: { field: '__name__', direction: 'asc' },
    limit,
    ...(cursor ? { startAfter: cursorBound(cursor, base.group === true) } : {}),
  };
}

const registrationScan: QuerySpec = { collection: 'registrations', group: true };
const attendanceScan: QuerySpec = { collection: 'attendance', group: true };
const savedCalendarScan: QuerySpec = {
  collection: 'savedItems',
  group: true,
  filters: [{ field: 'type', op: '==', value: 'calendar' }],
};

/**
 * Run every reconcile pass for one tick and return the next cursors.
 *
 * 1. High-water marks over registrations (`updatedAt`) and calendar bookmarks
 *    (`savedAt`). The cursor only moves forward. A short or empty page keeps it where
 *    it is, so after catch-up a tick reads only rows written since the last tick.
 *    While a backlog remains (full page), the newest few rows are also read so a new
 *    registration or bookmark is scheduled on the next tick, not after the backlog.
 * 2. Change watermarks over `calendarEvents`, `volunteerOpportunities`, and
 *    `notificationPreferences` (`updatedAt`). A changed source or preference document
 *    re-reconciles only its dependents, bounded by one shared budget per tick, with a
 *    sub-cursor when one document has more dependents than the budget.
 * 3. A slow repair sweep over registrations and bookmarks, a few rows per tick,
 *    that wraps to the start. It rolls series bookmarks to their next occurrence and
 *    repairs anything the watermarks missed.
 */
export async function reconcile(
  db: NotificationDb,
  control: EffectiveControl,
  now: Date,
): Promise<{ cursors: Cursors; stats: ReconcileStats }> {
  const small = smallBatch(control);
  const batch = control.maxReconcileBatch;
  const cursors: Cursors = { ...control.cursors };
  const stats: ReconcileStats = {
    registrations: 0,
    savedItems: 0,
    attendance: 0,
    fresh: 0,
    sourceChanges: 0,
    preferenceChanges: 0,
    repaired: 0,
    announcementsEnqueued: 0,
  };
  const visitRegistration: Visit = (row) => reconcileRegistration(db, row, now);
  const visitSaved: Visit = (row) => reconcileSavedItem(db, row, now);

  const registrations = await highWater(db, registrationScan, 'updatedAt', cursors.registrationsCursor, batch, small, visitRegistration);
  cursors.registrationsCursor = registrations.cursor;
  stats.registrations = registrations.count;
  stats.fresh += registrations.fresh;

  const saved = await highWater(db, savedCalendarScan, 'savedAt', cursors.savedItemsCursor, batch, small, visitSaved);
  cursors.savedItemsCursor = saved.cursor;
  stats.savedItems = saved.count;
  stats.fresh += saved.fresh;

  const attendance = await highWater(db, attendanceScan, 'updatedAt', cursors.attendanceCursor, small, small, (row) =>
    reconcileAttendance(db, row, now),
  );
  cursors.attendanceCursor = attendance.cursor;
  stats.attendance = attendance.count;
  stats.fresh += attendance.fresh;

  const budget: Budget = { remaining: batch };
  const calendar = await changedSources(db, {
    cursor: cursors.calendarEventsCursor ?? cursorFrom(now),
    scan: { collection: 'calendarEvents' },
    limit: small,
    budget,
    dependents: (source, after, limit) =>
      db.query({
        collection: 'savedItems',
        group: true,
        filters: [
          { field: 'type', op: '==', value: 'calendar' },
          { field: 'sourceId', op: '==', value: source.id },
        ],
        orderBy: { field: '__name__', direction: 'asc' },
        limit,
        ...(after ? { startAfter: after } : {}),
      }),
    visit: visitSaved,
    onSource: (source) => reconcileCalendarDraft(db, source, now),
  });
  cursors.calendarEventsCursor = calendar.cursor;

  const volunteer = await changedSources(db, {
    cursor: cursors.volunteerOpportunitiesCursor ?? cursorFrom(now),
    scan: { collection: 'volunteerOpportunities' },
    limit: small,
    budget,
    dependents: (source, after, limit) =>
      db.query({
        collection: `${source.path}/registrations`,
        orderBy: { field: '__name__', direction: 'asc' },
        limit,
        ...(after ? { startAfter: idOf(after) } : {}),
      }),
    visit: visitRegistration,
    onSource: (source) => reconcileVolunteerDraft(db, source, now),
  });
  cursors.volunteerOpportunitiesCursor = volunteer.cursor;
  stats.sourceChanges = calendar.count + volunteer.count;

  const preferences = await changedSources(db, {
    cursor: cursors.preferencesCursor ?? cursorFrom(now),
    scan: { collection: 'notificationPreferences', group: true },
    limit: small,
    budget,
    dependents: (source, after, limit) => preferenceDependents(db, source, after, limit),
    visit: (row) => (row.path.includes('/savedItems/') ? visitSaved(row) : visitRegistration(row)),
    onSource: async (source) => {
      const uid = source.path.split('/')[1] ?? '';
      if (uid) await reconcileDraftsForUser(db, uid, now);
    },
  });
  cursors.preferencesCursor = preferences.cursor;
  stats.preferenceChanges = preferences.count;

  const repairRegistrations = await repair(db, registrationScan, 'updatedAt', cursors.registrationsRepairCursor, small, visitRegistration);
  cursors.registrationsRepairCursor = repairRegistrations.cursor;
  const repairSaved = await repair(db, savedCalendarScan, 'savedAt', cursors.savedItemsRepairCursor, small, visitSaved);
  cursors.savedItemsRepairCursor = repairSaved.cursor;
  const draftCalendar = await db.query({
    collection: 'calendarEvents',
    filters: [{ field: 'status', op: '==', value: 'draft' }],
    limit: small,
  });
  for (const source of draftCalendar) await reconcileCalendarDraft(db, source, now);
  const draftVolunteer = await db.query({
    collection: 'volunteerOpportunities',
    filters: [{ field: 'status', op: '==', value: 'draft' }],
    limit: small,
  });
  for (const source of draftVolunteer) await reconcileVolunteerDraft(db, source, now);
  stats.repaired = repairRegistrations.count + repairSaved.count + draftCalendar.length + draftVolunteer.length;

  const announcements = await enqueueAnnouncements(db, control, cursors.announcementEnqueueCursor, now);
  cursors.announcementEnqueueCursor = announcements.cursor;
  stats.announcementsEnqueued = announcements.enqueued;

  return { cursors, stats };
}

/** Forward-only scan. The cursor never resets; an empty page leaves it in place. */
async function highWater(
  db: NotificationDb,
  scan: QuerySpec,
  field: string,
  cursor: Cursor | null,
  limit: number,
  freshLimit: number,
  visit: Visit,
): Promise<{ cursor: Cursor | null; count: number; fresh: number }> {
  const page = await db.query(ascending(scan, field, cursor, limit));
  const seen = new Set<string>();
  let next = cursor;
  for (const row of page) {
    await visit(row);
    seen.add(row.path);
    next = cursorAt(row, field) ?? next;
  }
  let fresh = 0;
  if (page.length === limit) {
    // Backlog: the newest rows are read too, so recent saves do not wait behind history.
    const newest = await db.query({ ...scan, orderBy: { field, direction: 'desc' }, limit: freshLimit });
    for (const row of newest) {
      if (seen.has(row.path)) continue;
      await visit(row);
      fresh += 1;
    }
  }
  return { cursor: next, count: page.length, fresh };
}

/** Slow sweep that wraps to the start after a short page. Only repair cursors reset. */
async function repair(
  db: NotificationDb,
  scan: QuerySpec,
  field: string,
  cursor: Cursor | null,
  limit: number,
  visit: Visit,
): Promise<{ cursor: Cursor | null; count: number }> {
  const page = await db.query(ascending(scan, field, cursor, limit));
  for (const row of page) await visit(row);
  const last = page[page.length - 1];
  if (page.length < limit || !last) return { cursor: null, count: page.length };
  return { cursor: cursorAt(last, field) ?? null, count: page.length };
}

type Dependents = (source: StoredDoc, after: string | null, limit: number) => Promise<StoredDoc[]>;

async function drain(
  source: StoredDoc,
  after: string | null,
  budget: Budget,
  dependents: Dependents,
  visit: Visit,
): Promise<{ done: boolean; last: string | null; visited: number }> {
  let last = after;
  let visited = 0;
  while (budget.remaining > 0) {
    const want = budget.remaining;
    const rows = await dependents(source, last, want);
    for (const row of rows) {
      await visit(row);
      last = row.path;
    }
    visited += rows.length;
    budget.remaining -= rows.length;
    if (rows.length < want) return { done: true, last, visited };
  }
  return { done: false, last, visited };
}

/**
 * Walk documents changed since the cursor and re-reconcile their dependents.
 * The source cursor advances past a document only after all of its dependents are
 * visited. Until then `child` holds the last dependent path and the next tick resumes there.
 */
async function changedSources(
  db: NotificationDb,
  input: {
    cursor: Cursor;
    scan: QuerySpec;
    limit: number;
    budget: Budget;
    dependents: Dependents;
    visit: Visit;
    onSource?: (source: StoredDoc) => Promise<void>;
  },
): Promise<{ cursor: Cursor; count: number }> {
  let cursor = input.cursor;
  let count = 0;
  if (input.budget.remaining <= 0) return { cursor, count };
  if (cursor.child) {
    const source = await db.get(cursor.path);
    if (source) {
      const result = await drain(source, cursor.child, input.budget, input.dependents, input.visit);
      count += result.visited;
      if (!result.done) return { cursor: { ...cursor, child: result.last }, count };
      if (input.onSource) await input.onSource(source);
    }
    cursor = { ...cursor, child: null };
  }
  if (input.budget.remaining <= 0) return { cursor, count };
  const page = await db.query(ascending(input.scan, 'updatedAt', cursor, input.limit));
  for (const source of page) {
    if (input.budget.remaining <= 0) break;
    const at = cursorAt(source, 'updatedAt');
    if (!at) continue;
    const result = await drain(source, null, input.budget, input.dependents, input.visit);
    count += result.visited;
    if (!result.done) return { cursor: { ...at, child: result.last }, count };
    if (input.onSource) await input.onSource(source);
    cursor = at;
  }
  return { cursor, count };
}

/** A member's calendar bookmarks (by id), then their registrations (by path). */
async function preferenceDependents(
  db: NotificationDb,
  source: StoredDoc,
  after: string | null,
  limit: number,
): Promise<StoredDoc[]> {
  const uid = source.path.split('/')[1] ?? '';
  if (!uid) return [];
  const rows: StoredDoc[] = [];
  if (!after || after.startsWith('users/')) {
    const saved = await db.query({
      collection: `users/${uid}/savedItems`,
      filters: [{ field: 'type', op: '==', value: 'calendar' }],
      orderBy: { field: '__name__', direction: 'asc' },
      limit,
      ...(after ? { startAfter: idOf(after) } : {}),
    });
    rows.push(...saved);
    if (rows.length >= limit) return rows;
  }
  const registrationAfter = after && !after.startsWith('users/') ? after : null;
  const registrations = await db.query({
    collection: 'registrations',
    group: true,
    filters: [{ field: 'uid', op: '==', value: uid }],
    orderBy: { field: '__name__', direction: 'asc' },
    limit: limit - rows.length,
    ...(registrationAfter ? { startAfter: registrationAfter } : {}),
  });
  rows.push(...registrations);
  return rows;
}

/** Reconcile one volunteer registration. Exported for the change and repair passes. */
export async function reconcileRegistration(db: NotificationDb, row: StoredDoc, now: Date): Promise<void> {
  if (!row.path.startsWith('volunteerOpportunities/')) return;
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

  await reconcileHoursReport(db, {
    uid,
    opportunityId,
    eligible:
      row.data.status === 'confirmed' &&
      Boolean(opportunityData) &&
      opportunityData?.demonstration !== true &&
      !blocked &&
      ['open', 'filled', 'completed'].includes(String(opportunityData?.status)) &&
      allows(prefs, 'volunteerHoursReporting'),
    startDate: str(opportunityData?.startDate),
    startTime: str(opportunityData?.startTime),
    timeKnown: opportunityData?.timeKnown === true,
    title,
  }, now);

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

  const offsets = allows(prefs, 'volunteerCommitments') ? (prefs.categories.volunteerCommitments.offsets ?? []) : [];
  let previous: number | null = null;
  if (offsets.length === 0) {
    await cancelReminderOffsets(db, uid, reminderType, opportunityId, null, now);
  } else {
    previous = await syncOffsets(db, uid, reminderType, 'volunteer', opportunityId, null, offsets, start, title, volunteerHref(opportunityId), now);
  }
  if (
    previous != null &&
    Math.abs(previous - start.getTime()) >= START_MOVE_MS &&
    allows(prefs, 'materialScheduleChanges')
  ) {
    await upsertPending(db, scheduleDraft(uid, 'volunteer', opportunityId, null, start, title, volunteerHref(opportunityId), now), now);
  }
}

/**
 * The one optional note after an organizer records that a member attended. Attendance can only be
 * recorded once a date has started, so dates still ahead cost no extra read. The row id has no offset
 * or start, and a done row of this type stays done (see `upsertPending`), so a member gets it at most
 * once per date, even if attendance is changed and changed back.
 */
async function reconcileHoursReport(
  db: NotificationDb,
  input: {
    uid: string;
    opportunityId: string;
    eligible: boolean;
    startDate: string | null;
    startTime: string | null;
    timeKnown: boolean;
    title: string;
  },
  now: Date,
): Promise<void> {
  const id = reminderWorkDocumentId({ uid: input.uid, type: 'volunteer_hours_report', sourceId: input.opportunityId });
  const start = input.startDate ? eventStartUtc(input.startDate, input.startTime, input.timeKnown) : null;
  if (!start || start.getTime() > now.getTime()) {
    await cancelOpen(db, id, now);
    return;
  }
  const attendance = input.eligible
    ? await db.get(`volunteerOpportunities/${input.opportunityId}/attendance/${input.uid}`)
    : null;
  const recordedAt = toDate(attendance?.data.updatedAt);
  if (
    attendance?.data.status !== 'attended' ||
    !recordedAt ||
    now.getTime() - recordedAt.getTime() > HOURS_REPORT_WINDOW_MS
  ) {
    await cancelOpen(db, id, now);
    return;
  }
  await upsertPending(db, {
    uid: input.uid,
    type: 'volunteer_hours_report',
    sourceType: 'volunteer',
    sourceId: input.opportunityId,
    occurrenceId: null,
    offset: null,
    dueAt: now,
    eventStartAt: null,
    titleHint: input.title,
    href: hoursReportHref(input.opportunityId),
  }, now);
}

/** A changed attendance record re-reconciles its registration, which owns the hours-report row. */
async function reconcileAttendance(db: NotificationDb, row: StoredDoc, now: Date): Promise<void> {
  const parts = row.path.split('/');
  if (parts[0] !== 'volunteerOpportunities' || parts[2] !== 'attendance' || !parts[1] || !parts[3]) return;
  const registration = await db.get(`volunteerOpportunities/${parts[1]}/registrations/${parts[3]}`);
  if (registration) {
    await reconcileRegistration(db, registration, now);
    return;
  }
  await cancelOpen(db, reminderWorkDocumentId({ uid: parts[3], type: 'volunteer_hours_report', sourceId: parts[1] }), now);
}

/** Reconcile one calendar bookmark. Exported for the change and repair passes. */
export async function reconcileSavedItem(db: NotificationDb, row: StoredDoc, now: Date): Promise<void> {
  if (!row.path.includes('/savedItems/') || row.data.type !== 'calendar') return;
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
  const offsets = allows(prefs, 'savedCalendarEvents') ? (prefs.categories.savedCalendarEvents.offsets ?? []) : [];
  const href = eventHref(sourceId, occurrenceId ?? date);
  let previous: number | null = null;
  if (offsets.length === 0) {
    await cancelReminderOffsets(db, uid, reminderType, sourceId, occurrenceId, now);
  } else {
    previous = await syncOffsets(db, uid, reminderType, 'calendar', sourceId, occurrenceId, offsets, start, title, href, now);
  }
  // A series bookmark rolling to its next date is not a schedule change.
  const sameOccurrence = Boolean(occurrenceId) || (previous != null && sameEasternDate(previous, start));
  if (
    previous != null &&
    sameOccurrence &&
    Math.abs(previous - start.getTime()) >= START_MOVE_MS &&
    allows(prefs, 'materialScheduleChanges')
  ) {
    await upsertPending(db, scheduleDraft(uid, 'calendar', sourceId, occurrenceId, start, title, href, now), now);
  }
}

function sameEasternDate(previousMs: number, start: Date): boolean {
  const day = (instant: Date) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
  return day(new Date(previousMs)) === day(start);
}

/**
 * Bring the per-offset rows in line with the member's offsets. Returns the start
 * stored on the first selected offset row before this call, which is how a moved
 * start is detected without a second round of reads.
 */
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
): Promise<number | null> {
  const wanted = new Set(offsets);
  let previous: number | null = null;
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
    const result = await upsertPending(db, {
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
    previous ??= result.previousStartMs;
  }
  return previous;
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
 * Pages by publishAt then document id and filters the publish window in code. A
 * full page keeps the cursor so later ticks reach announcements beyond the first
 * batch. A short page clears it: the pinned set is small, and an announcement that
 * is pinned later or scheduled ahead must still be found. Creation is a transaction
 * so two ticks cannot both create (and reset) the same dispatch row.
 */
async function enqueueAnnouncements(
  db: NotificationDb,
  control: EffectiveControl,
  cursor: Cursor | null,
  now: Date,
): Promise<{ enqueued: number; cursor: Cursor | null }> {
  // Index: announcements, pinned ASC + publishAt ASC (implicit __name__ ASC).
  const page = await db.query(
    ascending(
      { collection: 'announcements', filters: [{ field: 'pinned', op: '==', value: true }] },
      'publishAt',
      cursor,
      control.maxReconcileBatch,
    ),
  );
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
    const title = publicTitle(row.data.title);
    const summary = publicTitle(row.data.summary);
    const suppressed = blockedCopy(title, summary);
    const created = await db.runTransaction(async (tx) => {
      if (await tx.get(path)) return false;
      tx.set(path, {
        announcementId: row.id,
        title,
        body: summary || 'A pinned announcement was published.',
        href: announcementHref(row.id),
        publishAt: toDate(row.data.publishAt) ?? now,
        status: suppressed ? 'suppressed' : 'paging',
        cursor: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        claimGeneration: 0,
        updatedAt: now,
      });
      return true;
    });
    if (created) enqueued += 1;
  }
  const last = page[page.length - 1];
  const next = page.length < control.maxReconcileBatch || !last ? null : cursorAt(last, 'publishAt');
  return { enqueued, cursor: next };
}
