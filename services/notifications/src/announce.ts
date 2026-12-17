import { blockedCopy } from './copy.js';
import type { NotificationDb } from './db.js';
import { deliverPrepared, type DeliveryLease } from './deliver.js';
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
 * progress mark for that announcement. When the page is short, the dispatch is marked
 * done and is never walked again. A tick claims the row with a lease first; a second
 * tick with a live lease skips it and cursor updates must match the claim generation.
 *
 * Dry-run fanout writes `dryRunCursor` and `dryRunStatus` only. It leaves `cursor`
 * and the live `status` unchanged so a later live tick can still deliver.
 *
 * Users inside quiet hours do not block the cursor. They get one
 * `important_announcement` reminderWork row due at the quiet-hours end, which the
 * normal claim path delivers later. Inbox and push still honor preferences.
 * `notificationOps/control.announcementEnqueueCursor` pages pinned announcements
 * into dispatch rows. It is not the per-announcement user cursor.
 */
export async function pageAnnouncementFanout(
  db: NotificationDb,
  fcm: FcmAdapter,
  control: EffectiveControl,
  now: Date,
  lease: DeliveryLease,
): Promise<FanoutStats> {
  const stats = emptyFanout();
  await recoverDispatchLeases(db, now, control.maxReconcileBatch);
  const paging = await db.query({
    collection: 'announcementDispatch',
    filters: [{ field: 'status', op: '==', value: 'paging' }],
    orderBy: { field: '__name__', direction: 'asc' },
    limit: control.maxReconcileBatch,
  });

  let claimedPath: string | null = null;
  let generation = 0;
  for (const candidate of paging) {
    if (control.dryRun && candidate.data.dryRunStatus === 'done') continue;
    const claim = await claimDispatch(db, candidate.path, lease.owner, now, lease.seconds);
    if (!claim.claimed) continue;
    claimedPath = candidate.path;
    generation = claim.generation;
    break;
  }
  if (!claimedPath) return stats;

  let settled = false;
  const settle = async (patch: Record<string, unknown>) => {
    settled = true;
    await finishDispatch(db, claimedPath as string, generation, now, patch);
  };

  try {
    const dispatch = await db.get(claimedPath);
    if (!dispatch || dispatch.data.status !== 'claimed' || dispatch.data.claimGeneration !== generation) {
      return stats;
    }
    const announcementId = typeof dispatch.data.announcementId === 'string' ? dispatch.data.announcementId : dispatch.id;
    const announcement = await db.get(`announcements/${announcementId}`);
    if (!announcement || !visiblePinnedAnnouncement(announcement.data, now)) {
      await settle(control.dryRun ? { status: 'paging', dryRunStatus: 'done' } : { status: 'done' });
      return stats;
    }
    const title = typeof dispatch.data.title === 'string' ? dispatch.data.title : '';
    const body = typeof dispatch.data.body === 'string' ? dispatch.data.body : '';
    if (blockedCopy(title, body, typeof announcement.data.title === 'string' ? announcement.data.title : '')) {
      await settle(control.dryRun ? { status: 'paging', dryRunStatus: 'suppressed' } : { status: 'suppressed' });
      stats.suppressed += 1;
      return stats;
    }

    const cursor = control.dryRun
      ? typeof dispatch.data.dryRunCursor === 'string'
        ? dispatch.data.dryRunCursor
        : null
      : typeof dispatch.data.cursor === 'string'
        ? dispatch.data.cursor
        : null;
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
          lease,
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
    if (control.dryRun) {
      await settle({
        status: 'paging',
        dryRunCursor: advanced,
        dryRunStatus: finished ? 'done' : 'paging',
      });
    } else {
      await settle({
        cursor: advanced,
        status: finished ? 'done' : 'paging',
      });
    }
    return stats;
  } finally {
    if (!settled) await finishDispatch(db, claimedPath, generation, now, { status: 'paging' });
  }
}

async function claimDispatch(
  db: NotificationDb,
  path: string,
  owner: string,
  now: Date,
  leaseSeconds: number,
): Promise<{ claimed: true; generation: number } | { claimed: false }> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(path);
    if (!snap) return { claimed: false };
    const status = snap.data.status;
    if (status === 'claimed') {
      const expires = toDate(snap.data.leaseExpiresAt);
      if (expires && expires.getTime() > now.getTime()) return { claimed: false };
    } else if (status !== 'paging') {
      return { claimed: false };
    }
    const generation = (typeof snap.data.claimGeneration === 'number' ? snap.data.claimGeneration : 0) + 1;
    tx.update(path, {
      status: 'claimed',
      leaseOwner: owner,
      leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000),
      claimGeneration: generation,
      updatedAt: now,
    });
    return { claimed: true, generation };
  });
}

async function finishDispatch(
  db: NotificationDb,
  path: string,
  generation: number,
  now: Date,
  patch: Record<string, unknown>,
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(path);
    if (!snap || snap.data.status !== 'claimed' || snap.data.claimGeneration !== generation) return;
    tx.update(path, {
      ...patch,
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
  });
}

/** Claimed dispatch rows whose lease expired go back to paging without moving the user cursor. */
async function recoverDispatchLeases(db: NotificationDb, now: Date, limit: number): Promise<void> {
  const rows = await db.query({
    collection: 'announcementDispatch',
    filters: [
      { field: 'status', op: '==', value: 'claimed' },
      { field: 'leaseExpiresAt', op: '<', value: now },
    ],
    limit,
  });
  for (const row of rows) {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(row.path);
      if (!snap || snap.data.status !== 'claimed') return;
      const expires = toDate(snap.data.leaseExpiresAt);
      if (!expires || expires.getTime() >= now.getTime()) return;
      tx.update(row.path, {
        status: 'paging',
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
    });
  }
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
    lease: DeliveryLease;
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
    lease: input.lease,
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
