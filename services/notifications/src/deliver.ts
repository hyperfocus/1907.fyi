import {
  blockedCopy,
  cancellationCopy,
  calendarReviewHref,
  draftReviewCopy,
  eventHref,
  hoursReportCopy,
  hoursReportHref,
  publicTitle,
  reminderCopy,
  scheduleChangeCopy,
  volunteerHref,
  volunteerReviewHref,
  announcementHref,
  calendarSavedItemId,
} from './copy.js';
import type { NotificationDb } from './db.js';
import type { FcmAdapter } from './fcm.js';
import { errorCode, isInvalidTokenError } from './fcm.js';
import { finishWork, releaseForRetry } from './lease.js';
import { eventStartUtc, occurrenceDateForReminder } from './schedule.js';
import { isInsideQuietHours, nextQuietHoursEnd } from './shared/quiet-hours.js';
import {
  categoryForType,
  deliveryDocumentId,
  isNotificationType,
  isReminderOffset,
  reminderOffsetMinutes,
  sanitizeNotificationHref,
  type NotificationType,
  type ReminderOffset,
} from './shared/types.js';
import { clampText, toDate } from './time.js';
import { allows, loadPrefs } from './work.js';
import { loadRole, roleCanReview } from './roles.js';

const MAX_PUSH_ATTEMPTS = 3;

export type DeliveryOutcome =
  | 'delivered'
  | 'dry_run'
  | 'suppressed'
  | 'duplicate'
  | 'deferred'
  | 'rescheduled'
  | 'failed'
  | 'cancelled';

/**
 * Reminders and schedule-change notices are deduped per occurrence. The key carries
 * the start minute (`…_20260615T1530Z`), so a send for one start never blocks the
 * notice for a later, legitimately different start. Other types key on the work id.
 */
export function occurrenceDeliveryKey(workId: string, type: NotificationType, start: Date | null): string {
  if (!start || (type !== 'volunteer_reminder' && type !== 'event_reminder' && type !== 'schedule_change')) return workId;
  const stamp = start.toISOString().replace(/[-:]/g, '').slice(0, 13);
  return `${workId}_${stamp}Z`;
}

function reminderDue(start: Date, offset: ReminderOffset): Date {
  return new Date(start.getTime() - reminderOffsetMinutes(offset) * 60_000);
}

export type DeliveryLease = { owner: string; seconds: number };

type Notice = {
  uid: string;
  type: NotificationType;
  title: string;
  body: string;
  href: string | null;
  sourceType: 'calendar' | 'volunteer' | 'announcement';
  sourceId: string;
  occurrenceId: string | null;
  deliveryKey: string;
  workId: string | null;
};

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Deliver one claimed reminderWork row. With `dryRun` set, delivery rows go to
 * `notificationDryRuns` and FCM is skipped, but the work row still moves through
 * the live state machine, so `db` must be the dry-run overlay from `openDryRun`.
 */
export async function processClaimedWork(input: {
  db: NotificationDb;
  fcm: FcmAdapter;
  now: Date;
  dryRun: boolean;
  path: string;
  generation: number;
  leaseOwner: string;
  leaseSeconds: number;
}): Promise<DeliveryOutcome> {
  const snap = await input.db.get(input.path);
  if (!snap || snap.data.status !== 'claimed' || snap.data.claimGeneration !== input.generation) return 'cancelled';
  const data = snap.data;
  const uid = str(data.uid);
  const type = isNotificationType(data.type) ? data.type : null;
  const sourceId = str(data.sourceId);
  const lease: DeliveryLease = { owner: input.leaseOwner, seconds: input.leaseSeconds };
  if (!uid || !type || !sourceId) {
    await finishWork(input.db, input.path, input.generation, input.now, { status: 'cancelled' });
    return 'cancelled';
  }
  const occurrenceId = str(data.occurrenceId);
  const sourceType =
    data.sourceType === 'calendar' || data.sourceType === 'volunteer' || data.sourceType === 'announcement'
      ? data.sourceType
      : 'volunteer';
  const prefs = await loadPrefs(input.db, uid);
  const category = categoryForType(type);
  if (!allows(prefs, category)) {
    await finishWork(input.db, input.path, input.generation, input.now, { status: 'cancelled' });
    return 'cancelled';
  }
  const reminder = type === 'volunteer_reminder' || type === 'event_reminder';
  let offset: ReminderOffset | null = null;
  if (reminder) {
    const selected = prefs.categories[category].offsets ?? [];
    if (!isReminderOffset(data.offset) || !selected.includes(data.offset)) {
      await finishWork(input.db, input.path, input.generation, input.now, { status: 'cancelled' });
      return 'cancelled';
    }
    offset = data.offset;
  }

  const live = await liveNotice(input.db, {
    uid,
    type,
    sourceType,
    sourceId,
    occurrenceId,
    now: input.now,
    deliveryKey: snap.id,
    workId: snap.id,
  });
  if (live.action === 'cancel') {
    await finishWork(input.db, input.path, input.generation, input.now, { status: 'cancelled' });
    return 'cancelled';
  }

  // The source may have moved since this row was scheduled. Never send a reminder
  // before its offset from the current start; put it back for the right time instead.
  const start = live.start;
  const startPatch = start ? { eventStartAt: start } : {};
  if (offset && start) {
    const due = reminderDue(start, offset);
    if (due.getTime() > input.now.getTime()) {
      await finishWork(input.db, input.path, input.generation, input.now, { status: 'pending', dueAt: due, eventStartAt: start });
      return 'rescheduled';
    }
  }
  const notice = { ...live.notice, deliveryKey: occurrenceDeliveryKey(snap.id, type, start) };

  if (live.action === 'suppress') {
    await recordTerminal(input.db, notice, input.now, 'suppressed', 'election_policy', input.dryRun);
    await finishWork(input.db, input.path, input.generation, input.now, { status: 'done', ...startPatch });
    return 'suppressed';
  }

  if (isInsideQuietHours(prefs.quietHours, input.now, prefs.timezone)) {
    const quietUntil = nextQuietHoursEnd(prefs.quietHours, input.now, prefs.timezone);
    await finishWork(input.db, input.path, input.generation, input.now, { status: 'pending', dueAt: quietUntil, ...startPatch });
    return 'deferred';
  }

  const sent = await sendNotice(input.db, input.fcm, notice, input.now, input.dryRun, prefs.pushOptIn, lease);
  if (sent.retry) {
    await releaseForRetry(input.db, input.path, input.generation, input.now);
    return 'failed';
  }
  await finishWork(input.db, input.path, input.generation, input.now, { status: 'done', ...startPatch });
  return sent.outcome;
}

/**
 * Direct delivery for announcement fanout. Quiet hours are handled by the caller,
 * which writes reminder work instead of sending.
 */
export async function deliverPrepared(input: {
  db: NotificationDb;
  fcm: FcmAdapter;
  now: Date;
  dryRun: boolean;
  notice: Notice;
  pushOptIn: boolean;
  lease: DeliveryLease;
}): Promise<{ outcome: Exclude<DeliveryOutcome, 'rescheduled'>; retry: boolean }> {
  if (blockedCopy(input.notice.title, input.notice.body)) {
    await recordTerminal(input.db, input.notice, input.now, 'suppressed', 'election_policy', input.dryRun);
    return { outcome: 'suppressed', retry: false };
  }
  const sent = await sendNotice(
    input.db,
    input.fcm,
    input.notice,
    input.now,
    input.dryRun,
    input.pushOptIn,
    input.lease,
  );
  return { outcome: sent.retry ? 'failed' : sent.outcome, retry: sent.retry };
}

async function sendNotice(
  db: NotificationDb,
  fcm: FcmAdapter,
  notice: Notice,
  now: Date,
  dryRun: boolean,
  pushOptIn: boolean,
  lease: DeliveryLease,
): Promise<{ outcome: 'delivered' | 'dry_run' | 'duplicate'; retry: boolean }> {
  const inbox = await commitInbox(db, notice, now, dryRun);
  if (!pushOptIn) {
    return { outcome: inbox, retry: false };
  }
  const retry = await sendPushes(db, fcm, notice, now, dryRun, lease);
  return { outcome: inbox, retry };
}

async function commitInbox(
  db: NotificationDb,
  notice: Notice,
  now: Date,
  dryRun: boolean,
): Promise<'delivered' | 'dry_run' | 'duplicate'> {
  const deliveryId = deliveryDocumentId(notice.deliveryKey, 'inbox');
  const deliveryPath = `notificationDeliveries/${deliveryId}`;
  const dryPath = `notificationDryRuns/${deliveryId}`;
  const inboxPath = `users/${notice.uid}/notifications/${deliveryId}`;
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(deliveryPath);
    const status = existing?.data.status;
    if (status === 'sent' || status === 'suppressed') return 'duplicate';
    if (dryRun) {
      tx.set(dryPath, deliveryRow(notice, 'inbox', 'dry_run', null, now, 1, null));
      return 'dry_run';
    }
    const inbox = await tx.get(inboxPath);
    if (!inbox) {
      tx.set(inboxPath, {
        type: notice.type,
        category: categoryForType(notice.type),
        title: notice.title,
        body: notice.body,
        href: notice.href,
        sourceType: notice.sourceType,
        sourceId: notice.sourceId,
        occurrenceId: notice.occurrenceId,
        createdAt: now,
        readAt: null,
        dismissedAt: null,
        deliveryKey: notice.deliveryKey,
      });
    }
    tx.set(deliveryPath, deliveryRow(notice, 'inbox', 'sent', null, now, 1, null));
    return 'delivered';
  });
}

async function sendPushes(
  db: NotificationDb,
  fcm: FcmAdapter,
  notice: Notice,
  now: Date,
  dryRun: boolean,
  lease: DeliveryLease,
): Promise<boolean> {
  const devices = await db.query({
    collection: `users/${notice.uid}/notificationDevices`,
    filters: [{ field: 'enabled', op: '==', value: true }],
    limit: 10,
  });
  let retry = false;
  for (const device of devices) {
    const token = str(device.data.token);
    const deliveryAuth = str(device.data.deliveryAuth);
    // Skip devices that cannot be recipient-bound on the client.
    if (!token || !deliveryAuth || device.data.enabled !== true) continue;
    const deliveryId = deliveryDocumentId(notice.deliveryKey, 'push', device.id);
    const deliveryPath = `notificationDeliveries/${deliveryId}`;
    if (dryRun) {
      const existing = await db.get(deliveryPath);
      const status = existing?.data.status;
      if (status === 'sent' || status === 'suppressed') continue;
      await db.set(
        `notificationDryRuns/${deliveryId}`,
        deliveryRow(notice, 'push', 'dry_run', device.id, now, 1, null),
      );
      continue;
    }
    const claim = await claimPush(db, deliveryPath, notice, device.id, now, lease);
    if (claim.action === 'skip') continue;
    if (claim.action === 'busy') {
      retry = true;
      continue;
    }
    const held = { owner: lease.owner, attempts: claim.attempts };
    try {
      await fcm.send({
        token,
        title: notice.title,
        body: notice.body,
        href: notice.href,
        deliveryAuth,
      });
      await completePush(db, deliveryPath, notice, device.id, now, held, 'sent', null);
    } catch (error) {
      const code = errorCode(error);
      if (isInvalidTokenError(error)) {
        await db.delete(device.path);
        await completePush(db, deliveryPath, notice, device.id, now, held, 'failed', code);
        continue;
      }
      const recorded = await completePush(db, deliveryPath, notice, device.id, now, held, 'failed', code);
      if (recorded && claim.attempts < MAX_PUSH_ATTEMPTS) retry = true;
    }
  }
  return retry;
}

type PushClaim = { action: 'send'; attempts: number } | { action: 'skip' } | { action: 'busy' };
type HeldPush = { owner: string; attempts: number };

/** Claim a push row before FCM. A live lease held by anyone blocks a second send. */
async function claimPush(
  db: NotificationDb,
  path: string,
  notice: Notice,
  deviceId: string,
  now: Date,
  lease: DeliveryLease,
): Promise<PushClaim> {
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(path);
    const status = existing?.data.status;
    if (status === 'sent' || status === 'suppressed') return { action: 'skip' };
    if (status === 'claimed') {
      const expires = toDate(existing?.data.leaseExpiresAt);
      if (expires && expires.getTime() > now.getTime()) return { action: 'busy' };
    }
    const prior = typeof existing?.data.attemptCount === 'number' ? existing.data.attemptCount : 0;
    if (prior >= MAX_PUSH_ATTEMPTS && (status === 'failed' || status === 'claimed')) return { action: 'skip' };
    const attempts = prior + 1;
    tx.set(path, {
      ...deliveryRow(notice, 'push', 'claimed', deviceId, now, attempts, null),
      leaseOwner: lease.owner,
      leaseExpiresAt: new Date(now.getTime() + lease.seconds * 1000),
    });
    return { action: 'send', attempts };
  });
}

/**
 * Record the FCM result only while this worker still holds the claim it sent under:
 * same lease owner and same attempt. After a lease expires another worker may have
 * reclaimed the row (attempt + 1); a late result from the first worker must not
 * overwrite that claim or its outcome.
 */
async function completePush(
  db: NotificationDb,
  path: string,
  notice: Notice,
  deviceId: string,
  now: Date,
  held: HeldPush,
  status: 'sent' | 'failed',
  lastError: string | null,
): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(path);
    if (
      existing?.data.status !== 'claimed' ||
      existing.data.leaseOwner !== held.owner ||
      existing.data.attemptCount !== held.attempts
    ) {
      return false;
    }
    tx.set(path, {
      ...deliveryRow(notice, 'push', status, deviceId, now, held.attempts, lastError),
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    return true;
  });
}

async function recordTerminal(
  db: NotificationDb,
  notice: Notice,
  now: Date,
  status: 'suppressed',
  reason: string,
  dryRun: boolean,
): Promise<void> {
  const deliveryId = deliveryDocumentId(notice.deliveryKey, 'inbox');
  const path = `${dryRun ? 'notificationDryRuns' : 'notificationDeliveries'}/${deliveryId}`;
  await db.runTransaction(async (tx) => {
    if (!dryRun) {
      const existing = await tx.get(path);
      const current = existing?.data.status;
      if (current === 'sent' || current === 'suppressed') return;
    }
    tx.set(path, deliveryRow(notice, 'inbox', status, null, now, 1, reason));
  });
}

function deliveryRow(
  notice: Notice,
  channel: 'inbox' | 'push',
  status: 'sent' | 'failed' | 'suppressed' | 'dry_run' | 'claimed',
  deviceId: string | null,
  now: Date,
  attemptCount: number,
  lastError: string | null,
): Record<string, unknown> {
  const completed = status === 'sent' || status === 'suppressed' || status === 'dry_run';
  return {
    uid: notice.uid,
    workId: notice.workId,
    deliveryKey: notice.deliveryKey,
    channel,
    status,
    attemptCount,
    lastError,
    deviceId,
    createdAt: now,
    completedAt: completed ? now : null,
  };
}

/** `start` is the current start of the occurrence for reminders and schedule changes, otherwise null. */
type Live =
  | { action: 'send'; notice: Notice; start: Date | null }
  | { action: 'cancel' }
  | { action: 'suppress'; notice: Notice; start: Date | null };

async function liveNotice(
  db: NotificationDb,
  input: {
    uid: string;
    type: NotificationType;
    sourceType: Notice['sourceType'];
    sourceId: string;
    occurrenceId: string | null;
    now: Date;
    deliveryKey: string;
    workId: string;
  },
): Promise<Live> {
  const base = {
    uid: input.uid,
    type: input.type,
    sourceId: input.sourceId,
    occurrenceId: input.occurrenceId,
    deliveryKey: input.deliveryKey,
    workId: input.workId,
    href: null as string | null,
    title: '',
    body: '',
    sourceType: 'volunteer' as Notice['sourceType'],
  };

  if (input.type === 'calendar_draft_review') {
    return liveCalendarDraft(db, input, base);
  }
  if (input.type === 'volunteer_draft_review') {
    return liveVolunteerDraft(db, input, base);
  }

  if (input.type === 'important_announcement') {
    const doc = await db.get(`announcements/${input.sourceId}`);
    if (!doc || doc.data.pinned !== true || doc.data.status !== 'published') return { action: 'cancel' };
    const publishAt = toDate(doc.data.publishAt);
    const expiresAt = toDate(doc.data.expiresAt);
    if (!publishAt || !expiresAt || publishAt.getTime() > input.now.getTime() || expiresAt.getTime() <= input.now.getTime()) {
      return { action: 'cancel' };
    }
    const title = publicTitle(doc.data.title) || 'Announcement';
    const body = publicTitle(doc.data.summary) || 'A pinned announcement was published.';
    const notice: Notice = {
      ...base,
      sourceType: 'announcement',
      title,
      body,
      href: announcementHref(input.sourceId),
    };
    if (blockedCopy(title, body)) return { action: 'suppress', notice, start: null };
    return { action: 'send', notice, start: null };
  }

  if (
    input.sourceType === 'volunteer' ||
    input.type === 'volunteer_reminder' ||
    input.type === 'volunteer_cancellation' ||
    input.type === 'volunteer_hours_report'
  ) {
    return liveVolunteer(db, input, base);
  }
  return liveEvent(db, input, base);
}

async function liveCalendarDraft(
  db: NotificationDb,
  input: { uid: string; sourceId: string },
  base: Notice,
): Promise<Live> {
  const role = await loadRole(db, input.uid);
  if (!roleCanReview(role, 'calendar')) return { action: 'cancel' };
  const event = await db.get(`calendarEvents/${input.sourceId}`);
  if (!event || event.data.demonstration === true || event.data.status !== 'draft') return { action: 'cancel' };
  const title = publicTitle(event.data.title) || 'Calendar draft';
  const copy = draftReviewCopy('calendar', title);
  const notice: Notice = {
    ...base,
    sourceType: 'calendar',
    title: copy.title,
    body: copy.body,
    href: calendarReviewHref(input.sourceId),
  };
  if (blockedCopy(title, str(event.data.description), copy.body)) return { action: 'suppress', notice, start: null };
  return { action: 'send', notice, start: null };
}

async function liveVolunteerDraft(
  db: NotificationDb,
  input: { uid: string; sourceId: string },
  base: Notice,
): Promise<Live> {
  const role = await loadRole(db, input.uid);
  if (!roleCanReview(role, 'volunteer')) return { action: 'cancel' };
  const opportunity = await db.get(`volunteerOpportunities/${input.sourceId}`);
  if (!opportunity || opportunity.data.demonstration === true || opportunity.data.status !== 'draft') {
    return { action: 'cancel' };
  }
  const title = publicTitle(opportunity.data.title) || 'Volunteer draft';
  const copy = draftReviewCopy('volunteer', title);
  const notice: Notice = {
    ...base,
    sourceType: 'volunteer',
    title: copy.title,
    body: copy.body,
    href: volunteerReviewHref(input.sourceId),
  };
  if (blockedCopy(title, str(opportunity.data.description), copy.body)) return { action: 'suppress', notice, start: null };
  return { action: 'send', notice, start: null };
}

async function liveVolunteer(
  db: NotificationDb,
  input: { uid: string; type: NotificationType; sourceId: string; occurrenceId: string | null; now: Date },
  base: Notice,
): Promise<Live> {
  const opportunity = await db.get(`volunteerOpportunities/${input.sourceId}`);
  const registration = await db.get(`volunteerOpportunities/${input.sourceId}/registrations/${input.uid}`);
  if (!opportunity || opportunity.data.demonstration === true) return { action: 'cancel' };
  // Every volunteer notice, including a cancellation, is only for a member who is still confirmed.
  if (registration?.data.status !== 'confirmed') return { action: 'cancel' };
  const title = publicTitle(opportunity.data.title) || 'Volunteer opportunity';
  const noticeText = publicTitle(opportunity.data.cancellationNotice);
  const href = volunteerHref(input.sourceId);
  if (input.type === 'volunteer_cancellation') {
    if (opportunity.data.status !== 'cancelled') return { action: 'cancel' };
    const copy = cancellationCopy('volunteer', title, noticeText);
    const notice = { ...base, sourceType: 'volunteer' as const, title: copy.title, body: copy.body, href };
    if (blockedCopy(title, noticeText, copy.body)) return { action: 'suppress', notice, start: null };
    return { action: 'send', notice, start: null };
  }
  if (input.type === 'volunteer_hours_report') {
    // Rechecked at send time: still attended, still confirmed, and the date was not cancelled.
    const status = opportunity.data.status;
    if (status !== 'open' && status !== 'filled' && status !== 'completed') return { action: 'cancel' };
    const attendance = await db.get(`volunteerOpportunities/${input.sourceId}/attendance/${input.uid}`);
    if (attendance?.data.status !== 'attended') return { action: 'cancel' };
    const copy = hoursReportCopy(title);
    const notice = { ...base, sourceType: 'volunteer' as const, title: copy.title, body: copy.body, href: hoursReportHref(input.sourceId) };
    if (blockedCopy(title, copy.body)) return { action: 'suppress', notice, start: null };
    return { action: 'send', notice, start: null };
  }
  if (opportunity.data.status !== 'open' && opportunity.data.status !== 'filled') return { action: 'cancel' };
  const timeKnown = opportunity.data.timeKnown === true;
  const start = eventStartUtc(str(opportunity.data.startDate) ?? '', str(opportunity.data.startTime), timeKnown);
  if (!start) return { action: 'cancel' };
  if (input.type === 'volunteer_reminder' && start.getTime() <= input.now.getTime()) return { action: 'cancel' };
  const copy =
    input.type === 'schedule_change'
      ? scheduleChangeCopy(title, start, timeKnown)
      : reminderCopy('volunteer', title, start, timeKnown);
  const notice = { ...base, sourceType: 'volunteer' as const, title: copy.title, body: copy.body, href };
  if (blockedCopy(title, noticeText, copy.body)) return { action: 'suppress', notice, start };
  return { action: 'send', notice, start };
}

async function liveEvent(
  db: NotificationDb,
  input: { uid: string; type: NotificationType; sourceId: string; occurrenceId: string | null; now: Date },
  base: Notice,
): Promise<Live> {
  const savedId = calendarSavedItemId(input.sourceId, input.occurrenceId);
  const saved = await db.get(`users/${input.uid}/savedItems/${savedId}`);
  const event = await db.get(`calendarEvents/${input.sourceId}`);
  if (!saved || !event || event.data.demonstration === true) return { action: 'cancel' };
  const title = publicTitle(event.data.title) || 'Saved event';
  const noticeText = publicTitle(event.data.cancellationNotice);
  const href = sanitizeNotificationHref(eventHref(input.sourceId, input.occurrenceId));
  if (input.type === 'event_cancellation') {
    if (event.data.status !== 'cancelled') return { action: 'cancel' };
    const copy = cancellationCopy('event', title, noticeText);
    const notice = { ...base, sourceType: 'calendar' as const, title: copy.title, body: copy.body, href };
    if (blockedCopy(title, noticeText, str(event.data.description), copy.body)) return { action: 'suppress', notice, start: null };
    return { action: 'send', notice, start: null };
  }
  if (event.data.status !== 'published') return { action: 'cancel' };
  const date = occurrenceDateForReminder(
    {
      startDate: str(event.data.startDate) ?? '',
      repeats: str(event.data.repeats),
      repeatUntil: str(event.data.repeatUntil),
      weekday: typeof event.data.weekday === 'number' ? event.data.weekday : null,
      ordinalWeek: typeof event.data.ordinalWeek === 'number' ? event.data.ordinalWeek : null,
      exceptionDates: Array.isArray(event.data.exceptionDates)
        ? event.data.exceptionDates.filter((item): item is string => typeof item === 'string')
        : [],
      occurrenceId: input.occurrenceId,
    },
    input.now,
  );
  const timeKnown = event.data.timeKnown === true;
  const start = date ? eventStartUtc(date, str(event.data.startTime), timeKnown) : null;
  if (!start) return { action: 'cancel' };
  if (input.type === 'event_reminder' && start.getTime() <= input.now.getTime()) return { action: 'cancel' };
  const copy =
    input.type === 'schedule_change' ? scheduleChangeCopy(title, start, timeKnown) : reminderCopy('event', title, start, timeKnown);
  const notice = { ...base, sourceType: 'calendar' as const, title: copy.title, body: clampText(copy.body, 320), href };
  if (blockedCopy(title, noticeText, str(event.data.description), copy.body)) return { action: 'suppress', notice, start };
  return { action: 'send', notice, start };
}
