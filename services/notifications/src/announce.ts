import { blockedCopy } from './copy.js';
import type { NotificationDb } from './db.js';
import { deliverPrepared } from './deliver.js';
import type { FcmAdapter } from './fcm.js';
import type { EffectiveControl } from './firestore.js';
import { visiblePinnedAnnouncement } from './reconcile.js';
import { isInsideQuietHours, nextQuietHoursEnd } from './shared/quiet-hours.js';
import { reminderWorkDocumentId } from './shared/types.js';
import { toDate } from './time.js';
import { allows, loadPrefs, upsertPending } from './work.js';

export type FanoutStats = {
  usersPaged: number;
  delivered: number;
  dryRunRecorded: number;
  suppressed: number;
  deferred: number;
  failed: number;
  duplicates: number;
  cancelled: number;
};

export function emptyFanout(): FanoutStats {
  return {
    usersPaged: 0,
    delivered: 0,
    dryRunRecorded: 0,
    suppressed: 0,
    deferred: 0,
    failed: 0,
    duplicates: 0,
    cancelled: 0,
  };
}

/**
 * Important announcements are not delivered by scanning every user on every tick.
 *
 * Reconcile writes one `announcementDispatch/{announcementId}` row (status paging,
 * cursor null) when a pinned announcement is publicly visible. Each tick picks a
 * single paging row and reads at most `maxReconcileBatch` user profile documents,
 * ordered by document id, starting after that row's cursor. The cursor is the
 * watermark for that announcement. When the page is short, the dispatch is marked
 * done and is never walked again.
 *
 * Users inside quiet hours do not block the cursor. They get one
 * `important_announcement` reminderWork row due at the quiet-hours end, which the
 * normal claim path delivers later. Inbox and push still honor preferences.
 * `notificationOps/control.announcementWatermarkMs` records the newest publish
 * time only after every currently visible pinned announcement has a dispatch row.
 */
export async function pageAnnouncementFanout(
  db: NotificationDb,
  fcm: FcmAdapter,
  control: EffectiveControl,
  now: Date,
): Promise<FanoutStats> {
  const stats = emptyFanout();
  const paging = await db.query({
    collection: 'announcementDispatch',
    filters: [{ field: 'status', op: '==', value: 'paging' }],
    limit: 1,
  });
  const dispatch = paging[0];
  if (!dispatch) return stats;

  const announcementId = typeof dispatch.data.announcementId === 'string' ? dispatch.data.announcementId : dispatch.id;
  const announcement = await db.get(`announcements/${announcementId}`);
  if (!announcement || !visiblePinnedAnnouncement(announcement.data, now)) {
    await db.update(dispatch.path, { status: 'done', updatedAt: now });
    return stats;
  }
  const title = typeof dispatch.data.title === 'string' ? dispatch.data.title : '';
  const body = typeof dispatch.data.body === 'string' ? dispatch.data.body : '';
  if (blockedCopy(title, body, typeof announcement.data.title === 'string' ? announcement.data.title : '')) {
    await db.update(dispatch.path, { status: 'suppressed', updatedAt: now });
    stats.suppressed += 1;
    return stats;
  }

  const cursor = typeof dispatch.data.cursor === 'string' ? dispatch.data.cursor : null;
  const users = await db.query({
    collection: 'users',
    orderBy: { field: '__name__', direction: 'asc' },
    limit: control.maxReconcileBatch,
    ...(cursor ? { startAfter: cursor } : {}),
  });

  let advanced = cursor;
  let completed = 0;
  for (const user of users) {
    try {
      const outcome = await notifyUser(db, fcm, {
        uid: user.id,
        announcementId,
        title,
        body,
        href: typeof dispatch.data.href === 'string' ? dispatch.data.href : null,
        publishAt: toDate(dispatch.data.publishAt) ?? toDate(announcement.data.publishAt) ?? now,
        now,
        dryRun: control.dryRun,
      });
      tally(stats, outcome);
      advanced = user.id;
      completed += 1;
    } catch {
      stats.failed += 1;
      break;
    }
  }
  stats.usersPaged = completed;
  const finished = completed === users.length && users.length < control.maxReconcileBatch;
  await db.update(dispatch.path, {
    cursor: advanced,
    status: finished ? 'done' : 'paging',
    updatedAt: now,
  });
  return stats;
}

function tally(stats: FanoutStats, outcome: 'delivered' | 'dry_run' | 'suppressed' | 'duplicate' | 'deferred' | 'failed' | 'cancelled'): void {
  if (outcome === 'delivered') stats.delivered += 1;
  else if (outcome === 'dry_run') stats.dryRunRecorded += 1;
  else if (outcome === 'suppressed') stats.suppressed += 1;
  else if (outcome === 'deferred') stats.deferred += 1;
  else if (outcome === 'failed') stats.failed += 1;
  else if (outcome === 'duplicate') stats.duplicates += 1;
  else stats.cancelled += 1;
}

async function notifyUser(
  db: NotificationDb,
  fcm: FcmAdapter,
  input: {
    uid: string;
    announcementId: string;
    title: string;
    body: string;
    href: string | null;
    publishAt: Date;
    now: Date;
    dryRun: boolean;
  },
): Promise<'delivered' | 'dry_run' | 'suppressed' | 'duplicate' | 'deferred' | 'failed' | 'cancelled'> {
  const prefs = await loadPrefs(db, input.uid);
  if (!allows(prefs, 'importantAnnouncements')) return 'cancelled';
  const deliveryKey = reminderWorkDocumentId({
    uid: input.uid,
    type: 'important_announcement',
    sourceId: input.announcementId,
  });
  if (isInsideQuietHours(prefs.quietHours, input.now, prefs.timezone)) {
    await upsertPending(db, {
      uid: input.uid,
      type: 'important_announcement',
      sourceType: 'announcement',
      sourceId: input.announcementId,
      occurrenceId: null,
      offset: null,
      dueAt: nextQuietHoursEnd(prefs.quietHours, input.now, prefs.timezone),
      eventStartAt: input.publishAt,
      titleHint: input.title,
      href: input.href,
    }, input.now);
    return 'deferred';
  }
  const result = await deliverPrepared({
    db,
    fcm,
    now: input.now,
    dryRun: input.dryRun,
    pushOptIn: prefs.pushOptIn,
    notice: {
      uid: input.uid,
      type: 'important_announcement',
      title: input.title || 'Announcement',
      body: input.body || 'A pinned announcement was published.',
      href: input.href,
      sourceType: 'announcement',
      sourceId: input.announcementId,
      occurrenceId: null,
      deliveryKey,
      workId: null,
    },
  });
  if (result.retry) {
    await upsertPending(db, {
      uid: input.uid,
      type: 'important_announcement',
      sourceType: 'announcement',
      sourceId: input.announcementId,
      occurrenceId: null,
      offset: null,
      dueAt: new Date(input.now.getTime() + 60_000),
      eventStartAt: input.publishAt,
      titleHint: input.title,
      href: input.href,
    }, input.now);
  }
  return result.outcome;
}
