import { pageAnnouncementFanout, type FanoutStats } from './announce.js';
import type { NotificationsConfig } from './config.js';
import type { NotificationDb } from './db.js';
import { processClaimedWork, type DeliveryOutcome } from './deliver.js';
import type { FcmAdapter } from './fcm.js';
import { mergeOpsFields, readOpsControl } from './firestore.js';
import { claimWork, recoverExpiredLeases, releaseForRetry } from './lease.js';
import { enqueueAnnouncements, reconcileRegistrations, reconcileSavedCalendar } from './reconcile.js';

export type TickSummary = {
  ok: true;
  killSwitch: boolean;
  dryRun: boolean;
  leasesRecovered: number;
  registrationsReconciled: number;
  savedItemsReconciled: number;
  announcementsEnqueued: number;
  announcementUsersPaged: number;
  claimed: number;
  delivered: number;
  deferred: number;
  suppressed: number;
  duplicates: number;
  failed: number;
  dryRunRecorded: number;
  cancelled: number;
};

export type TickDependencies = {
  db: NotificationDb;
  fcm: FcmAdapter;
  config: NotificationsConfig;
  now?: () => Date;
};

function blank(killSwitch: boolean, dryRun: boolean): TickSummary {
  return {
    ok: true,
    killSwitch,
    dryRun,
    leasesRecovered: 0,
    registrationsReconciled: 0,
    savedItemsReconciled: 0,
    announcementsEnqueued: 0,
    announcementUsersPaged: 0,
    claimed: 0,
    delivered: 0,
    deferred: 0,
    suppressed: 0,
    duplicates: 0,
    failed: 0,
    dryRunRecorded: 0,
    cancelled: 0,
  };
}

function addOutcome(summary: TickSummary, outcome: DeliveryOutcome): void {
  if (outcome === 'delivered') summary.delivered += 1;
  else if (outcome === 'dry_run') summary.dryRunRecorded += 1;
  else if (outcome === 'suppressed') summary.suppressed += 1;
  else if (outcome === 'deferred') summary.deferred += 1;
  else if (outcome === 'duplicate') summary.duplicates += 1;
  else if (outcome === 'failed') summary.failed += 1;
  else summary.cancelled += 1;
}

function addFanout(summary: TickSummary, stats: FanoutStats): void {
  summary.announcementUsersPaged += stats.usersPaged;
  summary.delivered += stats.delivered;
  summary.dryRunRecorded += stats.dryRunRecorded;
  summary.suppressed += stats.suppressed;
  summary.deferred += stats.deferred;
  summary.failed += stats.failed;
  summary.duplicates += stats.duplicates;
  summary.cancelled += stats.cancelled;
}

/**
 * One scheduler tick. Kill switch returns before any queue writes.
 * Reconcile and fanout are bounded. Due work is claimed with an expiring lease
 * so a crashed worker cannot hold an item, and a second worker cannot send it.
 */
export async function runTick(deps: TickDependencies): Promise<TickSummary> {
  const now = deps.now?.() ?? new Date();
  const control = await readOpsControl(deps.db, deps.config);
  const summary = blank(control.killSwitch, control.dryRun);
  if (control.killSwitch) return summary;

  summary.leasesRecovered = await recoverExpiredLeases(deps.db, now, control.maxDeliveriesPerTick);

  const registrations = await reconcileRegistrations(deps.db, control, now);
  const saved = await reconcileSavedCalendar(deps.db, control, now);
  const announcements = await enqueueAnnouncements(deps.db, control, now);
  summary.registrationsReconciled = registrations.count;
  summary.savedItemsReconciled = saved.count;
  summary.announcementsEnqueued = announcements.enqueued;
  await mergeOpsFields(deps.db, {
    registrationsCursor: registrations.cursor,
    savedItemsCursor: saved.cursor,
    announcementEnqueueCursor: announcements.cursor,
  });

  addFanout(
    summary,
    await pageAnnouncementFanout(deps.db, deps.fcm, control, now, {
      owner: deps.config.leaseOwner,
      seconds: deps.config.leaseSeconds,
    }),
  );

  const due = await deps.db.query({
    collection: 'reminderWork',
    filters: [
      { field: 'status', op: '==', value: 'pending' },
      { field: 'dueAt', op: '<=', value: now },
    ],
    orderBy: { field: 'dueAt', direction: 'asc' },
    limit: control.maxDeliveriesPerTick,
  });

  for (const row of due) {
    const claim = await claimWork(deps.db, row.path, deps.config.leaseOwner, now, deps.config.leaseSeconds);
    if (!claim.claimed) continue;
    summary.claimed += 1;
    try {
      const outcome = await processClaimedWork({
        db: deps.db,
        fcm: deps.fcm,
        now,
        dryRun: control.dryRun,
        path: row.path,
        generation: claim.generation,
        leaseOwner: deps.config.leaseOwner,
        leaseSeconds: deps.config.leaseSeconds,
      });
      addOutcome(summary, outcome);
    } catch {
      summary.failed += 1;
      await releaseForRetry(deps.db, row.path, claim.generation, now);
    }
  }

  return summary;
}
